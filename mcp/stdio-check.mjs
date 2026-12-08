import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// Replace network reads in the child process only. The client and server use real MCP stdio.
const fixture = `
  const root = 'https://twinjades.github.io/USTC_Study_Materials_Navigation/data/agent/';
  let indexReads = 0;
  globalThis.fetch = async (url) => {
    const course = (code, name, has_resources = true) => ({ code, name, has_resources });
    const json = (body) => Response.json({ schema_version: 1, ...body });
    if (url.href === root + 'index.json') {
      if (++indexReads === 1) return new Response(null, { status: 503 });
      if (indexReads !== 2) throw new Error('directory was fetched again');
      return json({ courses: [course('001046', '数值分析'), course('MATH3014', '数值分析'),
        course('PHYS1008B+', '大学物理实验'), course('EMPTY', '暂无资料', false),
        ...Array.from({ length: 31 }, (_, i) => course('EMPTY-' + i, '专题  实验 ' + i, false)),
        course('LAB-1', '专题实验甲'), course('LAB-2', '专题 实验乙')] });
    }
    if (url.href === root + 'courses/LAB-2.json') return json({ code: 'LAB-2', resources: [
      { title: '专题实验讲义', locations: [{ page_url: 'https://example.org/topic-lab/' }] }
    ] });
    if (url.href === root + 'courses/001046.json') return json({ code: '001046', resources: [
      { title: '数值分析期末', locations: [
        { download_url: 'https://example.org/exam.pdf' },
        { download_url: 'https://example.org/exam.pdf' },
        { download_url: 'javascript:alert(1)', page_url: 'https://example.org/source/' },
        { page_url: 'https://example.org/original/', download_page: 'https://example.org/download/' },
        { page_url: 'https://example.org/original/', download_page: 'https://example.org/download/',
          download_url: 'https://example.org/solution.pdf', role: 'solution' },
        { download_url: '/not-an-original-link.pdf' },
        { download_url: 'https://name:secret@example.org/private.pdf' }
      ] }
    ] });
    if (url.href === root + 'courses/PHYS1008B%252B.json') return json({ code: 'PHYS1008B+', resources: [
      { title: '实验讲义', locations: [{ download_page: 'https://example.org/lab/' }] }
    ] });
    throw new Error('unexpected URL: ' + url.href);
  };
`;

test(
  'Agent lists and calls the standalone bookshelf MCP over stdio',
  { timeout: 8_000 },
  async (t) => {
    const client = new Client({ name: 'bookshelf-test', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        '--import',
        `data:text/javascript;base64,${Buffer.from(fixture).toString('base64')}`,
        fileURLToPath(new URL('server.mjs', import.meta.url)),
      ],
      cwd: tmpdir(),
    });
    t.after(() => client.close());
    await client.connect(transport);
    const {
      tools: [tool, ...others],
    } = await client.listTools();
    assert.deepEqual(others, []);
    assert.equal(tool.name, 'yexi_bookshelf_search');
    assert.equal(tool.annotations.readOnlyHint, true);

    const call = (args) => client.callTool({ name: tool.name, arguments: args });
    const search = async (query) => (await call({ query })).structuredContent;
    for (const args of [
      {},
      { query: '   ' },
      { query: 'a'.repeat(201) },
      { query: '001046', scope: 'feed' },
    ]) {
      assert.equal((await call(args)).isError, true);
    }
    const outage = await call({ query: '001046' });
    assert.equal(outage.isError, true);
    assert.equal(outage.structuredContent.status, 'unavailable');

    const ambiguous = await search('数值分析');
    assert.equal(ambiguous.status, 'ambiguous');
    assert.deepEqual(
      ambiguous.courses.map(({ code }) => code),
      ['001046', 'MATH3014'],
    );

    const crowded = await search('专题');
    assert.equal(crowded.status, 'ambiguous');
    assert.equal(crowded.courseCount, 33);
    assert.deepEqual(
      crowded.courses.map(({ code }) => code),
      ['LAB-1', 'LAB-2', ...Array.from({ length: 28 }, (_, i) => 'EMPTY-' + i)],
    );
    const spaced = await search('专题　 实验');
    assert.equal(spaced.status, 'ok');
    assert.equal(spaced.course.code, 'LAB-2');

    const hit = await call({ query: ' 001046 ' });
    assert.equal(hit.structuredContent.status, 'ok');
    assert.equal(hit.structuredContent.course.name, '数值分析');
    assert.deepEqual(JSON.parse(hit.content[0].text), hit.structuredContent);
    assert.deepEqual(
      hit.structuredContent.resources.map(({ url, pageUrl, role }) => [url, pageUrl, role ?? null]),
      [
        ['https://example.org/exam.pdf', null, null],
        ['https://example.org/source/', 'https://example.org/source/', null],
        ['https://example.org/download/', 'https://example.org/original/', null],
        ['https://example.org/solution.pdf', 'https://example.org/original/', 'solution'],
      ],
    );

    const encoded = await search('ｐｈｙｓ１００８ｂ＋');
    assert.equal(encoded.status, 'ok');
    assert.equal(encoded.course.code, 'PHYS1008B+');
    assert.equal(encoded.resources[0].url, 'https://example.org/lab/');
    assert.equal((await search('暂无')).status, 'no-resources');
    assert.equal((await search('https://example.org/')).status, 'not-found');
  },
);

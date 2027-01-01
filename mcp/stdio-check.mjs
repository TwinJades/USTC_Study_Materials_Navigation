import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// Replace network reads in the child process only. The client and server use real MCP stdio.
const fixture = `
  const root = 'https://twinjades.github.io/USTC_Study_Materials_Navigation/data/agent/';
  const termPage = (slug) => ({ page_url: 'https://example.org/term/' + slug + '/' });
  const termCourse = { code: 'TERM-1', resources: [
    { title: '明确开课年期末', type: 'exams',
      coverage: { offering_year: 2024, years: [2025], academic_years: ['2024-2025'], exam_kind: 'final' },
      locations: [{ download_url: 'https://example.org/term/explicit.pdf' }] },
    { title: '2024 秋期末（考试日 2025-01-13）', type: 'exams',
      coverage: { years: [2025], academic_years: ['2024-2025'], exam_kind: 'final',
        note: '卷面/首页学期：2024秋；首页可见日期 2025年1月13日' },
      locations: [{ download_url: 'https://example.org/term/autumn.pdf' }] },
    { title: '2024—2025学年第二学期期中', type: 'exams',
      coverage: { exam_kind: 'midterm', note: '卷面/首页学期：2024—2025学年第二学期' },
      locations: [{ download_url: 'https://example.org/term/spring.pdf' }] },
    { title: '2019-2020学年第一学期期末', type: 'exams',
      coverage: { exam_kind: 'final' },
      locations: [termPage('first')] },
    { title: '2024-2025 学年期末', type: 'exams',
      coverage: { academic_years: ['2024-2025'], exam_kind: 'final', note: '仅有学年标注，未写学期' },
      locations: [termPage('academic-only')] },
    { title: '目录行跨学期', type: 'exams',
      coverage: { exam_kind: 'final', note: '行年份：2025秋-2026春；卷面/首页学期：2026春' },
      locations: [termPage('span')] },
    { title: '两处学期标注', type: 'exams',
      coverage: { exam_kind: 'final', note: '行年份：2022秋；卷面/首页学期：2023秋' },
      locations: [termPage('two-labels')] },
    { title: '学期与日期冲突', type: 'exams',
      coverage: { exam_kind: 'final',
        note: '卷面/首页学期：2024春；首页可见日期 2025年4月；首页日期与所标学期不符，年份留空（不判定哪个为笔误）' },
      locations: [termPage('disputed')] },
    { title: '2026 春小测', type: 'homework',
      coverage: { exam_kind: 'quiz' },
      locations: [{ download_url: 'https://example.org/term/quiz.pdf' }] },
    { title: '2026 秋课程讲义', type: 'study',
      coverage: {},
      locations: [termPage('lecture')] },
    { title: '参考教材', type: 'books',
      locations: [{ download_url: 'https://example.org/term/book.pdf' }] }
  ] };
  const noteCourse = { code: 'NOTE-1', resources: [
    { title: '2024 秋期末 A 卷', type: 'exams',
      coverage: { exam_kind: 'final', note: '卷面/首页学期：2024秋；与 2025 秋 B 卷对照核验，题目不同' },
      locations: [termPage('note-title')] },
    { title: '期末 C 卷', type: 'exams',
      coverage: { exam_kind: 'final', note: '与 2025 秋 B 卷同卷，合并核验' },
      locations: [termPage('note-other')] },
    { title: '2024 秋期末 D 卷', type: 'exams',
      coverage: { exam_kind: 'final', note: '卷面仅见课程名，无法据卷面判定学期' },
      locations: [termPage('note-undecidable')] },
    { title: '2024-2025秋季学期期末', type: 'exams',
      coverage: { exam_kind: 'final' },
      locations: [termPage('note-academic-autumn')] },
    { title: '2015—2016 学年度第二学期期末', type: 'exams',
      coverage: { exam_kind: 'final' },
      locations: [termPage('note-academic-degree')] },
    { title: '目录文件名与卷面不同', type: 'exams',
      coverage: { exam_kind: 'final', note: '目录：2020秋期末.pdf；卷面/首页学期：2019秋' },
      locations: [termPage('note-conflict')] },
    { title: '期末 E 卷', type: 'exams',
      coverage: { exam_kind: 'final', note: '目录：数学类；2020秋期末.pdf；无卷面学期标注' },
      locations: [termPage('note-filename')] },
    { title: '期末 F 卷', type: 'exams',
      coverage: { exam_kind: 'final', note: '卷头「2018年春季学期 期末考试」' },
      locations: [termPage('note-header')] },
    { title: '明确登记的试卷', type: 'exams',
      coverage: { offering_year: 2023, exam_kind: 'final',
        note: '首页日期与所标学期不符，年份留空（不判定哪个为笔误）' },
      locations: [termPage('note-explicit')] }
  ] };
  const manyCourse = { code: 'MANY-1', resources: [
    ...Array.from({ length: 100 }, (_, i) => ({ title: '讲义 ' + i, type: 'study',
      coverage: { note: '卷面/首页学期：2026春' },
      locations: [{ page_url: 'https://example.org/many/' + i + '/' }] })),
    { title: '最早的一份', type: 'study',
      coverage: { note: '卷面/首页学期：2025秋' },
      locations: [{ page_url: 'https://example.org/many/earliest/' }] }
  ] };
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
        course('LAB-1', '专题实验甲'), course('LAB-2', '专题 实验乙'),
        course('TERM-1', '开课年筛选'), course('MANY-1', '截断筛选'),
        course('NOTE-1', '备注归属')] });
    }
    if (url.href === root + 'courses/TERM-1.json') return json(termCourse);
    if (url.href === root + 'courses/MANY-1.json') return json(manyCourse);
    if (url.href === root + 'courses/NOTE-1.json') return json(noteCourse);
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
    assert.deepEqual(Object.keys(tool.inputSchema.properties), [
      'query',
      'year',
      'type',
      'examKind',
    ]);

    const call = (args) => client.callTool({ name: tool.name, arguments: args });
    const search = async (query, filters = {}) =>
      (await call({ query, ...filters })).structuredContent;
    for (const args of [
      {},
      { query: '   ' },
      { query: 'a'.repeat(201) },
      { query: '001046', scope: 'feed' },
      { query: 'TERM-1', year: '2024' },
      { query: 'TERM-1', year: 2024.5 },
      { query: 'TERM-1', year: null },
      { query: 'TERM-1', year: 1899 },
      { query: 'TERM-1', type: 'lectures' },
      { query: 'TERM-1', examKind: 'mid' },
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
    // 不带筛选条件的旧调用：链接字段与顺序不变，没有覆盖信息时不新增字段。
    assert.deepEqual(Object.keys(hit.structuredContent.resources[0]), [
      'title',
      'type',
      'access',
      'url',
      'pageUrl',
    ]);
    assert.deepEqual(Object.keys(hit.structuredContent.resources[3]), [
      'title',
      'type',
      'access',
      'role',
      'url',
      'pageUrl',
    ]);

    const titles = (result) => (result.resources ?? []).map(({ title }) => title);
    const term = await search('TERM-1');
    assert.equal(term.status, 'ok');
    assert.deepEqual(
      term.resources.map(({ title, type, examKind, offeringYear }) => [
        title,
        type,
        examKind ?? null,
        offeringYear ?? null,
      ]),
      [
        ['明确开课年期末', 'exams', 'final', 2024],
        ['2024 秋期末（考试日 2025-01-13）', 'exams', 'final', 2024],
        ['2024—2025学年第二学期期中', 'exams', 'midterm', 2025],
        ['2019-2020学年第一学期期末', 'exams', 'final', 2019],
        ['2024-2025 学年期末', 'exams', 'final', null],
        ['目录行跨学期', 'exams', 'final', 2026],
        ['两处学期标注', 'exams', 'final', null],
        ['学期与日期冲突', 'exams', 'final', null],
        ['2026 春小测', 'homework', 'quiz', 2026],
        ['2026 秋课程讲义', 'study', null, 2026],
        ['参考教材', 'books', null, null],
      ],
    );

    const hits = async (filters) => {
      const result = await search('TERM-1', filters);
      return [result.status, titles(result)];
    };
    const exams = [
      '明确开课年期末',
      '2024 秋期末（考试日 2025-01-13）',
      '2024—2025学年第二学期期中',
      '2019-2020学年第一学期期末',
      '2024-2025 学年期末',
      '目录行跨学期',
      '两处学期标注',
      '学期与日期冲突',
    ];
    // 2024 秋的考试在 2025 年 1 月：只命中 2024，不命中 2025。
    assert.deepEqual(await hits({ year: 2024 }), [
      'ok',
      ['明确开课年期末', '2024 秋期末（考试日 2025-01-13）'],
    ]);
    assert.deepEqual(await hits({ year: 2025 }), ['ok', ['2024—2025学年第二学期期中']]);
    assert.deepEqual(await hits({ year: 2019 }), ['ok', ['2019-2020学年第一学期期末']]);
    assert.deepEqual(await hits({ year: 2026 }), [
      'ok',
      ['目录行跨学期', '2026 春小测', '2026 秋课程讲义'],
    ]);
    // 只有学年、标注互相冲突或被记为冲突的条目没有开课年，不参与 year 筛选。
    for (const year of [2022, 2023]) assert.deepEqual(await hits({ year }), ['not-found', []]);
    assert.deepEqual(await hits({ type: 'exams' }), ['ok', exams]);
    assert.deepEqual(await hits({ type: 'homework' }), ['ok', ['2026 春小测']]);
    assert.deepEqual(await hits({ type: 'study' }), ['ok', ['2026 秋课程讲义']]);
    assert.deepEqual(await hits({ type: 'books' }), ['ok', ['参考教材']]);
    assert.deepEqual(await hits({ examKind: 'final' }), [
      'ok',
      exams.filter((title) => title !== '2024—2025学年第二学期期中'),
    ]);
    assert.deepEqual(await hits({ examKind: 'midterm' }), ['ok', ['2024—2025学年第二学期期中']]);
    // 各条件须由同一条资料同时满足。
    assert.deepEqual(await hits({ year: 2025, type: 'exams' }), [
      'ok',
      ['2024—2025学年第二学期期中'],
    ]);
    assert.deepEqual(await hits({ year: 2024, examKind: 'midterm' }), ['not-found', []]);
    assert.deepEqual(await hits({ year: 2024, type: 'homework' }), ['not-found', []]);
    assert.deepEqual(await hits({ type: 'exams', examKind: 'quiz' }), ['not-found', []]);
    assert.deepEqual(await hits({ examKind: 'unknown' }), ['not-found', []]);

    const filtered = await call({ query: 'TERM-1', year: 2023 });
    assert.equal(filtered.isError, false);
    assert.equal(filtered.structuredContent.status, 'not-found');
    assert.equal(filtered.structuredContent.course.code, 'TERM-1');

    // 备注归属：指向其他试卷的备注不归属，目录行与文件名只用于发现冲突，冲突或无法判定一律否决。
    const note = await search('NOTE-1');
    assert.equal(note.status, 'ok');
    assert.deepEqual(
      note.resources.map(({ title, offeringYear }) => [title, offeringYear ?? null]),
      [
        ['2024 秋期末 A 卷', 2024],
        ['期末 C 卷', null],
        ['2024 秋期末 D 卷', null],
        ['2024-2025秋季学期期末', 2024],
        ['2015—2016 学年度第二学期期末', 2016],
        ['目录文件名与卷面不同', null],
        ['期末 E 卷', null],
        ['期末 F 卷', 2018],
        ['明确登记的试卷', 2023],
      ],
    );
    const noteHits = async (filters) => {
      const result = await search('NOTE-1', filters);
      return [result.status, titles(result)];
    };
    assert.deepEqual(await noteHits({ year: 2024 }), [
      'ok',
      ['2024 秋期末 A 卷', '2024-2025秋季学期期末'],
    ]);
    // 备注里提到的 2025 秋不是这条资料的开课年；学年 + 学期也不重复计入尾年。
    assert.deepEqual(await noteHits({ year: 2025 }), ['not-found', []]);
    assert.deepEqual(await noteHits({ year: 2016 }), ['ok', ['2015—2016 学年度第二学期期末']]);
    assert.deepEqual(await noteHits({ year: 2018 }), ['ok', ['期末 F 卷']]);
    assert.deepEqual(await noteHits({ year: 2020 }), ['not-found', []]);

    // 筛选先于 100 条上限生效。
    const many = await search('MANY-1');
    assert.equal(many.status, 'ok');
    assert.equal(many.resources.length, 100);
    assert.equal(many.truncated, true);
    assert.match(many.message, /结果已截断/u);
    const manyFiltered = await search('MANY-1', { year: 2025 });
    assert.equal(manyFiltered.status, 'ok');
    assert.equal(manyFiltered.truncated, false);
    assert.deepEqual(titles(manyFiltered), ['最早的一份']);

    // 消歧不随筛选条件改变。
    const stillAmbiguous = await search('数值分析', { type: 'exams', year: 2024 });
    assert.equal(stillAmbiguous.status, 'ambiguous');
    assert.deepEqual(
      stillAmbiguous.courses.map(({ code }) => code),
      ['001046', 'MATH3014'],
    );
    assert.equal((await search('暂无', { type: 'exams' })).status, 'no-resources');

    const encoded = await search('ｐｈｙｓ１００８ｂ＋');
    assert.equal(encoded.status, 'ok');
    assert.equal(encoded.course.code, 'PHYS1008B+');
    assert.equal(encoded.resources[0].url, 'https://example.org/lab/');
    assert.equal((await search('暂无')).status, 'no-resources');
    assert.equal((await search('https://example.org/')).status, 'not-found');
    assert.equal((await search('开课年筛选', { year: 2024, type: 'exams' })).status, 'ok');
  },
);

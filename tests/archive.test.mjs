import test from 'node:test';
import assert from 'node:assert/strict';

import {
  archiveFiles,
  buildArchive,
  renderDocs,
  renderSourcesHtml,
} from '../scripts/lib/archive-pages.mjs';
import { ARCHIVE_BASE, filterEntries, selectShards } from '../site/assets/archive-shared.mjs';

const LOG_NOTE = '唯一的说明文字-甲';
const COVERAGE_LINE = '2024 年：卷 —— 聚合站 https://example.com/paper';

function createReport(overrides = {}) {
  const log = [
    {
      id: 'one',
      date: '2026-11-19',
      channel: 'web',
      course_codes: ['001', 'MATH1'],
      outcome: 'reviewed',
      query: '微积分',
      url: 'https://example.com/a',
      notes: LOG_NOTE,
    },
    {
      id: 'two',
      date: '2026-11-18',
      channel: 'github',
      course_codes: ['MATH1'],
      outcome: 'reviewed',
    },
    {
      id: 'three',
      date: '2026-11-17',
      channel: 'icourse',
      course_codes: [],
      outcome: 'blocked',
      notes: '待复核-丙',
    },
    {
      id: 'four',
      date: '2026-11-16',
      channel: 'web',
      course_codes: ['UNKNOWN9'],
      outcome: 'candidate',
    },
  ];
  return {
    dataset: {
      courses: [
        { code: '001', name: '甲' },
        { code: 'MATH1', name: '乙' },
      ],
      researchLog: log,
      resources: [
        { verified_at: '2026-11-01' },
        { verified_at: '2026-11-30' },
        { verified_at: '2026-10-05' },
      ],
    },
    coverage: [
      {
        code: '001',
        name: '甲',
        kind: '通修',
        tags: ['数学'],
        lines: [{ type: 'exams', label: '试题与解析', lines: [COVERAGE_LINE] }],
      },
      {
        code: 'MATH1',
        name: '乙',
        kind: '专业',
        tags: [],
        lines: [
          { type: 'study', label: '学习资料', lines: ['讲义 —— 聚合站'] },
          { type: 'exams', label: '试题与解析', lines: ['卷二 —— 聚合站'] },
        ],
      },
    ],
    sources: [
      {
        id: 'big',
        name: '聚合站',
        url: 'https://example.com/big',
        kind: 'community',
        maintainer: '某维护者',
        usage: 25,
      },
      {
        id: 'small',
        name: '个人主页',
        url: 'https://example.com/small',
        kind: 'personal',
        usage: 3,
      },
      {
        id: 'unused',
        name: '未引用来源',
        url: 'https://example.com/unused',
        kind: 'repo',
        usage: 0,
      },
    ],
    generalLogs: [],
    courseLogs: [],
    unmappedLogs: [],
    blocked: [],
    incomplete: [],
    health: {},
    checkedAt: null,
    withResources: 2,
    withoutResources: 0,
    resources: 3,
    courseCount: 2,
    sourceCount: 3,
    usedSourceCount: 2,
    logCount: log.length,
    catalog: { stats: {} },
    ...overrides,
  };
}

test('检索记录按课号分组落片：每条只出现一次，跨组课号仍能完整取回', () => {
  const files = archiveFiles(buildArchive(createReport()));
  const base = `dist/${ARCHIVE_BASE}`;
  const manifest = JSON.parse(files.get(`${base}manifest.json`));
  assert.deepEqual(manifest.totals, { entries: 4, courses: 2, sources: 0, shards: 3 });

  const all = manifest.shards.flatMap((shard) => JSON.parse(files.get(base + shard.file)).entries);
  assert.deepEqual(all.map((entry) => entry.id).sort(), ['four', 'one', 'three', 'two']);

  const selected = selectShards(manifest, { code: 'math1' });
  const entries = selected.flatMap((shard) => JSON.parse(files.get(base + shard.file)).entries);
  assert.deepEqual(
    filterEntries(entries, { code: 'math1' })
      .map((entry) => entry.id)
      .sort(),
    ['one', 'two'],
  );

  // 没有任何定位条件时不得全量读取：通用分片只在按来源、日期或结果筛选时进入。
  assert.deepEqual(
    selectShards(manifest, { date: '2026-11-17' }).map((shard) => shard.group),
    ['general'],
  );
});

test('文档分片保留全部来源、逐课清单与逐条检索记录，总目录只留索引', () => {
  const report = createReport();
  const files = archiveFiles(buildArchive(report));
  const shardNames = ['001', 'MATH', 'general'];
  for (const group of shardNames) {
    assert.ok(files.has(`docs/archive/logs/${group}.md`), `缺少 logs/${group}.md`);
  }

  const logText = shardNames.map((group) => files.get(`docs/archive/logs/${group}.md`)).join('\n');
  // 每条记录只在文档分片里出现一次：四条记录各有唯一日期与说明。
  for (const date of ['2026-11-19', '2026-11-18', '2026-11-17', '2026-11-16']) {
    assert.equal(logText.split(date).length - 1, 1, `${date} 应只出现一次`);
  }
  assert.equal(logText.split(LOG_NOTE).length - 1, 1);
  assert.equal(logText.split('待复核-丙').length - 1, 1);

  const sourcesShard = files.get('docs/archive/sources.md');
  for (const name of ['聚合站', '个人主页', '未引用来源']) assert.ok(sourcesShard.includes(name));
  assert.match(sourcesShard, /关联资料入口：25 处/);
  assert.match(sourcesShard, /关联资料入口：0 处/);

  const coverageShard = files.get('docs/archive/coverage/001.md');
  assert.ok(coverageShard.includes(COVERAGE_LINE));

  const logsIndex = files.get('docs/archive/logs.md');
  assert.match(logsIndex, /检索记录共 4 条/);
  assert.match(logsIndex, /\[general\]\(logs\/general\.md\)/);

  const docs = renderDocs(report);
  assert.ok(!docs.includes(LOG_NOTE), '总目录不得内嵌逐条检索记录');
  assert.match(docs, /\[资料来源与致谢\]\(archive\/sources\.md\)/);
  assert.match(docs, /\[检索记录索引\]\(archive\/logs\.md\)/);
  assert.match(docs, /\[001\]\(archive\/coverage\/001\.md\)/);
  assert.match(docs, /最近核验于 2026-11-30/);
});

test('来源页轻量：来源分层致谢、课程一览按课计数、检索记录按需读取', () => {
  const html = renderSourcesHtml(createReport());

  // 概览只出现一次，资料条数与最近核验日期同时给出。
  assert.equal(html.split('id="overview-heading"').length - 1, 1);
  assert.match(html, /最近核验 2026-11-30/);

  // 重点来源、其余引用来源与未引用来源都保留。
  assert.match(html, /<h3>重点来源<\/h3>[\s\S]*聚合站/);
  assert.match(html, /<h3>其他引用来源<\/h3>[\s\S]*个人主页/);
  assert.match(html, /id="source-unused"[\s\S]*未引用来源/);
  assert.match(html, /data-source-item data-name="聚合站" data-usage="25"/);

  // 逐条检索记录与逐条资料明细不内嵌，只留按需入口。
  assert.ok(!html.includes(LOG_NOTE));
  assert.ok(!html.includes(COVERAGE_LINE));
  assert.match(html, /<details class="log-details" id="archive">/);
  assert.match(html, /id="archive-form" hidden/);
  assert.match(html, /assets\/archive\.mjs/);
  assert.match(html, /assets\/archive\.css/);

  // 课程一览按课给出资料条数并链接详情页。
  assert.match(html, /<a href="course\.html\?code=001">001 甲<\/a><span>1 条<\/span>/);
  assert.match(html, /<a href="course\.html\?code=MATH1">MATH1 乙<\/a><span>2 条<\/span>/);

  // 顶栏保持两个页签，不引入个人功能。
  assert.match(html, /<a href="\.\/">课程目录<\/a>/);
  assert.match(html, /<a href="sources\.html" aria-current="page">来源与致谢<\/a>/);
  assert.ok(!html.includes('shelf.html'));
  assert.ok(!html.includes('insights.html'));
});

test('来源名称与最近核验日期按报告字段转义输出', () => {
  const report = createReport({
    latestVerifiedAt: '2026-12-01',
    dataset: { courses: [], researchLog: [], resources: [] },
    sources: [{ id: 'x', name: 'A & <B>', url: null, kind: 'repo', usage: 1 }],
  });
  const html = renderSourcesHtml(report);
  assert.ok(html.includes('A &amp; &lt;B&gt;'));
  assert.ok(!html.includes('<B>'));
  assert.match(html, /最近核验 2026-12-01/);
});

test('只带分组列表的精简报告同样不丢检索记录', () => {
  const full = createReport();
  const slim = {
    ...full,
    dataset: { courses: full.dataset.courses },
    generalLogs: [full.dataset.researchLog[2]],
    courseLogs: [
      { code: '001', name: '甲', entries: [full.dataset.researchLog[0]] },
      { code: 'MATH1', name: '乙', entries: [full.dataset.researchLog[1]] },
    ],
    unmappedLogs: [full.dataset.researchLog[3]],
    blocked: [],
  };
  const files = archiveFiles(buildArchive(slim));
  const manifest = JSON.parse(files.get(`dist/${ARCHIVE_BASE}manifest.json`));
  assert.equal(manifest.totals.entries, 4);
  const all = manifest.shards.flatMap(
    (shard) => JSON.parse(files.get(`dist/${ARCHIVE_BASE}${shard.file}`)).entries,
  );
  assert.deepEqual(all.map((entry) => entry.id).sort(), ['four', 'one', 'three', 'two']);
});

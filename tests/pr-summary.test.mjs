// PR 资料变更与高风险只读摘要的测试（不访问网络）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_BULK_THRESHOLD,
  buildSummary,
  createGitReader,
  detectRiskSignals,
  groupChangedFiles,
  parseArgs,
  readDeclaredRisk,
  renderMarkdown,
  stripWorkflowComments,
  summarizeDataChanges,
} from '../scripts/pr-summary.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'pr-summary.mjs');

function resource(id, overrides = {}) {
  return {
    id,
    course_codes: ['MATH1001'],
    type: 'exams',
    title: `${id} 标题`,
    locations: [
      {
        source_id: 'src-a',
        page_url: `https://example.org/${id}`,
        download_page: null,
        download_url: `https://example.org/${id}.pdf`,
        access: 'public',
      },
    ],
    ...overrides,
  };
}

/** 内存版 reader：按提交给出文本与 JSON。 */
function fakeReader({ base = {}, head = {} } = {}) {
  const pick = (rev) => (rev === 'base' ? base : head);
  const reader = {
    listChanges: () => pick('head').changes ?? [],
    readOptionalText: (rev, file) => pick(rev).texts?.[file] ?? null,
    readOptionalJson(rev, file) {
      const text = reader.readOptionalText(rev, file);
      return text === null ? null : JSON.parse(text);
    },
  };
  return reader;
}

function dataSet(
  resources,
  courses = [{ code: 'MATH1001', name: '数学分析' }],
  sources = [{ id: 'src-a' }],
) {
  return {
    texts: {
      'data/resources.json': JSON.stringify(resources),
      'data/courses.json': JSON.stringify(courses),
      'data/sources.json': JSON.stringify(sources),
    },
  };
}

test('summary: 资料变更区分新增、删除、修改、归属变化、访问要求变化与重复摘要', () => {
  const baseResources = [
    resource('keep'),
    resource('move', { course_codes: ['MATH1001', 'MATH1002'] }),
    resource('gate', {
      locations: [
        {
          source_id: 'src-a',
          page_url: 'https://example.org/gate',
          download_page: null,
          download_url: null,
          access: 'public',
        },
      ],
    }),
    resource('drop'),
    resource('old-copy', {
      locations: [
        {
          source_id: 'src-a',
          page_url: 'https://example.org/old-copy',
          download_page: null,
          download_url: 'https://example.org/old-copy.pdf',
          access: 'public',
          file_snapshot: { sha256: 'a'.repeat(64), bytes: 10, checked_at: '2026-11-01' },
        },
      ],
    }),
  ];
  const headResources = [
    resource('keep'),
    resource('move', { course_codes: ['MATH1002'] }),
    resource('gate', {
      locations: [
        {
          source_id: 'src-a',
          page_url: 'https://example.org/gate',
          download_page: null,
          download_url: null,
          access: 'login',
        },
        {
          source_id: 'src-a',
          page_url: 'https://example.org/gate',
          download_page: null,
          download_url: 'https://example.org/gate-answer.pdf',
          access: 'public',
          role: 'solution',
        },
      ],
    }),
    resource('new', {
      course_codes: ['PHYS1001'],
      locations: [
        {
          source_id: 'src-b',
          page_url: 'https://example.org/new',
          download_page: null,
          download_url: 'https://example.org/new.pdf',
          access: 'public',
          file_snapshot: { sha256: 'a'.repeat(64), bytes: 10, checked_at: '2026-12-01' },
        },
      ],
    }),
  ];
  const reader = fakeReader({
    base: dataSet(baseResources),
    head: dataSet(headResources, [
      { code: 'MATH1001', name: '数学分析' },
      { code: 'MATH1002', name: '线性代数' },
      { code: 'PHYS1001', name: '大学物理' },
    ]),
  });

  const data = summarizeDataChanges({ base: 'base', head: 'head', reader });
  assert.deepEqual(data.totals, {
    resources_before: 5,
    resources_after: 4,
    resources_added: 1,
    resources_removed: 2,
    resources_modified: 2,
    attribution_changes: 1,
    access_changes: 1,
    new_public_entries: 2,
    new_solutions: 1,
    duplicate_snapshots: 1,
  });
  assert.deepEqual(
    data.resources.added.map(({ id }) => id),
    ['new'],
  );
  assert.deepEqual(
    data.resources.removed.map(({ id }) => id),
    ['drop', 'old-copy'],
  );
  assert.deepEqual(
    data.resources.attribution_changes.map(({ id, from, to }) => [id, from, to]),
    [['move', ['MATH1001', 'MATH1002'], ['MATH1002']]],
  );
  assert.deepEqual(
    data.resources.access_changes.map(({ id, from, to, url }) => [id, from, to, url]),
    [['gate', 'public', 'login', 'https://example.org/gate']],
  );
  assert.deepEqual(
    data.resources.duplicate_snapshots.map(({ id, matches }) => [id, matches]),
    [['new', ['old-copy']]],
  );
  assert.deepEqual(data.affected.courses, ['MATH1001', 'MATH1002', 'PHYS1001']);
  assert.deepEqual(data.affected.sources, ['src-a', 'src-b']);
  assert.deepEqual(data.courses.added, ['MATH1002', 'PHYS1001']);
});

test('summary: 课程改名、来源变化与缺失数据文件都能如实报告', () => {
  const reader = fakeReader({
    base: dataSet([resource('keep')], [{ code: 'MATH1001', name: '数学分析' }], [{ id: 'src-a' }]),
    head: dataSet(
      [resource('keep')],
      [{ code: 'MATH1001', name: '数学分析（B1）' }],
      [{ id: 'src-a', name: 'A' }, { id: 'src-b' }],
    ),
  });
  const data = summarizeDataChanges({ base: 'base', head: 'head', reader });
  assert.deepEqual(data.courses.renamed, [
    { code: 'MATH1001', from: '数学分析', to: '数学分析（B1）' },
  ]);
  assert.deepEqual(data.sources, { added: ['src-b'], removed: [], changed: ['src-a'] });
  assert.equal(data.totals.resources_modified, 0);

  const empty = summarizeDataChanges({ base: 'base', head: 'head', reader: fakeReader() });
  assert.deepEqual(empty.totals, {
    resources_before: 0,
    resources_after: 0,
    resources_added: 0,
    resources_removed: 0,
    resources_modified: 0,
    attribution_changes: 0,
    access_changes: 0,
    new_public_entries: 0,
    new_solutions: 0,
    duplicate_snapshots: 0,
  });
});

test('summary: 高风险信号覆盖发布、权限、校验规则与监控写入路径', () => {
  const changes = [
    { status: 'M', path: '.github/workflows/pages.yml' },
    { status: 'M', path: '.github/workflows/review-gate.yml' },
    { status: 'M', path: 'scripts/lib/data.mjs' },
    { status: 'M', path: 'scripts/monitor.mjs' },
    { status: 'M', path: 'scripts/pr-summary.mjs' },
    { status: 'M', path: 'site/index.html' },
  ];
  const reader = fakeReader({
    base: { texts: { '.github/workflows/pages.yml': 'permissions:\n  contents: read\n' } },
    head: {
      texts: {
        '.github/workflows/pages.yml': 'permissions:\n  contents: write\n  id-token: write\n',
      },
    },
  });
  const data = summarizeDataChanges({ base: 'base', head: 'head', reader: fakeReader() });
  const risk = detectRiskSignals({ base: 'base', head: 'head', changes, data, reader });
  assert.equal(risk.suggested, 'high');
  assert.deepEqual(risk.signals.map(({ id }) => id).sort(), [
    'monitoring-write-path',
    'permissions-or-review-gate',
    'publish-automation',
    'validation-rules',
    'workflow-permissions',
  ]);
  const permissions = risk.signals.find(({ id }) => id === 'workflow-permissions');
  assert.deepEqual(permissions.paths, ['.github/workflows/pages.yml']);
  // 与审核门槛无关的脚本和页面改动不触发风险。
  assert.ok(!risk.signals.some(({ paths }) => paths.includes('scripts/pr-summary.mjs')));
  assert.ok(!risk.signals.some(({ paths }) => paths.includes('site/index.html')));
});

test('summary: 只改工作流注释不计入风险', () => {
  const changes = [{ status: 'M', path: '.github/workflows/pages.yml' }];
  const reader = fakeReader({
    base: { texts: { '.github/workflows/pages.yml': '# 旧注释\nname: Pages\n\non: push\n' } },
    head: { texts: { '.github/workflows/pages.yml': '# 新注释\nname: Pages\non: push\n' } },
  });
  const data = summarizeDataChanges({ base: 'base', head: 'head', reader: fakeReader() });
  const risk = detectRiskSignals({ base: 'base', head: 'head', changes, data, reader });
  assert.equal(risk.suggested, 'normal');
  assert.deepEqual(risk.signals, []);
  assert.equal(stripWorkflowComments('# a\n\nname: x\n'), 'name: x');
});

test('summary: 批量归属与访问要求变化达到阈值才提示', () => {
  const baseResources = Array.from({ length: DEFAULT_BULK_THRESHOLD }, (_, index) =>
    resource(`r${index}`, { course_codes: ['MATH1001'] }),
  );
  const headResources = baseResources.map((item) => ({ ...item, course_codes: ['MATH1002'] }));
  const reader = fakeReader({ base: dataSet(baseResources), head: dataSet(headResources) });
  const data = summarizeDataChanges({ base: 'base', head: 'head', reader });
  const changes = [{ status: 'M', path: 'data/resources.json' }];

  const flagged = detectRiskSignals({ base: 'base', head: 'head', changes, data, reader });
  assert.deepEqual(
    flagged.signals.map(({ id }) => id),
    ['bulk-attribution'],
  );
  assert.match(flagged.signals[0].detail, /20 条已有资料的课号归属发生变化/);

  const tolerated = detectRiskSignals({
    base: 'base',
    head: 'head',
    changes,
    data,
    reader,
    bulkThreshold: DEFAULT_BULK_THRESHOLD + 1,
  });
  assert.deepEqual(tolerated.signals, []);
});

test('summary: 未声明的高风险只给提示，不代替作者与维护者判断', () => {
  const reader = fakeReader({
    base: dataSet([resource('keep')]),
    head: {
      ...dataSet([resource('keep'), resource('new')]),
      changes: [{ status: 'M', path: 'scripts/build.mjs' }],
    },
  });
  const summary = buildSummary({ base: 'base', head: 'head', reader });
  assert.equal(summary.risk.suggested, 'high');
  const markdown = renderMarkdown(summary);
  assert.match(markdown, /建议按 \*\*高风险\*\* 处理/);
  assert.match(markdown, /PR 描述风险栏：未写/);
  assert.match(markdown, /漏填不默认算普通/);
  assert.match(markdown, /新增 1、删除 0、修改 0/);

  const declared = readDeclaredRisk({
    body: '## 风险\n\n- 风险：高风险\n- 理由：改了发布流程',
    labels: ['high-risk'],
  });
  assert.deepEqual(declared, { declared: 'high', labeled: true, labels: ['high-risk'] });
  assert.equal(readDeclaredRisk({ body: '- 风险：普通\n- 理由：只改文案' }).declared, 'normal');
  assert.equal(readDeclaredRisk({ body: '- 风险：普通 / 高风险（保留一项）' }).declared, null);
  assert.equal(readDeclaredRisk({ body: '## 风险\n\n高风险\n' }).declared, 'high');
  assert.equal(readDeclaredRisk({ body: '' }).declared, null);

  assert.deepEqual(
    groupChangedFiles([
      { path: 'data/resources.json' },
      { path: 'data/agent/course-counts.json' },
      { path: 'site/index.html' },
      { path: '.github/workflows/pr-ci.yml' },
    ]),
    {
      data: ['data/resources.json'],
      generated: ['data/agent/course-counts.json'],
      site: ['site/index.html'],
      workflows: ['.github/workflows/pr-ci.yml'],
    },
  );

  assert.deepEqual(parseArgs([]), {
    base: null,
    head: null,
    format: 'markdown',
    bulkThreshold: DEFAULT_BULK_THRESHOLD,
  });
  assert.throws(() => parseArgs(['--format', 'html']), /markdown 或 json/);
  assert.throws(() => parseArgs(['--bulk-threshold', '0']), /正整数/);
  assert.throws(() => parseArgs(['--base']), /需要取值/);
});

test('summary: 命令行在真实仓库上只读比较两个提交', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'yexi-pr-summary-')));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }));
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      stdio: 'pipe',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'summary test',
        GIT_AUTHOR_EMAIL: 'summary@example.test',
        GIT_COMMITTER_NAME: 'summary test',
        GIT_COMMITTER_EMAIL: 'summary@example.test',
      },
    });
  await mkdir(path.join(root, 'data'), { recursive: true });
  await mkdir(path.join(root, 'scripts'), { recursive: true });
  const write = (file, value) =>
    writeFile(path.join(root, file), `${JSON.stringify(value, null, 2)}\n`);

  git('init', '-q', '-b', 'main');
  write('data/resources.json', [resource('keep')]);
  write('data/courses.json', [{ code: 'MATH1001', name: '数学分析' }]);
  write('data/sources.json', [{ id: 'src-a' }]);
  await writeFile(path.join(root, 'scripts', 'build.mjs'), 'export const version = 1;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD').toString().trim();

  git('checkout', '-q', '-b', 'feature');
  write('data/resources.json', [resource('keep'), resource('new', { course_codes: ['PHYS1001'] })]);
  await writeFile(path.join(root, 'scripts', 'build.mjs'), 'export const version = 2;\n');
  await writeFile(path.join(root, 'site-note.txt'), 'x\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'head');
  const head = git('rev-parse', 'HEAD').toString().trim();

  const output = execFileSync(
    process.execPath,
    [SCRIPT, '--base', base, '--head', head, '--format', 'json'],
    {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, PR_BODY: '风险：普通', PR_LABELS: '[]' },
    },
  );
  const summary = JSON.parse(output);
  assert.equal(summary.data.totals.resources_added, 1);
  assert.equal(summary.data.totals.resources_removed, 0);
  assert.equal(summary.risk.suggested, 'high');
  assert.deepEqual(
    summary.risk.signals.map(({ id }) => id),
    ['publish-automation'],
  );
  assert.deepEqual(summary.declared, { declared: 'normal', labeled: false, labels: [] });
  assert.deepEqual(
    summary.changes.map(({ path }) => path),
    ['data/resources.json', 'scripts/build.mjs', 'site-note.txt'],
  );
  assert.equal(git('status', '--porcelain').toString().trim(), '', '摘要不得改动工作区');

  // 默认取合并提交的两个父提交。
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'merge', 'feature');
  const merged = execFileSync(process.execPath, [SCRIPT, '--format', 'json'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env },
  });
  assert.equal(JSON.parse(merged).data.totals.resources_added, 1);

  const reader = createGitReader({ cwd: root });
  assert.equal(reader.readOptionalText(base, 'data/missing.json'), null);
  assert.deepEqual(reader.parents().length, 2);
});

// 本地资料质量问题清单的测试（不访问网络，不读正式数据）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PROBLEM_LABELS,
  collectQualityProblems,
  formatReport,
  parseArgs,
  snapshotHashes,
} from '../scripts/quality-report.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'quality-report.mjs');

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

function location(overrides = {}) {
  return {
    source_id: 'src-a',
    page_url: 'https://example.org/page',
    download_page: null,
    download_url: null,
    access: 'public',
    license_note: '仅链接原页面',
    attribution: '课程组公开署名',
    ...overrides,
  };
}

function resource(id, locations, overrides = {}) {
  return {
    id,
    course_codes: ['MATH1001'],
    type: 'exams',
    title: `${id} 标题`,
    locations,
    ...overrides,
  };
}

function run(args, options = {}) {
  const child = spawn(process.execPath, [SCRIPT, ...args], {
    cwd: options.cwd ?? os.tmpdir(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk.toString('utf8');
  });
  child.stderr.on('data', (chunk) => {
    output += chunk.toString('utf8');
  });
  return once(child, 'exit').then(([code]) => ({ code, output }));
}

test('quality: 四类问题都能列出，且只报真正影响读者的缺口', () => {
  const problems = collectQualityProblems([
    resource('dup-1', [
      location({ download_url: 'https://example.org/a.pdf', file_snapshot: { sha256: SHA_A } }),
    ]),
    resource('dup-2', [
      location({ download_url: 'https://example.org/b.pdf', file_snapshot: { sha256: SHA_A } }),
    ]),
    resource('no-snapshot', [location({ download_url: 'https://example.org/c.pdf' })]),
    resource('unknown', [location({ access: 'unknown', page_url: 'https://example.org/d' })]),
    resource('blank', [location({ attribution: '', page_url: 'https://example.org/e' })]),
    // 以下都不算问题：登录入口、只有目录页、已取样的直链、附登录附件快照。
    resource('login', [location({ access: 'login', download_url: 'https://example.org/f.pdf' })]),
    resource('directory', [location({ page_kind: 'directory' })]),
    resource('sampled', [
      location({ download_url: 'https://example.org/g.pdf', file_snapshot: { sha256: SHA_B } }),
    ]),
  ]);

  assert.deepEqual(
    problems.map(({ kind, resource_id }) => `${kind}:${resource_id}`),
    [
      'duplicate-snapshot:dup-1',
      'duplicate-snapshot:dup-2',
      'missing-snapshot:no-snapshot',
      'unknown-access:unknown',
      'blank-attribution:blank',
    ],
  );
  assert.match(problems[0].detail, new RegExp(`${SHA_A.slice(0, 16)}… 与 dup-2 相同`, 'u'));
  assert.equal(problems[2].detail, 'https://example.org/c.pdf');
});

test('quality: 同一资料内的重复摘要不算重复收录，登录附件快照也参与比对', () => {
  const sameResource = resource('mirror', [
    location({ download_url: 'https://example.org/1.pdf', file_snapshot: { sha256: SHA_A } }),
    location({ download_url: 'https://example.org/2.pdf', file_snapshot: { sha256: SHA_A } }),
  ]);
  assert.deepEqual(collectQualityProblems([sameResource]), []);
  assert.deepEqual(snapshotHashes(sameResource), [SHA_A]);

  const attachment = resource('club', [
    location({
      access: 'login',
      page_kind: 'page',
      attachment_snapshots: [{ sha256: SHA_B, bytes: 10, checked_at: '2026-11-18' }],
    }),
  ]);
  const other = resource('club-2', [
    location({
      access: 'login',
      page_kind: 'page',
      attachment_snapshots: [{ sha256: SHA_B, bytes: 10, checked_at: '2026-11-18' }],
    }),
  ]);
  assert.deepEqual(
    collectQualityProblems([attachment, other]).map(
      ({ kind, resource_id }) => `${kind}:${resource_id}`,
    ),
    ['duplicate-snapshot:club', 'duplicate-snapshot:club-2'],
  );
});

test('quality: 清单为空、参数解析与报告文本', () => {
  assert.deepEqual(collectQualityProblems(undefined), []);
  assert.equal(formatReport([]), '没有发现资料质量问题。');
  const report = formatReport([
    { kind: 'unknown-access', resource_id: 'r1', title: '', detail: null },
  ]);
  assert.match(report, /资料质量问题 1 个/u);
  assert.match(report, new RegExp(PROBLEM_LABELS['unknown-access'], 'u'));
  assert.match(report, /r1「无标题」：无地址/u);

  const options = parseArgs(['--root', '/tmp/x', '--json']);
  assert.equal(options.root, '/tmp/x');
  assert.equal(options.json, true);
  assert.equal(parseArgs([]).root, ROOT);
  assert.throws(() => parseArgs(['--root']), /需要取值/u);
  assert.throws(() => parseArgs(['--nope', 'x']), /未知参数/u);
});

test('quality: 命令行只读列出问题，有问题时以状态码 1 结束', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'yexi-quality-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }));
  await mkdir(path.join(root, 'data'), { recursive: true });
  const write = (value) =>
    writeFile(path.join(root, 'data', 'resources.json'), `${JSON.stringify(value, null, 2)}\n`);

  write([resource('bad', [location({ access: 'unknown' })])]);
  const failed = await run(['--root', root, '--json']);
  assert.equal(failed.code, 1, failed.output);
  assert.deepEqual(
    JSON.parse(failed.output).map(({ kind, resource_id }) => `${kind}:${resource_id}`),
    ['unknown-access:bad'],
  );

  write([
    resource('good', [
      location({ download_url: 'https://example.org/a.pdf', file_snapshot: { sha256: SHA_A } }),
    ]),
  ]);
  const clean = await run(['--root', root]);
  assert.equal(clean.code, 0, clean.output);
  assert.match(clean.output, /没有发现资料质量问题/u);

  await rm(path.join(root, 'data', 'resources.json'));
  const missing = await run(['--root', root]);
  assert.equal(missing.code, 2, missing.output);
  assert.match(missing.output, /无法读取 data\/resources\.json/u);
});

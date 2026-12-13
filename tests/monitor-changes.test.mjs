// 来源变化分级、改名识别与聚合的单元测试（纯函数，不访问网络）。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CHANGE_TIERS,
  analyzeSourceChanges,
  buildReferenceIndex,
  buildSourceChangeBlocks,
  chunkBlocks,
  detectRenames,
  isMaintenancePath,
  isMaterialPath,
  parseGithubLocation,
} from '../scripts/lib/monitor-changes.mjs';
import { diffFiles } from '../scripts/lib/github.mjs';

const DESCRIPTOR = { owner: 'Owner', repo: 'Repo', branch: 'main' };
const blob = (n) => n.toString(16).padStart(40, '0');
const file = (path, sha, type = 'blob') => ({ path, sha, type });

test('changes: 只有登记分支下的 blob / tree / raw 地址才算引用', () => {
  assert.deepEqual(
    parseGithubLocation('https://github.com/Owner/Repo/blob/main/a/b.pdf', DESCRIPTOR),
    {
      kind: 'file',
      path: 'a/b.pdf',
    },
  );
  assert.deepEqual(
    parseGithubLocation('https://github.com/owner/repo/tree/main/%E8%AF%95%E5%8D%B7', DESCRIPTOR),
    { kind: 'directory', path: '试卷' },
  );
  assert.deepEqual(
    parseGithubLocation('https://raw.githubusercontent.com/Owner/Repo/main/x/y.pdf', DESCRIPTOR),
    { kind: 'file', path: 'x/y.pdf' },
  );
  // 仓库主页、分支不对、别的仓库与第三方地址都不是引用。
  assert.equal(parseGithubLocation('https://github.com/Owner/Repo', DESCRIPTOR), null);
  assert.equal(
    parseGithubLocation('https://github.com/Owner/Repo/blob/master/a.pdf', DESCRIPTOR),
    null,
  );
  assert.equal(
    parseGithubLocation('https://github.com/Other/Repo/blob/main/a.pdf', DESCRIPTOR),
    null,
  );
  assert.equal(parseGithubLocation('https://example.com/a.pdf', DESCRIPTOR), null);
  assert.equal(parseGithubLocation('not a url', DESCRIPTOR), null);
});

test('changes: 分支名含斜杠时按登记值逐段匹配，不会把路径切错', () => {
  const descriptor = { owner: 'o', repo: 'r', branch: 'course/2025' };
  assert.deepEqual(
    parseGithubLocation('https://github.com/o/r/blob/course/2025/a.pdf', descriptor),
    {
      kind: 'file',
      path: 'a.pdf',
    },
  );
  assert.equal(parseGithubLocation('https://github.com/o/r/blob/course/a.pdf', descriptor), null);
});

test('changes: 引用索引按文件与目录分别记录资料', () => {
  const sources = [{ id: 's', github: DESCRIPTOR }];
  const resources = [
    {
      id: 'r1',
      title: '试卷',
      course_codes: ['MATH1001'],
      locations: [{ source_id: 's', page_url: 'https://github.com/Owner/Repo/blob/main/a.pdf' }],
    },
    {
      id: 'r2',
      title: '讲义目录',
      course_codes: ['MATH1002'],
      locations: [
        { source_id: 's', page_url: 'https://github.com/Owner/Repo/tree/main/notes' },
        {
          source_id: 's',
          download_url: 'https://raw.githubusercontent.com/Owner/Repo/main/notes/n.pdf',
        },
      ],
    },
  ];
  const index = buildReferenceIndex(resources, sources);
  const entry = index.byRepository.get('owner/repo@main');
  assert.deepEqual([...entry.files.keys()], ['a.pdf', 'notes/n.pdf']);
  assert.deepEqual(
    entry.directories.map(({ path }) => path),
    ['notes'],
  );
  assert.deepEqual(entry.files.get('a.pdf')[0].course_codes, ['MATH1001']);
});

test('changes: 维护性路径与资料路径的判定', () => {
  for (const path of [
    'README.md',
    'docs/README.rst',
    '.github/workflows/ci.yml',
    'assets/logo.png',
    'tests/test_main.py',
    'node_modules/pkg/index.js',
    'package-lock.json',
    'site/style.css',
  ]) {
    assert.equal(isMaintenancePath(path), true, path);
    assert.equal(isMaterialPath(path), false, path);
  }
  for (const path of ['exams/2025/final.pdf', '作业/第一次.ipynb', 'code/lab1/main.py']) {
    assert.equal(isMaterialPath(path), true, path);
  }
  assert.equal(isMaintenancePath('exams/2025/final.pdf'), false);
});

test('changes: 同 SHA 一对一记为改名，多对多只标为需人工复核', () => {
  const view = detectRenames({
    added: [file('b/new.pdf', blob(1)), file('c/one.pdf', blob(2)), file('c/two.pdf', blob(2))],
    removed: [file('a/old.pdf', blob(1)), file('d/x.pdf', blob(2)), file('d/y.pdf', blob(2))],
  });
  assert.deepEqual(
    view.renames.map(({ from, to }) => [from.path, to.path]),
    [['a/old.pdf', 'b/new.pdf']],
  );
  assert.equal(view.ambiguous.length, 1);
  assert.equal(view.ambiguous[0].kind, 'duplicate');
  assert.deepEqual(
    view.added.map(({ path }) => path),
    ['c/one.pdf', 'c/two.pdf'],
  );
  assert.deepEqual(
    view.removed.map(({ path }) => path),
    ['d/x.pdf', 'd/y.pdf'],
  );

  const split = detectRenames({
    added: [file('x/a.pdf', blob(3)), file('y/a.pdf', blob(3))],
    removed: [file('z/a.pdf', blob(3))],
  });
  assert.equal(split.renames.length, 0);
  assert.equal(split.ambiguous[0].kind, 'split');
});

test('changes: 分级规则覆盖紧急、高、中、低四级', () => {
  const previous = [
    file('exams/final.pdf', blob(1)),
    file('notes/keep.pdf', blob(2)),
    file('notes/dropped.pdf', blob(3)),
    file('README.md', blob(4)),
  ];
  const next = [
    file('exams/2025-final.pdf', blob(1)), // 改名 + 被引用 → 紧急
    file('notes/keep.pdf', blob(9)), // 引用目录内修改 → 低
    file('exams/new/midterm.pdf', blob(5)), // 新目录里的资料 → 高
    file('README.md', blob(6)), // 维护性修改 → 低
    file('build/out.txt', blob(7)), // 新增非资料 → 低
  ];
  const resources = [
    {
      id: 'r1',
      title: '期末',
      course_codes: ['MATH1001'],
      locations: [{ page_url: 'https://github.com/Owner/Repo/blob/main/exams/final.pdf' }],
    },
    {
      id: 'r2',
      title: '讲义',
      course_codes: ['MATH1002'],
      locations: [{ page_url: 'https://github.com/Owner/Repo/tree/main/notes' }],
    },
  ];
  const references = buildReferenceIndex(resources, [{ id: 's', github: DESCRIPTOR }]);
  const changes = analyzeSourceChanges({
    diff: diffFiles(previous, next),
    previousFiles: previous,
    descriptor: DESCRIPTOR,
    references,
  });

  assert.deepEqual(changes.counts.tiers, { urgent: 1, high: 1, medium: 1, low: 3 });
  assert.equal(changes.counts.renames, 1);
  const byPath = new Map(changes.entries.map((entry) => [entry.path, entry]));
  assert.equal(byPath.get('exams/2025-final.pdf').tier, 'urgent');
  assert.equal(byPath.get('exams/2025-final.pdf').kind, 'renamed');
  assert.deepEqual(byPath.get('exams/2025-final.pdf').impact, {
    resources: 1,
    courses: ['MATH1001'],
  });
  assert.equal(byPath.get('exams/new/midterm.pdf').tier, 'high');
  assert.equal(byPath.get('exams/new/midterm.pdf').new_directory, true);
  // 目录引用只覆盖目录内的文件，不把整仓都算作引用。
  assert.equal(byPath.get('notes/dropped.pdf').tier, 'medium');
  assert.equal(byPath.get('notes/keep.pdf').tier, 'low');
  assert.equal(byPath.get('README.md').tier, 'low');
  assert.equal(byPath.get('build/out.txt').tier, 'low');

  // 聚合按目录计数，资料多的目录在前。
  assert.deepEqual(
    changes.groups.map(({ directory, total }) => [directory, total]),
    [
      ['notes', 2],
      ['', 1],
      ['build', 1],
      ['exams', 1],
      ['exams/new', 1],
    ],
  );
  assert.deepEqual(CHANGE_TIERS, ['urgent', 'high', 'medium', 'low']);
});

test('changes: 报告块自洽，折叠区不跨块，完整清单按上限切分', () => {
  const previous = [file('README.md', blob(1))];
  const next = [file('README.md', blob(2))];
  for (let index = 0; index < 400; index += 1) {
    next.push(file(`exams/2025/paper-${String(index).padStart(4, '0')}.pdf`, blob(100 + index)));
  }
  const changes = analyzeSourceChanges({
    diff: diffFiles(previous, next),
    previousFiles: previous,
    descriptor: DESCRIPTOR,
  });
  const blocks = buildSourceChangeBlocks(
    {
      source_id: 's',
      name: '资料仓库',
      owner: 'Owner',
      repo: 'Repo',
      branch: 'main',
      previous_head: blob(1),
      head_sha: blob(2),
      changes,
    },
    { nowIso: '2026-11-18T00:00:00.000Z', maxBlockChars: 4000 },
  );
  for (const block of blocks) {
    assert.ok(block.length <= 4000, `block too long: ${block.length}`);
    const opened = (block.match(/<details>/g) ?? []).length;
    const closed = (block.match(/<\/details>/g) ?? []).length;
    assert.equal(opened, closed, '折叠区必须在本块内闭合');
  }
  assert.match(blocks[0], /分级：紧急 0 \/ 高 400 \/ 中 0 \/ 低 1/);

  const chunks = chunkBlocks(blocks, 5000);
  assert.ok(chunks.length >= 2);
  for (const chunk of chunks) assert.ok(chunk.length <= 5000);
  const joined = chunks.join('\n');
  assert.match(joined, /paper-0399\.pdf/, '完整清单不能丢文件');
  assert.equal(
    (joined.match(/<details>/g) ?? []).length,
    (joined.match(/<\/details>/g) ?? []).length,
  );

  // 单块超限时按行拆分，不会产出空块。
  const oversized = chunkBlocks(['a\nb\nc'], 100);
  assert.deepEqual(oversized, ['a\nb\nc']);
  assert.deepEqual(chunkBlocks(['x'.repeat(250)], 100), [
    'x'.repeat(100),
    'x'.repeat(100),
    'x'.repeat(50),
  ]);
  assert.throws(() => chunkBlocks([], 10), /too small/);
});

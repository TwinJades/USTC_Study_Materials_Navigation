import assert from 'node:assert/strict';
import { test } from 'node:test';

import { withEvidence } from '../scripts/lib/evidence.mjs';
import {
  consolidateEvents,
  migrate,
  parseRef,
  reconcileLedger,
} from '../scripts/lib/migration.mjs';

const SHA = (char) => char.repeat(64);
const ACTOR = { kind: 'model', name: 'fixture-reviewer' };
const evidence = (level, url, observed) => [{ level, url, observed }];

function location(overrides = {}) {
  return {
    source_id: 'src',
    page_url: 'https://example.org/page',
    download_page: null,
    download_url: null,
    access: 'public',
    license_note: '仅链接原页面',
    attribution: 'fixture',
    ...overrides,
  };
}

function resource(overrides) {
  return {
    id: 'r',
    course_codes: ['C1'],
    type: 'exams',
    title: 'T',
    authors: [],
    notes: '',
    coverage: {
      years: [],
      exam_kind: null,
      exam_form: null,
      has_solutions: null,
      evidence_url: null,
      note: '',
    },
    locations: [location()],
    verified_at: '2026-11-18',
    ...overrides,
  };
}

function fixture() {
  const resources = [
    resource({
      id: 'exam-2018',
      title: '2018 春期末试题',
      coverage: {
        years: [2018],
        exam_kind: 'final',
        exam_form: 'original',
        has_solutions: false,
        evidence_url: 'https://example.org/e2018',
        note: '题卷不含答案',
      },
      locations: [
        location({
          source_id: 'repo',
          page_url: 'https://example.org/blob/e2018.pdf',
          download_page: 'https://example.org/blob/e2018.pdf',
        }),
        location({
          source_id: 'repo',
          page_url: 'https://example.org/blob/e2018.pdf',
          download_url: 'https://example.org/raw/e2018.pdf',
          page_kind: 'file',
          file_snapshot: { sha256: SHA('a'), bytes: 100, checked_at: '2026-11-19' },
        }),
      ],
    }),
    resource({
      id: 'exam-2018-answers',
      title: '2018 春期末试题参考答案',
      coverage: {
        years: [2018],
        exam_kind: 'final',
        exam_form: 'original',
        has_solutions: true,
        evidence_url: 'https://example.org/e2018sol',
        note: '',
      },
      locations: [location({ source_id: 'repo', page_url: 'https://example.org/blob/sol.pdf' })],
    }),
    resource({
      id: 'hw-mixed',
      type: 'homework',
      title: '作业合集',
      locations: [
        location({
          source_id: 'repo',
          page_url: 'https://example.org/tree/hw',
          page_kind: 'directory',
        }),
        location({
          source_id: 'repo',
          page_url: 'https://example.org/blob/hw1.pdf',
          download_url: 'https://example.org/raw/hw1.pdf',
          page_kind: 'file',
          file_snapshot: { sha256: SHA('b'), bytes: 200, checked_at: '2026-11-19' },
        }),
        location({
          source_id: 'repo',
          page_url: 'https://example.org/blob/hw1_sol.pdf',
          download_url: 'https://example.org/raw/hw1_sol.pdf',
          page_kind: 'file',
          file_snapshot: { sha256: SHA('c'), bytes: 300, checked_at: '2026-11-19' },
        }),
      ],
    }),
    resource({
      id: 'post-login',
      type: 'study',
      title: '复习笔记',
      locations: [
        location({
          source_id: 'icourse-club',
          page_url: 'https://icourse.club/course/1/#review-2',
          page_kind: 'page',
          access: 'login',
          attachment_snapshots: [{ sha256: SHA('d'), bytes: 400, checked_at: '2026-11-20' }],
        }),
      ],
    }),
    resource({
      id: 'collection',
      title: '历年试卷合集',
      coverage: {
        years: [2018, 2019],
        exam_kind: 'mixed',
        exam_form: 'original',
        has_solutions: true,
        evidence_url: null,
        note: '',
      },
      locations: [location({ source_id: 'post', page_url: 'https://example.org/collection' })],
    }),
    resource({
      id: 'dup-a',
      title: '2017 春期中',
      coverage: {
        years: [],
        exam_kind: 'midterm',
        exam_form: 'unknown',
        has_solutions: null,
        evidence_url: null,
        note: '',
      },
      locations: [
        location({
          source_id: 'site',
          page_url: 'https://example.org/index',
          download_url: 'https://example.org/17mid.pdf',
          file_snapshot: { sha256: SHA('e'), bytes: 500, checked_at: '2026-11-18' },
        }),
      ],
    }),
    resource({
      id: 'dup-b',
      title: '2020 春期中',
      coverage: {
        years: [2020],
        exam_kind: 'midterm',
        exam_form: 'unknown',
        has_solutions: null,
        evidence_url: null,
        note: '',
      },
      locations: [
        location({
          source_id: 'site',
          page_url: 'https://example.org/index',
          download_url: 'https://example.org/20mid.pdf',
          file_snapshot: { sha256: SHA('e'), bytes: 500, checked_at: '2026-11-18' },
        }),
        location({ source_id: 'mirror', page_url: 'https://example.org/index' }),
      ],
    }),
    resource({
      id: 'term-clash',
      title: '2013春 期末',
      notes: '卷面学期：2013秋',
      coverage: {
        years: [2013],
        exam_kind: 'final',
        exam_form: 'original',
        has_solutions: null,
        evidence_url: null,
        note: '',
      },
    }),
    resource({ id: 'plain', type: 'projects', title: '实验代码' }),
    resource({ id: 'alias', type: 'projects', title: '实验代码（同一入口的另一条旧记录）' }),
  ];
  const records = [
    {
      id: 'grp-2018',
      kind: 'group',
      checked_at: '2026-12-12',
      round: 1,
      actor: ACTOR,
      primary: 'exam-2018',
      members: ['exam-2018-answers'],
      evidence: evidence(
        'body',
        'https://example.org/blob/sol.pdf',
        '首页标题与题卷一致，逐题给出答案',
      ),
    },
    {
      id: 'fact-sol',
      kind: 'fact',
      checked_at: '2026-12-12',
      round: 1,
      actor: ACTOR,
      ref: 'exam-2018-answers#0',
      file: {
        role: 'combined',
        name: 'sol.pdf',
        snapshot: { sha256: SHA('f'), bytes: 600, checked_at: '2026-12-12' },
      },
      evidence: evidence('body', 'https://example.org/blob/sol.pdf', '整件取样'),
    },
    {
      id: 'split-hw',
      kind: 'split',
      checked_at: '2026-12-12',
      round: 1,
      actor: ACTOR,
      resource_id: 'hw-mixed',
      parts: [
        { id: 'hw-mixed~dir', title: '作业目录', entry_kind: 'directory', locations: [0] },
        { id: 'hw-mixed~hw1', title: '作业 1', entry_kind: 'set', locations: [1, 2] },
      ],
      evidence: evidence('entry', 'https://example.org/tree/hw', '目录列出 1 个子目录'),
    },
    {
      id: 'fact-hw1-sol',
      kind: 'fact',
      checked_at: '2026-12-12',
      round: 1,
      actor: ACTOR,
      ref: 'hw-mixed~hw1#2',
      file: { role: 'combined' },
      evidence: evidence('body', 'https://example.org/raw/hw1_sol.pdf', '原题逐题附答案'),
    },
    {
      id: 'rel-part',
      kind: 'relation',
      checked_at: '2026-12-12',
      round: 1,
      actor: ACTOR,
      type: 'part_of',
      from: 'exam-2018',
      to: 'collection',
      locator: { pages: '12-15' },
      evidence: evidence('body', 'https://example.org/collection', '合集第 12–15 页为该卷'),
    },
    {
      id: 'conflict-dup',
      kind: 'conflict',
      checked_at: '2026-12-12',
      round: 1,
      actor: ACTOR,
      refs: ['dup-a', 'dup-b'],
      topic: '同一字节被标为两个年份',
      positions: [{ claim: '17 春' }, { claim: '2020 春' }],
      evidence: evidence('body', 'https://example.org/17mid.pdf', '卷面无年份抬头'),
    },
    {
      id: 'conflict-closed',
      kind: 'conflict',
      checked_at: '2026-12-12',
      round: 1,
      actor: ACTOR,
      refs: ['plain'],
      topic: '归属',
      positions: [{ claim: 'C1' }, { claim: 'C2' }],
      evidence: evidence('entry', 'https://example.org/page', '目录名'),
    },
    {
      id: 'decision-closed',
      kind: 'decision',
      checked_at: '2026-12-12',
      round: 3,
      actor: ACTOR,
      resolves: ['conflict-closed'],
      adopt: { ref: 'plain', set: { kind: 'material' } },
      evidence: evidence('body', 'https://example.org/page', '正文确认为实验代码'),
    },
    {
      id: 'bad-no-evidence',
      kind: 'fact',
      checked_at: '2026-12-12',
      round: 1,
      actor: ACTOR,
      ref: 'plain',
      evidence: [],
    },
    {
      id: 'bad-dangling',
      kind: 'fact',
      checked_at: '2026-12-12',
      round: 1,
      actor: ACTOR,
      ref: 'missing#0',
      evidence: evidence('entry', 'https://example.org/page', 'x'),
    },
    {
      id: 'clash',
      kind: 'fact',
      checked_at: '2026-12-12',
      round: 1,
      actor: ACTOR,
      ref: 'plain',
      teacher: ['王老师'],
      evidence: evidence('entry', 'https://example.org/page', '课程页'),
    },
  ];
  return {
    resources,
    review: { records: [...records, { ...records.at(-1), teacher: ['李老师'] }] },
  };
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}

function run(dataset = fixture()) {
  return migrate(deepFreeze(structuredClone(dataset)));
}

function byId(list, id) {
  const found = list.find((item) => item.id === id);
  assert.ok(found, `找不到 ${id}`);
  return found;
}

function locationKey(location) {
  return [
    location.source_id,
    location.page_url,
    location.download_page,
    location.download_url,
  ].join('|');
}

test('migrate 返回五个数组，且同输入同输出、不改输入', () => {
  const dataset = fixture();
  const first = run(dataset);
  const second = run(dataset);
  for (const key of ['resources', 'ledger', 'files', 'entries', 'issues']) {
    assert.ok(Array.isArray(first[key]), `${key} 必须是数组`);
  }
  assert.deepEqual(first, second);
  assert.deepEqual(dataset, fixture());
});

test('投影兼容旧记录：旧入口一个不丢、一个不重，旧字段原样保留', () => {
  const dataset = fixture();
  const result = run(dataset);
  const expected = new Map();
  for (const resource of dataset.resources) {
    for (const item of resource.locations) {
      const key = locationKey(item);
      expected.set(key, (expected.get(key) ?? 0) + 1);
    }
  }
  const actual = new Map();
  for (const resource of result.resources) {
    for (const item of resource.locations) {
      const key = locationKey(item);
      actual.set(key, (actual.get(key) ?? 0) + 1);
      for (const field of [
        'source_id',
        'page_url',
        'download_page',
        'download_url',
        'access',
        'license_note',
        'attribution',
      ]) {
        assert.ok(field in item, `入口缺少旧字段 ${field}`);
      }
      assert.ok(item.entry_id);
    }
  }
  assert.deepEqual([...actual.entries()].sort(), [...expected.entries()].sort());

  const plain = byId(result.resources, 'plain');
  const original = byId(dataset.resources, 'plain');
  assert.deepEqual(plain.course_codes, original.course_codes);
  assert.equal(plain.title, original.title);
  assert.equal(plain.verified_at, original.verified_at);
  assert.deepEqual(plain.coverage.years, original.coverage.years);
  assert.deepEqual(plain.coverage.exam_kind, original.coverage.exam_kind);
  assert.deepEqual(plain.coverage.has_solutions, original.coverage.has_solutions);
  assert.equal(new Set(result.resources.map((item) => item.id)).size, result.resources.length);
});

test('同一套卷的题面与解答合成一条，保留全部旧 ID 与入口', () => {
  const result = run();
  const merged = byId(result.resources, 'exam-2018');
  assert.deepEqual(merged.legacy_ids, ['exam-2018', 'exam-2018-answers']);
  assert.deepEqual(
    merged.merged.map((item) => item.id),
    ['exam-2018-answers'],
  );
  assert.equal(merged.locations.length, 3);
  assert.equal(merged.coverage.has_solutions, true);
  assert.equal(merged.coverage.solutions, 'combined');
  assert.equal(merged.review.state, 'body-reviewed');
  const solution = merged.versions.find((item) => item.name === 'sol.pdf');
  assert.equal(solution.role, 'combined');
  assert.equal(solution.role_source, 'review');
  assert.equal(solution.sha256, SHA('f'));
  assert.ok(
    merged.relations.some(
      (item) => item.type === 'combined_for' && item.from.file_id === solution.id,
    ),
  );
  assert.equal(
    result.resources.find((item) => item.id === 'exam-2018-answers'),
    undefined,
  );
  const event = result.ledger.find(
    (item) => item.kind === 'resource' && item.legacy_id === 'exam-2018-answers',
  );
  assert.equal(event.action, 'merged');
  assert.equal(event.target_id, 'exam-2018');
  assert.deepEqual(event.evidence_refs, ['grp-2018']);
});

test('拆分：目录独立且没有文件，题面与解答同挂一条，未核读的文件不猜角色', () => {
  const result = run();
  const dir = byId(result.resources, 'hw-mixed~dir');
  assert.equal(dir.entry_kind, 'directory');
  assert.deepEqual(dir.versions, []);
  assert.equal(dir.locations[0].file_id, null);
  assert.equal(dir.locations[0].opens, 'directory');

  const hw1 = byId(result.resources, 'hw-mixed~hw1');
  assert.deepEqual(hw1.legacy_ids, ['hw-mixed']);
  assert.deepEqual(
    hw1.versions.map((item) => item.role),
    ['paper', 'combined'],
  );
  assert.deepEqual(
    hw1.versions.map((item) => item.role_source),
    ['script', 'review'],
  );
  assert.equal(hw1.coverage.solutions, 'combined');
  assert.deepEqual(hw1.course_codes, ['C1']);

  const event = result.ledger.find(
    (item) => item.kind === 'resource' && item.legacy_id === 'hw-mixed',
  );
  assert.equal(event.action, 'split');
  assert.deepEqual(event.target_ids, ['hw-mixed~dir', 'hw-mixed~hw1']);

  const withUnknown = run({
    resources: fixture().resources,
    review: {
      records: [
        {
          id: 'split-hw',
          kind: 'split',
          checked_at: '2026-12-12',
          round: 1,
          actor: ACTOR,
          resource_id: 'hw-mixed',
          parts: [
            { id: 'hw-mixed~dir', title: '作业目录', locations: [0] },
            { id: 'hw-mixed~hw1', title: '作业 1', locations: [1, 2] },
          ],
          evidence: evidence('entry', 'https://example.org/tree/hw', '目录'),
        },
        {
          id: 'fact-unknown',
          kind: 'fact',
          checked_at: '2026-12-12',
          round: 1,
          actor: ACTOR,
          ref: 'hw-mixed~hw1#2',
          file: { role: 'unknown' },
          evidence: evidence('entry', 'https://example.org/raw/hw1_sol.pdf', '未核读'),
        },
      ],
    },
  });
  const unknown = byId(withUnknown.resources, 'hw-mixed~hw1').versions[1];
  assert.equal(unknown.role, null);
  assert.equal(unknown.role_source, 'review-unknown');
  assert.equal(byId(withUnknown.resources, 'hw-mixed~hw1').coverage.solutions, 'unknown');
});

test('同一入口只建一份记录；同一字节只建一份文件，不同套不自动合并', () => {
  const result = run();
  const shared = result.entries.find((item) => item.page_url === 'https://example.org/page');
  assert.deepEqual(shared.legacy_refs.map((item) => item.resource_id).sort(), [
    'alias',
    'plain',
    'term-clash',
  ]);
  const deduped = result.ledger.filter(
    (item) => item.kind === 'location' && item.action === 'deduped',
  );
  assert.deepEqual(deduped.map((item) => `${item.legacy_id}#${item.index}`).sort(), [
    'alias#0',
    'plain#0',
  ]);
  assert.equal(new Set(result.entries.map((item) => item.id)).size, result.entries.length);
  assert.equal(
    result.entries.filter((item) => item.page_url === 'https://example.org/index').length,
    3,
  );

  const sameBytes = result.files.filter((item) => item.sha256 === SHA('e'));
  assert.equal(sameBytes.length, 1);
  assert.deepEqual([...sameBytes[0].resource_ids].sort(), ['dup-a', 'dup-b']);
  assert.deepEqual([...sameBytes[0].names].sort(), ['17mid.pdf', '20mid.pdf']);
  assert.ok(byId(result.resources, 'dup-a'));
  assert.ok(byId(result.resources, 'dup-b'));
  const issue = result.issues.find((item) => item.code === 'same-bytes-different-set');
  assert.equal(issue.severity, 'escalate');
  assert.equal(issue.next, 'second_review');
});

test('仅登录入口：只登记原帖与附件取样，不生成下载直链', () => {
  const result = run();
  const post = byId(result.resources, 'post-login');
  const entry = byId(result.entries, post.locations[0].entry_id);
  assert.equal(entry.opens, 'post');
  assert.equal(entry.requires_login, true);
  assert.equal(entry.download_url, null);
  const file = byId(result.files, post.locations[0].file_id);
  assert.equal(file.role, 'attachment');
  assert.equal(file.name, null);
  assert.deepEqual(file.attachment_snapshots, [
    { sha256: SHA('d'), bytes: 400, checked_at: '2026-11-20' },
  ]);
});

test('汇编保持独立；定位关系只来自手工证据', () => {
  const result = run();
  const collection = byId(result.resources, 'collection');
  assert.equal(collection.entry_kind, 'collection');
  const exam = byId(result.resources, 'exam-2018');
  const relation = exam.relations.find((item) => item.type === 'part_of');
  assert.deepEqual(relation.to, { resource_id: 'collection' });
  assert.deepEqual(relation.locator, { pages: '12-15' });
  assert.deepEqual(relation.evidence, ['rel-part']);
});

test('脚本不编造：没有文字依据就没有教师与学期；文字矛盾即升审而不取舍', () => {
  const result = run();
  const collection = byId(result.resources, 'collection');
  assert.deepEqual(collection.coverage.teacher, []);
  assert.equal(collection.coverage.term, null);
  assert.deepEqual(collection.evidence, []);
  assert.equal(collection.review.state, 'script');

  const clash = byId(result.resources, 'term-clash');
  assert.equal(clash.coverage.term, null);
  const issue = result.issues.find((item) => item.code === 'term-conflict');
  assert.equal(issue.severity, 'escalate');
  assert.deepEqual(issue.refs, ['term-clash']);

  const reviewed = byId(result.resources, 'plain');
  assert.deepEqual(reviewed.coverage.teacher, ['王老师']);
  assert.match(reviewed.coverage.basis.teacher, /^review:clash/);
});

test('手工证据自身有问题时报错并继续；定案可关闭冲突', () => {
  const result = run();
  const codes = result.issues.map((item) => item.code);
  assert.ok(codes.includes('review-invalid'));
  assert.ok(codes.includes('review-dangling-ref'));
  assert.ok(codes.includes('review-id-conflict'));
  const open = result.issues.find(
    (item) => item.code === 'conflict' && item.record_id === 'conflict-dup',
  );
  assert.equal(open.severity, 'escalate');
  const closed = result.issues.find(
    (item) => item.code === 'conflict' && item.record_id === 'conflict-closed',
  );
  assert.equal(closed.severity, 'note');
  assert.equal(closed.next, null);
  assert.equal(byId(result.resources, 'plain').review.state, 'body-reviewed');
});

test('全量对账：每个旧条目与旧入口恰有一条处置', () => {
  const dataset = fixture();
  const result = run(dataset);
  const reconciliation = reconcileLedger(dataset.resources, result);
  assert.equal(reconciliation.ok, true, JSON.stringify(reconciliation.problems));
  const locations = dataset.resources.reduce((sum, item) => sum + item.locations.length, 0);
  assert.equal(reconciliation.counts.legacy_resources, dataset.resources.length);
  assert.equal(reconciliation.counts.legacy_locations, locations);
  assert.equal(result.ledger.filter((item) => item.kind === 'location').length, locations);
  assert.equal(
    result.ledger.filter((item) => item.kind === 'resource').length,
    dataset.resources.length,
  );

  const broken = { ...result, ledger: result.ledger.slice(1) };
  const failed = reconcileLedger(dataset.resources, broken);
  assert.equal(failed.ok, false);
  assert.equal(failed.problems[0].code, 'missing-resource-disposition');
});

test('案底汇总：重复只算一次，同 ID 异内容报冲突，新定案重开并保留旧记录', () => {
  const base = {
    id: 'e1',
    at: '2026-12-12',
    round: 1,
    actor: ACTOR,
    stage: 'disposition',
    subject: { resource_id: 'r', location_index: 0 },
    result: 'kept',
  };
  const merged = consolidateEvents([
    { origin: 'a', events: [base, { ...base }] },
    { origin: 'b', events: [{ ...base, result: 'merged' }] },
    {
      origin: 'c',
      events: [{ id: 'e2', stage: 'attempt', subject: { resource_id: 'r', location_index: 0 } }],
    },
  ]);
  assert.deepEqual(
    merged.conflicts.map((item) => item.id),
    ['e1'],
  );
  assert.equal(merged.events.filter((item) => item.id === 'e1').length, 1);
  assert.equal(merged.events.find((item) => item.id === 'e1').result, 'kept');

  const reopened = consolidateEvents([
    { origin: 'a', events: [base] },
    { origin: 'b', events: [{ ...base, id: 'e3', at: '2026-12-13', round: 2, result: 'merged' }] },
  ]);
  assert.equal(reopened.conflicts.length, 0);
  assert.deepEqual(
    reopened.reopened.map((item) => item.current),
    ['e3'],
  );
  assert.ok(
    reopened.events.some((item) => item.stage === 'reopen' && item.evidence_refs.includes('e1')),
  );
  assert.equal(reopened.events.filter((item) => item.stage === 'disposition').length, 2);

  const invalid = consolidateEvents([{ origin: 'a', events: [{ stage: 'disposition' }] }]);
  assert.equal(invalid.conflicts[0].kind, 'invalid-event');
});

test('引用解析', () => {
  assert.deepEqual(parseRef('abc'), { resource_id: 'abc', index: null });
  assert.deepEqual(parseRef('abc#12'), { resource_id: 'abc', index: 12 });
  assert.deepEqual(parseRef('a#b'), { resource_id: 'a#b', index: null });
});

test('只有一份已核实的独立答案时记 answers_only；含答案标志不等于合一', () => {
  const result = run({
    resources: [
      resource({
        id: 'answers-only',
        title: '2019 秋期末参考答案',
        coverage: {
          years: [2019],
          exam_kind: 'final',
          exam_form: 'original',
          has_solutions: true,
          evidence_url: null,
          note: '',
        },
        locations: [
          location({
            source_id: 'repo',
            page_url: 'https://example.org/blob/2019sol.pdf',
            download_url: 'https://example.org/raw/2019sol.pdf',
            page_kind: 'file',
            file_snapshot: { sha256: SHA('9'), bytes: 700, checked_at: '2026-11-19' },
          }),
        ],
      }),
    ],
    review: {
      records: [
        {
          id: 'fact-answers-only',
          kind: 'fact',
          checked_at: '2026-12-12',
          round: 1,
          actor: ACTOR,
          ref: 'answers-only#0',
          file: { role: 'solution' },
          evidence: evidence('body', 'https://example.org/raw/2019sol.pdf', '逐题给出答案'),
        },
      ],
    },
  });
  const item = byId(result.resources, 'answers-only');
  assert.equal(item.versions[0].role, 'solution');
  assert.equal(item.coverage.has_solutions, true);
  assert.equal(item.coverage.solutions, 'answers_only');
});

test('秋季学期跨年不算矛盾；真正的年份冲突保留 unknown', () => {
  const crossYear = run({
    resources: [
      resource({
        id: 'fall-cross',
        title: '2022 秋期末',
        coverage: {
          years: [2023],
          exam_kind: 'final',
          exam_form: 'original',
          has_solutions: null,
          evidence_url: null,
          note: '',
        },
      }),
    ],
    review: { records: [] },
  });
  const cross = byId(crossYear.resources, 'fall-cross');
  assert.equal(cross.coverage.term, 'fall');
  assert.equal(
    crossYear.issues.some((item) => item.code === 'term-year-mismatch'),
    false,
  );

  const clash = run({
    resources: [
      resource({
        id: 'year-clash',
        title: '2019 秋期末',
        coverage: {
          years: [2021],
          exam_kind: 'final',
          exam_form: 'original',
          has_solutions: null,
          evidence_url: null,
          note: '',
        },
      }),
    ],
    review: { records: [] },
  });
  const item = byId(clash.resources, 'year-clash');
  assert.equal(item.coverage.term, null);
  assert.ok(clash.issues.some((issue) => issue.code === 'term-year-mismatch'));
});

test('跨学年目录只给范围；卷面和文件名相冲突时需要当前年份的正文证据', () => {
  const sample = resource({
    id: 'exam',
    title: '期末',
    notes: '行年份：2023 秋-2024 春；',
    coverage: { years: [2024], exam_kind: 'final', note: '卷面/首页学期：2024 春；' },
  });
  const initial = run({ resources: [sample] });
  assert.equal(initial.resources[0].coverage.term, 'spring');
  assert.deepEqual(initial.issues, []);
  sample.locations[0].download_url = 'https://example.org/23SpFinal.pdf';
  const fact = {
    kind: 'fact',
    id: 'date',
    ref: 'exam',
    checked_at: '2027-01-01',
    round: 2,
    actor: ACTOR,
    set: { exam_year: 2024, term: 'spring' },
    evidence: evidence('entry', sample.locations[0].download_url, '标题写 2024'),
  };
  const review = () => run({ resources: [sample], review: { records: [fact] } });
  assert.ok(review().issues.some((i) => i.code === 'term-year-mismatch'));
  fact.evidence = evidence('body', sample.locations[0].download_url, '卷首 2024-06-17');
  assert.deepEqual(review().issues, []);
  sample.coverage.years = [2025];
  assert.ok(review().issues.some((i) => i.code === 'term-year-mismatch'));
});

test('已核实题解合一的卷套不反配给同年另一班，未配对的答案仍提示', () => {
  const resources = ['同班题卷（含解答）', '另一班题卷', '独立参考答案'].map((title, i) =>
    resource({
      id: String(i),
      title,
      coverage: { years: [2024], exam_kind: 'midterm' },
      locations: [location({ page_url: `https://example.org/${i}.pdf`, page_kind: 'file' })],
    }),
  );
  const record = {
    id: 'joint',
    kind: 'fact',
    ref: '0#0',
    checked_at: '2027-01-01',
    round: 2,
    actor: ACTOR,
    file: { role: 'combined' },
    evidence: evidence('body', 'https://example.org/0.pdf', '题后有解答'),
  };
  const result = run({ resources, review: { records: [record] } });
  assert.deepEqual(
    result.issues.filter((i) => i.code === 'candidate-set').map((i) => i.refs),
    [['2', '0', '1']],
  );
});
test('同帖不同附件共用原帖入口但保留各自摘要和登录要求', () => {
  const resources = ['a', 'b'].map((id) =>
    resource({
      id,
      locations: [
        location({
          page_kind: 'page',
          access: 'login',
          attachment_snapshots: [{ sha256: SHA(id), bytes: 100, checked_at: '2026-12-01' }],
        }),
      ],
    }),
  );
  const result = run({ resources });
  assert.equal(result.entries.length, 1);
  assert.deepEqual(result.files.map((f) => f.attachment_snapshots[0].sha256).sort(), [
    SHA('a'),
    SHA('b'),
  ]);
  assert.equal(result.entries[0].file_ids.length, 2);
  assert.ok(
    result.resources.every(
      (r) => r.locations[0].access === 'login' && !r.locations[0].download_url,
    ),
  );
});

test('错卷判定只排除指定题面，来源变化后重新排队', () => {
  const resources = ['答案', '正考', '补考'].map((id) =>
    resource({
      id,
      title: id,
      coverage: { years: [2021], exam_kind: 'final' },
      locations: [location({ page_url: `https://example.org/${id}` })],
    }),
  );
  const relation = {
    id: 'negative',
    kind: 'relation',
    type: 'different_set',
    from: '答案',
    to: '正考',
    checked_at: '2027-01-01',
    round: 2,
    actor: ACTOR,
    bindings: { '正考#0': 'https://example.org/正考' },
    evidence: evidence('body', 'https://example.org/正考', '题型不同'),
  };
  const review = () => run({ resources, review: { records: [relation] } });
  assert.deepEqual(review().issues.find((i) => i.code === 'candidate-set').refs, ['答案', '补考']);
  resources[1].locations[0].page_url = 'https://example.org/new';
  const changed = review();
  assert.ok(
    changed.issues.some((i) => i.code === 'review-source-changed' && i.severity === 'escalate'),
  );
  assert.deepEqual(changed.issues.find((i) => i.code === 'candidate-set').refs, [
    '答案',
    '正考',
    '补考',
  ]);
});

test('分组时主条目的文件事实不能套给成员同编号入口', () => {
  const resources = ['paper', 'another'].map((id) =>
    resource({ id, locations: [location({ download_url: `https://example.org/${id}.pdf` })] }),
  );
  const base = {
    checked_at: '2027-01-01',
    round: 2,
    actor: ACTOR,
    evidence: evidence('body', 'https://example.org/paper.pdf', '已核题面'),
  };
  const result = run({
    resources,
    review: {
      records: [
        { ...base, id: 'g', kind: 'group', primary: 'paper', members: ['another'] },
        { ...base, id: 'r', kind: 'fact', ref: 'paper#0', file: { role: 'combined' } },
      ],
    },
  });
  const item = result.resources[0];
  assert.equal(item.versions[0].role, 'combined');
  assert.notEqual(item.versions[1].role, 'combined');
  assert.deepEqual(
    result.ledger.find((e) => e.legacy_id === 'another' && e.kind === 'location').evidence_refs,
    [],
  );
});

test('data/evidence 按证据范围进入审计：目录教师停在入口，卷内页码记正文', () => {
  const evidenced = withEvidence(
    [
      resource({
        id: 'ev-teacher',
        title: '目录登记的试卷',
        locations: [
          location({
            source_id: 'repo',
            page_url: 'https://example.org/blob/ev.pdf',
            download_url: 'https://example.org/raw/ev.pdf',
            page_kind: 'file',
            file_snapshot: { sha256: SHA('7'), bytes: 800, checked_at: '2026-11-19' },
          }),
        ],
      }),
      resource({
        id: 'ev-pages',
        title: '历年试卷汇编',
        locations: [
          location({
            source_id: 'repo',
            page_url: 'https://example.org/blob/coll.pdf',
            download_url: 'https://example.org/raw/coll.pdf',
            page_kind: 'file',
            file_snapshot: { sha256: SHA('8'), bytes: 900, checked_at: '2026-11-19' },
          }),
        ],
      }),
    ],
    [
      {
        id: 'ev-teacher',
        url: 'https://example.org/raw/ev.pdf',
        teacher: '张三',
        basis: '核对目录行',
      },
      {
        id: 'ev-pages',
        url: 'https://example.org/raw/coll.pdf',
        sha256: SHA('8'),
        toc: [{ page: 2, title: '2020-2021 学年第一学期期末试题' }],
        basis: '核对原件页码',
      },
    ],
  );
  const result = run({ resources: evidenced, review: { records: [] } });
  const teacherItem = byId(result.resources, 'ev-teacher');
  assert.deepEqual(teacherItem.coverage.teacher, ['张三']);
  assert.equal(teacherItem.evidence.length, 1);
  assert.equal(teacherItem.evidence[0].level, 'entry');
  assert.equal(teacherItem.review.state, 'entry-reviewed');
  assert.equal(teacherItem.coverage.basis.teacher, 'review:https://example.org/raw/ev.pdf');

  const pagesItem = byId(result.resources, 'ev-pages');
  assert.equal(pagesItem.evidence[0].level, 'body');
  assert.equal(pagesItem.review.state, 'body-reviewed');
});

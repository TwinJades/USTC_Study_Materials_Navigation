// 外链历史与处理队列的单元测试（纯函数，不访问网络）。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  EVENT_LIMIT,
  HISTORY_SCHEMA_VERSION,
  PERSISTENT_NO_RESPONSE_RUNS,
  RETAIN_AFTER_RECOVERY_RUNS,
  buildLinkQueues,
  buildQueueNotice,
  buildUrlImpactIndex,
  createEmptyHistory,
  formatLinkQueues,
  formatSourceHealth,
  normalizeHistory,
  summarizeSourceHealth,
  updateLinkHistory,
} from '../scripts/lib/monitor-history.mjs';

const T1 = '2026-11-18T00:00:00.000Z';
const T2 = '2026-11-25T00:00:00.000Z';

function link(url, overrides = {}) {
  return {
    url,
    status: 'reachable',
    http_status: 200,
    reason: 'ok',
    checked_at: T1,
    final_url: url,
    ...overrides,
  };
}

const timeout = (url, at = T1) =>
  link(url, {
    status: 'unknown',
    http_status: null,
    reason: 'timeout',
    checked_at: at,
    final_url: null,
  });
const missing = (url, at = T1) =>
  link(url, { status: 'missing', http_status: 404, reason: 'not_found', checked_at: at });
const blocked = (url, at = T1) =>
  link(url, {
    status: 'unknown',
    http_status: null,
    reason: 'private_host',
    checked_at: at,
    final_url: null,
  });

test('history: 空值归一化为空历史，结构或版本不对时拒绝', () => {
  assert.deepEqual(normalizeHistory(null), createEmptyHistory());
  assert.equal(normalizeHistory(undefined).schema_version, HISTORY_SCHEMA_VERSION);
  assert.throws(() => normalizeHistory([]), { code: 'invalid_history' });
  assert.throws(() => normalizeHistory({ schema_version: 2 }), /schema_version/);
  assert.throws(() => normalizeHistory({ schema_version: 1, links: [] }), /links/);
  assert.throws(() => normalizeHistory({ schema_version: 1, events: {} }), /events/);

  const normalized = normalizeHistory({
    schema_version: 1,
    links: {
      'https://a.example/': { consecutive_failures: 'x', recent: ['ok', 3, 'missing'] },
      'https://b.example/': null,
    },
    events: [{ type: 'failed', url: 'https://a.example/', at: T1 }, { type: 'other' }],
  });
  assert.equal(normalized.links['https://a.example/'].consecutive_failures, 0);
  assert.deepEqual(normalized.links['https://a.example/'].recent, ['ok', 'missing']);
  assert.equal(Object.hasOwn(normalized.links, 'https://b.example/'), false);
  assert.equal(normalized.events.length, 1);
});

test('history: 连续失败按证据累加，预检未放行不产生证据，恢复后淘汰记录', () => {
  const url = 'https://a.example/x';
  const first = updateLinkHistory(null, [timeout(url)], { nowIso: T1 });
  assert.equal(first.changed, true);
  assert.equal(first.history.links[url].consecutive_failures, 1);
  assert.equal(first.events[0].type, 'failed');

  const blockedRun = updateLinkHistory(first.history, [blocked(url, T2)], { nowIso: T2 });
  assert.equal(blockedRun.changed, false);
  assert.equal(blockedRun.history.links[url].consecutive_failures, 1);
  assert.equal(blockedRun.events.length, 0);

  const second = updateLinkHistory(blockedRun.history, [timeout(url, T2)], { nowIso: T2 });
  assert.equal(second.history.links[url].consecutive_failures, 2);
  assert.equal(second.events.length, 0, '持续失败不重复产生事件');

  const recovered = updateLinkHistory(second.history, [link(url, { checked_at: T2 })], {
    nowIso: T2,
  });
  assert.equal(recovered.history.links[url].consecutive_failures, 0);
  assert.equal(recovered.history.links[url].last_success_at, T2);
  assert.equal(recovered.history.links[url].last_success_final_url, url);
  assert.equal(recovered.events[0].type, 'recovered');
  assert.equal(recovered.events[0].consecutive_failures, 2);

  // 恢复后的记录只保留有限轮次，之后不再占用历史文件。
  let history = recovered.history;
  for (let run = 0; run <= RETAIN_AFTER_RECOVERY_RUNS; run += 1) {
    history = updateLinkHistory(history, [link(url, { checked_at: T2 })], { nowIso: T2 }).history;
  }
  assert.equal(Object.hasOwn(history.links, url), false);

  // 健康的入口不进历史，事件数量有上限。
  const healthy = updateLinkHistory(null, [link('https://ok.example/')], { nowIso: T1 });
  assert.deepEqual(healthy.history.links, {});
  assert.equal(healthy.changed, false);

  let noisy = null;
  for (let index = 0; index < EVENT_LIMIT + 20; index += 1) {
    const at = new Date(Date.parse(T1) + index * 1000).toISOString();
    noisy = updateLinkHistory(noisy, [missing(`https://m.example/${index}`, at)], {
      nowIso: at,
    }).history;
    noisy = updateLinkHistory(noisy, [link(`https://m.example/${index}`, { checked_at: at })], {
      nowIso: at,
    }).history;
  }
  assert.equal(noisy.events.length, EVENT_LIMIT);
});

test('history: 队列只在确认失效或持续无响应时入队，并区分有无备用入口', () => {
  const sole = 'https://a.example/sole';
  const backup = 'https://a.example/backup';
  const backupOk = 'https://a.example/ok';
  const flaky = 'https://b.example/flaky';
  const resources = [
    {
      id: 'r1',
      title: '讲义',
      course_codes: ['MATH1001'],
      locations: [{ page_url: sole, download_page: null, download_url: null }],
    },
    {
      id: 'r2',
      title: '试卷',
      course_codes: ['MATH1002'],
      locations: [{ page_url: backup, download_page: null, download_url: backupOk }],
    },
  ];

  const first = updateLinkHistory(null, [missing(sole), timeout(flaky), link(backupOk)], {
    nowIso: T1,
  });
  let queues = buildLinkQueues({
    links: [missing(sole), timeout(flaky), link(backupOk)],
    previous: null,
    next: first.history,
    events: first.events,
    resources,
  });
  assert.equal(queues.counts.failed, 1, '确认 404 立即入队');
  assert.equal(queues.counts.watching, 1, '单次无响应只观察');
  assert.equal(queues.failed[0].url, sole);
  assert.equal(queues.failed[0].sole_entry, true);
  assert.equal(queues.failed[0].newly_failed, true);

  const second = updateLinkHistory(
    first.history,
    [
      missing(sole, T2),
      timeout(flaky, T2),
      link(backupOk, { checked_at: T2 }),
      missing(backup, T2),
    ],
    { nowIso: T2 },
  );
  queues = buildLinkQueues({
    links: [
      missing(sole, T2),
      timeout(flaky, T2),
      link(backupOk, { checked_at: T2 }),
      missing(backup, T2),
    ],
    previous: first.history,
    next: second.history,
    events: second.events,
    resources,
  });
  assert.equal(PERSISTENT_NO_RESPONSE_RUNS, 2);
  assert.equal(queues.counts.failed, 3);
  assert.equal(queues.counts.persistent, 1);
  assert.deepEqual(
    queues.failed.map(({ url, sole_entry, newly_failed }) => [url, sole_entry, newly_failed]),
    [
      [sole, true, false],
      [backup, false, true],
      [flaky, false, false],
    ],
  );
  assert.match(formatLinkQueues(queues).join('\n'), /MATH1001/);

  const third = updateLinkHistory(
    second.history,
    [link(sole, { checked_at: T2 }), link(flaky, { checked_at: T2 }), link(backupOk), link(backup)],
    { nowIso: T2 },
  );
  queues = buildLinkQueues({
    links: [
      link(sole, { checked_at: T2 }),
      link(flaky, { checked_at: T2 }),
      link(backupOk),
      link(backup),
    ],
    previous: second.history,
    next: third.history,
    events: third.events,
    resources,
  });
  assert.equal(queues.counts.failed, 0);
  assert.equal(queues.counts.recovered, 3);
  assert.match(formatLinkQueues(queues).join('\n'), /已恢复/);
});

test('history: 整站无响应合并为一条，不为每个入口生成独立待办', () => {
  const down = Array.from({ length: 6 }, (_, index) => `https://down.example/${index}`);
  const up = 'https://up.example/page';
  const resources = down.map((url, index) => ({
    id: `r${index}`,
    title: `资料 ${index}`,
    course_codes: [`C${index}`],
    locations: [{ page_url: url }],
  }));
  const first = updateLinkHistory(null, [...down.map((url) => timeout(url)), link(up)], {
    nowIso: T1,
  });
  const second = updateLinkHistory(
    first.history,
    [...down.map((url) => timeout(url, T2)), link(up, { checked_at: T2 })],
    { nowIso: T2 },
  );
  const queues = buildLinkQueues({
    links: [...down.map((url) => timeout(url, T2)), link(up, { checked_at: T2 })],
    previous: first.history,
    next: second.history,
    events: second.events,
    resources,
  });
  assert.equal(queues.outages.length, 1);
  assert.equal(queues.outages[0].host, 'down.example');
  assert.equal(queues.outages[0].count, 6);
  assert.equal(queues.failed.length, 0, '整站故障不再逐条列出');
  assert.equal(queues.counts.outage_urls, 6);
  assert.match(formatLinkQueues(queues).join('\n'), /来源整体故障/);

  // 少量失败不合并：同一站点只有两条异常时仍逐条处理。
  const few = buildLinkQueues({
    links: [timeout(down[0]), timeout(down[1]), link(up)],
    previous: first.history,
    next: second.history,
    events: [],
    resources,
  });
  assert.equal(few.outages.length, 0);
  assert.equal(few.failed.length, 2);
});

test('history: 来源健康概览统计资料、课程、仅依赖单一来源的课程与异常入口', () => {
  const sources = [
    { id: 'big', name: '大来源', url: 'https://big.example/' },
    { id: 'small', name: '小来源', url: 'https://small.example/' },
  ];
  const resources = [
    {
      id: 'r1',
      course_codes: ['A'],
      locations: [{ source_id: 'big', page_url: 'https://big.example/1' }],
    },
    {
      id: 'r2',
      course_codes: ['B'],
      locations: [
        { source_id: 'big', page_url: 'https://big.example/2' },
        { source_id: 'small', page_url: 'https://small.example/2' },
      ],
    },
  ];
  const links = [
    link('https://big.example/1'),
    missing('https://big.example/2'),
    link('https://small.example/2'),
    blocked('https://big.example/'),
  ];
  const summary = summarizeSourceHealth({ links, resources, sources });
  assert.deepEqual(summary[0], {
    source_id: 'big',
    name: '大来源',
    resources: 2,
    courses: 2,
    sole_source_courses: 1,
    urls: 3,
    failing: 1,
    no_evidence: 1,
  });
  assert.equal(summary[1].source_id, 'small');
  assert.equal(summary[1].sole_source_courses, 0);

  const text = formatSourceHealth(summary).join('\n');
  assert.match(text, /大来源：2 条资料、2 门课（1 门仅依赖该来源）、异常入口 1 条/);
  assert.equal(formatSourceHealth([]).length, 0);

  const impact = buildUrlImpactIndex(resources, sources);
  assert.deepEqual(impact.get('https://big.example/').sources, ['big']);
  assert.deepEqual(
    impact.get('https://big.example/1').resources.map(({ id }) => id),
    ['r1'],
  );
});

test('history: 通知只在状态变化的那一轮生成，持续异常与单次无响应都不提醒', () => {
  const url = 'https://a.example/x';
  const other = 'https://b.example/y';
  const advance = (previous, links, at) => {
    const { history, events } = updateLinkHistory(previous, links, { nowIso: at });
    return {
      history,
      notice: buildQueueNotice(
        buildLinkQueues({ links, previous, next: history, events, resources: [] }),
        previous,
      ),
    };
  };

  const first = advance(null, [timeout(url)], T1);
  assert.equal(first.notice, null, '单次无响应不提醒');
  assert.equal(first.history.links[url].consecutive_failures, 1);

  const second = advance(first.history, [timeout(url, T2)], T2);
  assert.match(second.notice.text, /持续无响应：未关联正式资料 https:\/\/a\.example\/x/);
  assert.match(second.notice.marker, /^<!-- ustc-source-monitor queue=[0-9a-f]{32} -->$/);
  assert.equal(second.history.links[url].consecutive_failures, 2);

  const third = advance(second.history, [timeout(url, T2)], T2);
  assert.equal(third.history.links[url].consecutive_failures, 3);
  assert.equal(third.notice, null, '持续中的异常不重复提醒');

  const fourth = advance(third.history, [link(url, { checked_at: T2 })], T2);
  assert.match(
    fourth.notice.text,
    /恢复响应：https:\/\/a\.example\/x（此前连续 3 次，请求无响应）/,
  );

  const fifth = advance(fourth.history, [missing(url, T2)], T2);
  assert.match(fifth.notice.text, /已确认失效：未关联正式资料 https:\/\/a\.example\/x/);

  const sixth = advance(fifth.history, [missing(url, T2), missing(other, T2)], T2);
  assert.equal(sixth.history.links[url].last_category, 'missing');
  assert.match(sixth.notice.text, /已确认失效：未关联正式资料 https:\/\/b\.example\/y/);
  assert.doesNotMatch(sixth.notice.text, /a\.example/, '已提醒过的失效不再重复');

  const seventh = advance(sixth.history, [missing(url, T2), missing(other, T2)], T2);
  assert.equal(seventh.notice, null, '两条都已提醒过，本轮没有新变化');
});

test('history: 同一轮重试得到同一个标记，历史推进后的同样变化得到新标记', () => {
  const url = 'https://a.example/x';
  const advance = (previous, links, at) => {
    const { history, events } = updateLinkHistory(previous, links, { nowIso: at });
    return {
      history,
      notice: buildQueueNotice(
        buildLinkQueues({ links, previous, next: history, events, resources: [] }),
        previous,
      ),
    };
  };

  const first = advance(null, [timeout(url)], T1);
  const second = advance(first.history, [timeout(url, T2)], T2);
  assert.equal(
    buildQueueNotice(
      buildLinkQueues({
        links: [timeout(url, T2)],
        previous: first.history,
        next: second.history,
        events: [],
        resources: [],
      }),
      first.history,
    ).marker,
    second.notice.marker,
    '同一轮重试不会重复发评论',
  );

  // 恢复后再次连续无响应：文字相同，但历史已推进，必须得到新的标记。
  const recovered = advance(second.history, [link(url, { checked_at: T2 })], T2);
  const again = advance(recovered.history, [timeout(url, T2)], T2);
  const repeated = advance(again.history, [timeout(url, T2)], T2);
  assert.equal(repeated.notice.text, second.notice.text);
  assert.notEqual(
    repeated.notice.marker,
    second.notice.marker,
    '再次发生的同样变化不能被当成旧评论跳过',
  );
});

test('history: 来源整体故障只在其首次达到持续无响应时提醒一次', () => {
  const down = Array.from({ length: 6 }, (_, index) => `https://down.example/${index}`);
  const advance = (previous, at) => {
    const links = down.map((url) => timeout(url, at));
    const { history, events } = updateLinkHistory(previous, links, { nowIso: at });
    return {
      history,
      notice: buildQueueNotice(
        buildLinkQueues({ links, previous, next: history, events, resources: [] }),
        previous,
      ),
    };
  };

  const first = advance(null, T1);
  assert.equal(first.notice, null);
  const second = advance(first.history, T2);
  assert.match(second.notice.text, /来源整体故障：down\.example 6 个入口持续无响应，影响 0 条资料/);
  assert.equal(advance(second.history, T2).notice, null);
});

test('history: 通知正文不触发提及，超出上限时注明省略条数', () => {
  const urls = Array.from({ length: 25 }, (_, index) => `https://a.example/@team/${index}`);
  const links = urls.map((url) => missing(url));
  const { history, events } = updateLinkHistory(null, links, { nowIso: T1 });
  const queues = buildLinkQueues({ links, previous: null, next: history, events, resources: [] });
  const notice = buildQueueNotice(queues, null);
  assert.ok(!notice.text.includes('@'), '地址里的 @ 不应触发提及');
  assert.match(notice.text, /… 另有 5 条见历史文件/);
  assert.equal(notice.text.split('\n').length, 21);

  const truncated = buildQueueNotice(queues, null, { maxChars: 100 });
  assert.ok(truncated.text.length <= 100);
  assert.ok(truncated.text.endsWith('…'));
  assert.throws(() => buildQueueNotice(queues, null, { maxChars: 10 }), /too small/);
  assert.equal(buildQueueNotice(null, null), null);
});

// 外链健康的有限历史与处理队列。纯函数：只整理巡检记录，不发起请求、不改正式数据。
//
// 约束与口径：
// - 证据不足的检查（预检未放行、从未检查）不计入连续失败，也不产生事件：环境受限的一次
//   巡检不能说明入口有问题。
// - 只有确认的 404/410 立即进入待处理队列；请求无响应要连续达到阈值才算持续异常，
//   单次超时只留在「观察中」，避免把网络抖动当成失效。
// - 历史只保留有异常或刚恢复的入口，并在恢复若干轮后淘汰，避免长期保存无用记录。
// - 队列只描述影响范围与优先级，不删除资料、不改写入口，也不直接写正式索引。

import { createHash } from 'node:crypto';

import { classifyHealth } from '../../site/assets/health-evidence.mjs';

export const HISTORY_SCHEMA_VERSION = 1;
export const HISTORY_RELATIVE_PATH = 'data/monitoring-history.json';
export const PERSISTENT_NO_RESPONSE_RUNS = 2;
export const RECENT_STATUS_LIMIT = 8;
export const EVENT_LIMIT = 200;
export const RETAIN_AFTER_RECOVERY_RUNS = 4;
export const HOST_OUTAGE_MIN_URLS = 5;
export const HOST_OUTAGE_MIN_RATIO = 0.5;

const FAILING = new Set(['missing', 'no_response']);
const NO_EVIDENCE = new Set(['preflight', 'unchecked']);
const RESPONDING = new Set(['responded', 'auth']);

export class HistoryError extends Error {
  constructor(message, { code = 'invalid_history', cause } = {}) {
    super(message);
    this.name = 'HistoryError';
    this.code = code;
    if (cause) this.cause = cause;
  }
}

export function createEmptyHistory() {
  return { schema_version: HISTORY_SCHEMA_VERSION, updated_at: null, links: {}, events: [] };
}

function isIsoTime(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function countOf(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function normalizeEntry(raw) {
  const entry = {
    consecutive_failures: countOf(raw?.consecutive_failures),
    last_category: typeof raw?.last_category === 'string' ? raw.last_category : null,
    last_checked_at: isIsoTime(raw?.last_checked_at) ? raw.last_checked_at : null,
    last_success_at: isIsoTime(raw?.last_success_at) ? raw.last_success_at : null,
    last_success_final_url:
      typeof raw?.last_success_final_url === 'string' ? raw.last_success_final_url : null,
    last_change_at: isIsoTime(raw?.last_change_at) ? raw.last_change_at : null,
    first_failed_at: isIsoTime(raw?.first_failed_at) ? raw.first_failed_at : null,
    runs_since_change: countOf(raw?.runs_since_change),
    recent: Array.isArray(raw?.recent)
      ? raw.recent.filter((item) => typeof item === 'string').slice(-RECENT_STATUS_LIMIT)
      : [],
  };
  return entry;
}

/** 校验并规整历史文件；结构或版本不对时抛错，避免把损坏的远端状态当成空历史覆盖掉。 */
export function normalizeHistory(raw) {
  if (raw === null || raw === undefined) return createEmptyHistory();
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HistoryError('外链历史文件必须是对象');
  }
  if (raw.schema_version !== HISTORY_SCHEMA_VERSION) {
    throw new HistoryError(
      `外链历史文件的 schema_version 必须为 ${HISTORY_SCHEMA_VERSION}，实际为 ${String(raw.schema_version)}`,
    );
  }
  if (raw.links !== undefined && raw.links !== null) {
    if (typeof raw.links !== 'object' || Array.isArray(raw.links)) {
      throw new HistoryError('外链历史文件的 links 必须是对象');
    }
  }
  if (raw.events !== undefined && raw.events !== null && !Array.isArray(raw.events)) {
    throw new HistoryError('外链历史文件的 events 必须是数组');
  }

  const links = {};
  for (const [url, entry] of Object.entries(raw.links ?? {})) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    links[url] = normalizeEntry(entry);
  }
  const events = [];
  for (const event of raw.events ?? []) {
    if (!event || typeof event !== 'object' || Array.isArray(event)) continue;
    if (event.type !== 'failed' && event.type !== 'recovered') continue;
    if (typeof event.url !== 'string' || !isIsoTime(event.at)) continue;
    events.push({
      type: event.type,
      url: event.url,
      at: event.at,
      category: typeof event.category === 'string' ? event.category : null,
      previous_category:
        typeof event.previous_category === 'string' ? event.previous_category : null,
      consecutive_failures: countOf(event.consecutive_failures),
    });
  }
  return {
    schema_version: HISTORY_SCHEMA_VERSION,
    updated_at: isIsoTime(raw.updated_at) ? raw.updated_at : null,
    ...(raw.directories ? { directories: raw.directories } : {}),
    links,
    events: events.slice(0, EVENT_LIMIT),
  };
}

function pushRecent(entry, category) {
  entry.recent = [...entry.recent, category].slice(-RECENT_STATUS_LIMIT);
}

/**
 * 用本轮检查结果推进历史。
 * @returns {{history: object, events: object[], changed: boolean}}
 */
export function updateLinkHistory(previous, links, { nowIso } = {}) {
  const before = normalizeHistory(previous);
  const linksObject = {};
  const events = [];
  const checkedAt = isIsoTime(nowIso) ? nowIso : new Date().toISOString();

  for (const link of Array.isArray(links) ? links : []) {
    if (!link || typeof link.url !== 'string') continue;
    const category = classifyHealth(link);
    const prior = before.links[link.url] ?? null;
    const at = isIsoTime(link.checked_at) ? link.checked_at : checkedAt;

    if (NO_EVIDENCE.has(category)) {
      // 没有发出请求或没有记录：本轮不产生任何证据，原样保留。
      if (prior) linksObject[link.url] = prior;
      continue;
    }

    if (FAILING.has(category)) {
      const entry = prior ? { ...prior, recent: [...prior.recent] } : normalizeEntry(null);
      const wasFailing = prior !== null && prior.consecutive_failures > 0;
      if (wasFailing) {
        entry.consecutive_failures = prior.consecutive_failures + 1;
        entry.runs_since_change += 1;
      } else {
        entry.consecutive_failures = 1;
        entry.first_failed_at = at;
        entry.last_change_at = at;
        entry.runs_since_change = 0;
        events.push({
          type: 'failed',
          url: link.url,
          at,
          category,
          previous_category: prior?.last_category ?? null,
          consecutive_failures: 1,
        });
      }
      entry.last_category = category;
      entry.last_checked_at = at;
      pushRecent(entry, category);
      linksObject[link.url] = entry;
      continue;
    }

    if (RESPONDING.has(category) && link.status === 'reachable' && category === 'responded') {
      if (!prior) continue;
      const entry = { ...prior, recent: [...prior.recent] };
      if (prior.consecutive_failures > 0) {
        events.push({
          type: 'recovered',
          url: link.url,
          at,
          category,
          previous_category: prior.last_category,
          consecutive_failures: prior.consecutive_failures,
        });
        entry.consecutive_failures = 0;
        entry.first_failed_at = null;
        entry.last_change_at = at;
        entry.runs_since_change = 0;
      } else {
        entry.runs_since_change += 1;
      }
      entry.last_category = category;
      entry.last_checked_at = at;
      if (category === 'responded') {
        entry.last_success_at = at;
        entry.last_success_final_url = typeof link.final_url === 'string' ? link.final_url : null;
      }
      pushRecent(entry, category);
      if (entry.runs_since_change <= RETAIN_AFTER_RECOVERY_RUNS) linksObject[link.url] = entry;
      continue;
    }

    if (prior) linksObject[link.url] = prior;
  }

  const merged = [...events, ...before.events].slice(0, EVENT_LIMIT);
  const history = {
    schema_version: HISTORY_SCHEMA_VERSION,
    updated_at: checkedAt,
    links: linksObject,
    events: merged,
  };
  const changed =
    JSON.stringify({ links: before.links, events: before.events }) !==
    JSON.stringify({ links: history.links, events: history.events });
  return { history, events, changed };
}

function locationUrls(location) {
  const urls = [];
  for (const field of ['page_url', 'download_page', 'download_url']) {
    const value = location?.[field];
    if (typeof value === 'string' && value.trim()) urls.push(value.trim());
  }
  return urls;
}

/** URL → 受影响的资料与来源；每条资料带上它的全部入口，用于判断是否有备用入口。 */
export function buildUrlImpactIndex(resources = [], sources = []) {
  const index = new Map();
  const entryFor = (url) => {
    let entry = index.get(url);
    if (!entry) {
      entry = { resources: [], sources: [] };
      index.set(url, entry);
    }
    return entry;
  };
  for (const resource of resources) {
    const urls = [...new Set((resource?.locations ?? []).flatMap(locationUrls))];
    const summary = {
      id: typeof resource?.id === 'string' ? resource.id : null,
      title: typeof resource?.title === 'string' ? resource.title : '',
      course_codes: Array.isArray(resource?.course_codes)
        ? resource.course_codes.filter((code) => typeof code === 'string')
        : [],
      urls,
    };
    for (const url of urls) entryFor(url).resources.push(summary);
  }
  for (const source of sources) {
    if (typeof source?.url === 'string' && source.url.trim()) {
      entryFor(source.url.trim()).sources.push(source.id ?? null);
    }
  }
  return index;
}

function hostnameOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function unique(values) {
  return [...new Set(values)];
}

/**
 * 生成待处理、已恢复与观察中的队列。
 * @param {object} options
 * @param {Array} options.links 本轮检查记录
 * @param {object} options.previous 推进前的历史
 * @param {object} options.next 推进后的历史
 * @param {Array} options.events 本轮事件
 */
export function buildLinkQueues({
  links = [],
  previous,
  next,
  events = [],
  resources = [],
  sources = [],
} = {}) {
  const before = normalizeHistory(previous);
  const after = normalizeHistory(next);
  const impactIndex = buildUrlImpactIndex(resources, sources);
  const reachable = new Set(links.filter((l) => l?.status === 'reachable').map((l) => l.url));
  const categoryOf = new Map();
  const checkedPerHost = new Map();
  for (const link of links) {
    if (!link || typeof link.url !== 'string') continue;
    const category = classifyHealth(link);
    categoryOf.set(link.url, category);
    if (NO_EVIDENCE.has(category)) continue;
    const host = hostnameOf(link.url);
    checkedPerHost.set(host, (checkedPerHost.get(host) ?? 0) + 1);
  }

  const items = [];
  const watching = [];
  for (const link of links) {
    if (!link || typeof link.url !== 'string') continue;
    const category = categoryOf.get(link.url);
    if (!FAILING.has(category)) continue;
    const entry = after.links[link.url] ?? null;
    const prior = before.links[link.url] ?? null;
    const streak = entry?.consecutive_failures ?? 1;
    const impact = impactIndex.get(link.url) ?? { resources: [], sources: [] };
    const affected = impact.resources.map((resource) => ({ ...resource }));
    const soleEntry = affected.some(
      (resource) => !resource.urls.some((url) => url !== link.url && reachable.has(url)),
    );
    const base = {
      url: link.url,
      host: hostnameOf(link.url),
      category,
      streak,
      first_failed_at: entry?.first_failed_at ?? null,
      last_success_at: entry?.last_success_at ?? null,
      last_success_final_url: entry?.last_success_final_url ?? null,
      newly_failed: !(prior && prior.consecutive_failures > 0),
      sole_entry: soleEntry,
      resources: affected,
      source_ids: unique(impact.sources.filter(Boolean)),
    };
    const confirmed = category === 'missing';
    if (confirmed || streak >= PERSISTENT_NO_RESPONSE_RUNS) items.push(base);
    else watching.push(base);
  }

  // 同一站点大量无响应时合并为一条，避免整站故障生成成百上千条独立待办。
  const byHost = new Map();
  for (const item of items) {
    if (item.category !== 'no_response') continue;
    if (!byHost.has(item.host)) byHost.set(item.host, []);
    byHost.get(item.host).push(item);
  }
  const outages = [];
  const collapsed = new Set();
  for (const [host, group] of byHost) {
    const checked = checkedPerHost.get(host) ?? group.length;
    if (group.length < HOST_OUTAGE_MIN_URLS) continue;
    if (group.length / checked < HOST_OUTAGE_MIN_RATIO) continue;
    for (const item of group) collapsed.add(item.url);
    const resourcesOfGroup = [];
    const seen = new Set();
    for (const item of group) {
      for (const resource of item.resources) {
        const key = resource.id ?? resource.urls.join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        resourcesOfGroup.push(resource);
      }
    }
    outages.push({
      host,
      urls: group.map((item) => item.url),
      count: group.length,
      checked,
      newly_failed: group.some((item) => item.newly_failed),
      sole_entry: group.some((item) => item.sole_entry),
      resources: resourcesOfGroup,
      source_ids: unique(group.flatMap((item) => item.source_ids)),
    });
  }
  outages.sort((a, b) => b.count - a.count || (a.host < b.host ? -1 : a.host > b.host ? 1 : 0));

  const failed = items
    .filter((item) => !collapsed.has(item.url))
    .sort(
      (a, b) =>
        Number(b.sole_entry) - Number(a.sole_entry) ||
        Number(b.category === 'missing') - Number(a.category === 'missing') ||
        b.streak - a.streak ||
        (a.url < b.url ? -1 : a.url > b.url ? 1 : 0),
    );
  const newlyFailed = [
    ...failed.filter((item) => item.newly_failed),
    ...outages.filter((outage) => outage.newly_failed),
  ];
  const recovered = events.filter((event) => event.type === 'recovered');
  const persistent = failed.filter((item) => item.category === 'no_response');

  return {
    failed,
    outages,
    newly_failed: newlyFailed,
    persistent,
    recovered,
    watching,
    counts: {
      failed: failed.length,
      outages: outages.length,
      outage_urls: outages.reduce((sum, outage) => sum + outage.count, 0),
      newly_failed: newlyFailed.length,
      persistent: persistent.length,
      recovered: recovered.length,
      watching: watching.length,
      sole_entry: failed.filter((item) => item.sole_entry).length,
    },
  };
}

/** 核心来源健康概览：资料数、仅依赖该来源的课程数与本轮异常入口数。 */
export function summarizeSourceHealth({ links = [], resources = [], sources = [] } = {}) {
  const categoryOf = new Map();
  for (const link of links) {
    if (link && typeof link.url === 'string') categoryOf.set(link.url, classifyHealth(link));
  }

  const courseSources = new Map();
  const perSource = new Map();
  for (const source of sources) {
    if (!source || typeof source.id !== 'string') continue;
    perSource.set(source.id, {
      source_id: source.id,
      name: typeof source.name === 'string' ? source.name : source.id,
      resources: 0,
      courses: new Set(),
      sole_source_courses: 0,
      urls: new Set(),
      failing: 0,
      no_evidence: 0,
    });
  }

  for (const resource of resources) {
    const locations = Array.isArray(resource?.locations) ? resource.locations : [];
    const ids = unique(
      locations
        .map((location) => location?.source_id)
        .filter((id) => typeof id === 'string' && perSource.has(id)),
    );
    for (const id of ids) {
      const entry = perSource.get(id);
      entry.resources += 1;
      for (const url of locations
        .filter((location) => location?.source_id === id)
        .flatMap(locationUrls)) {
        entry.urls.add(url);
      }
    }
    for (const code of Array.isArray(resource?.course_codes) ? resource.course_codes : []) {
      if (typeof code !== 'string') continue;
      if (!courseSources.has(code)) courseSources.set(code, new Set());
      for (const id of ids) courseSources.get(code).add(id);
    }
  }
  for (const source of sources) {
    const entry = perSource.get(source?.id);
    if (entry && typeof source.url === 'string' && source.url.trim()) {
      entry.urls.add(source.url.trim());
    }
  }

  const summary = [];
  for (const entry of perSource.values()) {
    let failing = 0;
    let noEvidence = 0;
    for (const url of entry.urls) {
      const category = categoryOf.get(url);
      if (category === undefined) continue;
      if (FAILING.has(category)) failing += 1;
      else if (NO_EVIDENCE.has(category)) noEvidence += 1;
    }
    let sole = 0;
    for (const [code, ids] of courseSources) {
      if (!ids.has(entry.source_id)) continue;
      entry.courses.add(code);
      if (ids.size === 1) sole += 1;
    }
    summary.push({
      source_id: entry.source_id,
      name: entry.name,
      resources: entry.resources,
      courses: entry.courses.size,
      sole_source_courses: sole,
      urls: entry.urls.size,
      failing,
      no_evidence: noEvidence,
    });
  }
  summary.sort(
    (a, b) =>
      b.resources - a.resources ||
      b.sole_source_courses - a.sole_source_courses ||
      (a.source_id < b.source_id ? -1 : a.source_id > b.source_id ? 1 : 0),
  );
  return summary;
}

const CATEGORY_LABELS = {
  missing: '确认 404/410',
  no_response: '请求无响应',
  responded: '已响应',
  auth: '需登录或认证',
};

function describeResources(resources) {
  if (resources.length === 0) return '未关联正式资料';
  const courses = unique(resources.flatMap((resource) => resource.course_codes));
  const titles = resources
    .map((resource) => resource.title || resource.id)
    .filter(Boolean)
    .slice(0, 2);
  const parts = [];
  if (courses.length > 0) parts.push(courses.join('、'));
  if (titles.length > 0) parts.push(`「${titles.join('」「')}」`);
  parts.push(`${resources.length} 条资料`);
  return parts.join(' ');
}

/** 把队列渲染为面向维护者的文本行。 */
export function formatLinkQueues(queues, { limit = 20 } = {}) {
  if (!queues) return [];
  const { counts } = queues;
  const lines = [];
  if (counts.failed + counts.outages === 0 && counts.recovered === 0 && counts.watching === 0) {
    return lines;
  }
  lines.push(
    `处理队列：待处理 ${counts.failed + counts.outages} 条（新增 ${counts.newly_failed}、持续无响应 ${counts.persistent}、无备用入口 ${counts.sole_entry}），已恢复 ${counts.recovered} 条，观察中 ${counts.watching} 条。`,
  );
  for (const outage of queues.outages.slice(0, limit)) {
    lines.push(
      `- [来源整体故障] ${outage.host}：${outage.count} 条无响应（该站本轮检查 ${outage.checked} 条），影响 ${outage.resources.length} 条资料${outage.newly_failed ? '；本轮新增' : ''}`,
    );
  }
  for (const item of queues.failed.slice(0, limit)) {
    const label = CATEGORY_LABELS[item.category] ?? item.category;
    const history =
      item.category === 'missing'
        ? `确认失效${item.last_success_at ? `，上次成功 ${item.last_success_at}` : ''}`
        : `连续 ${item.streak} 次无响应${item.first_failed_at ? `，自 ${item.first_failed_at}` : ''}`;
    lines.push(
      `- [${label}${item.newly_failed ? ' · 新增' : ''}] ${item.url}（${history}）：${describeResources(item.resources)}${item.sole_entry ? '；无备用入口，优先处理' : '；有备用入口'}`,
    );
  }
  const hidden =
    counts.failed +
    counts.outages -
    Math.min(limit, counts.failed) -
    Math.min(limit, counts.outages);
  if (hidden > 0) lines.push(`- … 另有 ${hidden} 条见历史文件`);
  for (const event of queues.recovered.slice(0, limit)) {
    lines.push(
      `- [已恢复] ${event.url}（此前连续 ${event.consecutive_failures} 次${event.previous_category ? `，${CATEGORY_LABELS[event.previous_category] ?? event.previous_category}` : ''}）`,
    );
  }
  if (queues.watching.length > 0) {
    lines.push(
      `- 观察中（单次无响应，不判为失效）：${queues.watching
        .slice(0, 5)
        .map((item) => item.url)
        .join('、')}${queues.watching.length > 5 ? ` 等 ${queues.watching.length} 条` : ''}`,
    );
  }
  return lines;
}

/** 核心来源健康概览文本行：按资料数取前几名，并列出本轮有异常入口的来源。 */
export function formatSourceHealth(summary, { limit = 5 } = {}) {
  if (!Array.isArray(summary) || summary.length === 0) return [];
  const top = summary.filter((entry) => entry.resources > 0).slice(0, limit);
  const failing = summary
    .filter((entry) => entry.failing > 0 && !top.includes(entry))
    .slice(0, limit);
  if (top.length === 0 && failing.length === 0) return [];
  const lines = ['核心来源健康（按关联资料数）：'];
  for (const entry of top) {
    lines.push(
      `- ${entry.name}：${entry.resources} 条资料、${entry.courses} 门课（${entry.sole_source_courses} 门仅依赖该来源）、异常入口 ${entry.failing} 条`,
    );
  }
  for (const entry of failing) {
    lines.push(`- ${entry.name}：异常入口 ${entry.failing} 条（本轮检查 ${entry.urls} 条）`);
  }
  return lines;
}

const NOTICE_ROW_LIMIT = 20;

/**
 * 只在状态发生变化的这一轮生成一条通知：确认失效、首次达到持续无响应、来源整体故障、
 * 恢复响应。持续中的异常不再重复提醒，单次无响应也不提醒。
 * @returns {{marker: string, text: string} | null} 本轮无需通知时返回 null
 */
export function buildQueueNotice(queues, previous, { maxChars = 24_000 } = {}) {
  if (!queues) return null;
  if (!Number.isInteger(maxChars) || maxChars < 100) throw new TypeError('maxChars is too small');
  const before = normalizeHistory(previous);
  const rows = [];

  for (const item of queues.failed) {
    const prior = before.links[item.url];
    const confirmed = item.category === 'missing' && prior?.last_category !== 'missing';
    const persistent =
      item.category === 'no_response' && item.streak === PERSISTENT_NO_RESPONSE_RUNS;
    if (!confirmed && !persistent) continue;
    // 未关联正式资料的入口无从判断备用入口，不写这个标签。
    const backup =
      item.resources.length > 0 ? `（${item.sole_entry ? '无备用入口' : '有备用入口'}）` : '';
    rows.push(
      `${confirmed ? '已确认失效' : '持续无响应'}${backup}：${describeResources(item.resources)} ${item.url}`,
    );
  }
  for (const outage of queues.outages) {
    const becamePersistent = outage.urls.some(
      (url) => before.links[url]?.consecutive_failures === PERSISTENT_NO_RESPONSE_RUNS - 1,
    );
    if (!becamePersistent) continue;
    rows.push(
      `来源整体故障：${outage.host} ${outage.count} 个入口持续无响应，影响 ${outage.resources.length} 条资料`,
    );
  }
  for (const event of queues.recovered) {
    const label = event.previous_category
      ? `，${CATEGORY_LABELS[event.previous_category] ?? event.previous_category}`
      : '';
    rows.push(`恢复响应：${event.url}（此前连续 ${event.consecutive_failures} 次${label}）`);
  }
  if (rows.length === 0) return null;

  // 评论里不应因资料标题或地址里的 @ 触发提及。超出上限时整行省略并注明总数，
  // 省略的是哪几条不会丢——它们仍完整保留在历史文件与处理队列里。
  const shown = rows.slice(0, NOTICE_ROW_LIMIT);
  if (rows.length > shown.length) shown.push(`… 另有 ${rows.length - shown.length} 条见历史文件`);
  let text = shown.join('\n').replaceAll('@', '＠');
  if (text.length > maxChars) text = `${text.slice(0, maxChars - 1)}…`;
  // 标记按「变化内容 + 本轮之前的历史状态」计算：同一轮重试得到同一个标记（不会重复发），
  // 而以后再次出现的同样变化因历史已推进，会得到新的标记（不会被当成旧评论跳过）。
  const digest = createHash('sha256')
    .update(`${before.updated_at ?? 'none'}\n${JSON.stringify(before.links)}\n${text}`)
    .digest('hex')
    .slice(0, 32);
  return { marker: `<!-- ustc-source-monitor queue=${digest} -->`, text };
}

/**
 * 来源页交互：来源查找与排序、检索档案按需读取分片。
 *
 * 页面本身只内嵌来源名单与统计；检索记录正文随分片发布在 data/archive/ 下，
 * 首次展开「检索档案」时读取清单，再按课号、来源、日期、结果定位到具体分片。
 */
import { safeExternalUrl } from './search.mjs';
import {
  ARCHIVE_BASE,
  ARCHIVE_MANIFEST,
  filterEntries,
  selectShards,
  sortLogEntries,
} from './archive-shared.mjs';

const PAGE_SIZE = 50;
const COLLATOR = new Intl.Collator('zh-Hans-CN');
const FILTER_KEYS = ['code', 'source', 'date', 'outcome', 'q'];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function appendTo(parent, node) {
  if (parent.moveBefore) parent.moveBefore(node, null);
  else parent.append(node);
}

/* ------------------------------ 来源名单 ------------------------------ */

function initSourceTools() {
  const tools = document.querySelector('#source-tools');
  const query = document.querySelector('#source-query');
  const sort = document.querySelector('#source-sort');
  const count = document.querySelector('#source-count');
  if (!tools || !query || !sort || !count) return;

  const groups = [...document.querySelectorAll('[data-source-group]')];
  const total = groups.reduce(
    (sum, group) => sum + group.querySelectorAll('[data-source-item]').length,
    0,
  );
  const comparators = {
    usage: (a, b) => Number(b.dataset.usage) - Number(a.dataset.usage),
    logs: (a, b) => Number(b.dataset.logs) - Number(a.dataset.logs),
    name: (a, b) => COLLATOR.compare(a.dataset.name, b.dataset.name),
  };
  // 用户主动展开的折叠组在清空关键词后保持原状。
  const userOpen = new WeakMap();
  for (const group of groups) {
    if (group.tagName === 'DETAILS') {
      userOpen.set(group, group.open);
      group.addEventListener('toggle', () => {
        if (!query.value.trim()) userOpen.set(group, group.open);
      });
    }
  }

  let previousSort;
  const apply = () => {
    const term = query.value.trim().toLowerCase();
    const compare = comparators[sort.value] ?? comparators.usage;
    let visible = 0;
    for (const group of groups) {
      const list = group.querySelector('[data-source-list]');
      const rows = [...group.querySelectorAll('[data-source-item]')];
      if (sort.value !== previousSort)
        rows.sort(
          (a, b) =>
            compare(a, b) ||
            Number(b.dataset.usage) - Number(a.dataset.usage) ||
            COLLATOR.compare(a.dataset.name, b.dataset.name),
        );
      let matched = 0;
      for (const row of rows) {
        row.hidden =
          Boolean(term) &&
          !row.textContent.toLowerCase().includes(term) &&
          !row.querySelector('a')?.href.toLowerCase().includes(term);
        if (!row.hidden) matched += 1;
        if (sort.value !== previousSort) appendTo(list, row);
      }
      group.hidden = matched === 0;
      if (group.tagName === 'DETAILS' && term) group.open = matched > 0;
      else if (group.tagName === 'DETAILS') group.open = userOpen.get(group) ?? group.open;
      visible += matched;
    }
    previousSort = sort.value;
    count.textContent = term
      ? `匹配 ${visible} / ${total} 个来源`
      : `共 ${total} 个来源，按${sort.options[sort.selectedIndex]?.textContent ?? '引用数'}排序`;
  };

  query.addEventListener('input', apply);
  sort.addEventListener('change', apply);
  tools.hidden = false;
  apply();
}

/* ------------------------------ 检索档案 ------------------------------ */

async function fetchJson(url) {
  const response = await fetch(url, { headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`${url}（HTTP ${response.status}）`);
  return response.json();
}

function entryItem(entry, labels, sourceNames) {
  const item = el('li', 'log-entry');
  const meta = el('p', 'meta-line');
  meta.append(
    el('span', '', entry.date ?? '日期未记录'),
    el('span', '', labels.channels?.[entry.channel] ?? entry.channel ?? '渠道未记录'),
    el('span', '', labels.outcomes?.[entry.outcome] ?? entry.outcome ?? '结果未记录'),
  );
  const url = safeExternalUrl(entry.url);
  if (url) {
    const link = el('a', '', entry.url);
    link.href = url;
    link.rel = 'noopener noreferrer nofollow';
    meta.append(link);
  }
  item.append(meta);

  const lines = [];
  if (entry.query) lines.push(`查询：${entry.query}`);
  if (entry.checked_scope) lines.push(`检查范围：${entry.checked_scope}`);
  if (entry.notes) lines.push(`说明：${entry.notes}`);
  if (entry.source_ids?.length > 0) {
    lines.push(`来源：${entry.source_ids.map((id) => sourceNames[id] ?? id).join('、')}`);
  }
  if (entry.course_codes?.length > 0) lines.push(`课程代码：${entry.course_codes.join('、')}`);
  if (lines.length > 0) {
    const list = el('ul');
    for (const text of lines) list.append(el('li', '', text));
    item.append(list);
  }
  return item;
}

function initArchive() {
  const details = document.querySelector('#archive');
  const form = document.querySelector('#archive-form');
  const status = document.querySelector('#archive-status');
  const results = document.querySelector('#archive-results');
  const more = document.querySelector('#archive-more');
  if (!details || !form || !status || !results || !more) return;

  const fields = Object.fromEntries(FILTER_KEYS.map((key) => [key, form.elements.namedItem(key)]));
  const shardCache = new Map();
  let manifest = null;
  let manifestRequest = null;
  let matches = [];
  let shown = PAGE_SIZE;
  let token = 0;

  const fail = (error) => {
    status.textContent = `未能读取归档数据：${error.message}。完整记录见仓库文档 docs/sources-and-search.md。`;
  };

  const loadManifest = () => {
    manifestRequest ??= fetchJson(ARCHIVE_MANIFEST)
      .then((data) => {
        manifest = data;
        const sources = Array.isArray(data.sources) ? data.sources : [];
        const withLogs = new Set(sources.map((source) => source.id));
        for (const option of sources) {
          const node = el('option', '', `${option.name}（${option.count} 条）`);
          node.value = option.id;
          fields.source.append(node);
        }
        for (const date of data.dates ?? []) {
          const node = el('option', '', date);
          node.value = date;
          fields.date.append(node);
        }
        // 只有确实出现在检索记录里的来源才提供「查看检索记录」入口。
        for (const button of document.querySelectorAll('[data-archive-source]')) {
          button.hidden = !withLogs.has(button.dataset.archiveSource);
        }
        return data;
      })
      .catch((error) => {
        manifestRequest = null;
        throw error;
      });
    return manifestRequest;
  };

  const loadShard = async (file) => {
    if (!shardCache.has(file))
      shardCache.set(
        file,
        fetchJson(ARCHIVE_BASE + file).catch((error) => {
          shardCache.delete(file);
          throw error;
        }),
      );
    const data = await shardCache.get(file);
    return Array.isArray(data.entries) ? data.entries : [];
  };

  const readFilters = () => {
    const filters = {};
    for (const key of FILTER_KEYS) filters[key] = fields[key].value.trim();
    filters.terms = filters.q.split(/\s+/).filter(Boolean);
    return filters;
  };

  const syncUrl = (filters) => {
    const params = new URLSearchParams();
    for (const key of FILTER_KEYS) if (filters[key]) params.set(key, filters[key]);
    const url = new URL(window.location.href);
    url.search = params.toString();
    url.hash = 'archive';
    window.history.replaceState(null, '', url);
  };

  const render = () => {
    const slice = matches.slice(0, shown);
    results.replaceChildren(
      ...slice.map((entry) => entryItem(entry, manifest.labels ?? {}, sourceNames)),
    );
    more.hidden = matches.length <= shown;
    more.textContent = `显示更多（剩余 ${matches.length - shown} 条）`;
    status.textContent =
      matches.length > 0
        ? `共 ${matches.length} 条记录，显示前 ${slice.length} 条。`
        : '没有符合条件的记录。';
  };

  const sourceNames = {};

  const run = async () => {
    const current = ++token;
    const filters = readFilters();
    matches = [];
    results.replaceChildren();
    more.hidden = true;
    syncUrl(filters);
    // 没有任何定位条件时不分片全读，提示先选条件。
    if (!filters.code && !filters.source && !filters.date && !filters.outcome) {
      status.textContent = '请先填写课号，或选择来源、日期、结果。';
      return;
    }
    status.textContent = '正在读取归档…';
    try {
      const data = await loadManifest();
      const shards = selectShards(data, filters);
      const entries = [];
      for (const [index, shard] of shards.entries()) {
        status.textContent = `正在读取分片 ${index + 1} / ${shards.length}…`;
        entries.push(...(await loadShard(shard.file)));
        if (current !== token) return;
      }
      for (const source of data.sources ?? []) sourceNames[source.id] = source.name;
      matches = sortLogEntries(filterEntries(entries, filters, sourceNames));
      shown = PAGE_SIZE;
      render();
    } catch (error) {
      if (current === token) fail(error);
    }
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    run();
  });
  form.addEventListener('reset', (event) => {
    event.preventDefault();
    token += 1;
    for (const key of FILTER_KEYS) fields[key].value = '';
    matches = [];
    results.replaceChildren();
    more.hidden = true;
    syncUrl({});
    status.textContent = '已清空检索条件。';
  });
  more.addEventListener('click', () => {
    shown += PAGE_SIZE;
    render();
  });
  details.addEventListener('toggle', () => {
    if (details.open) loadManifest().catch(fail);
  });
  for (const button of document.querySelectorAll('[data-archive-source]')) {
    button.hidden = false;
    button.addEventListener('click', () => {
      details.open = true;
      loadManifest()
        .then(() => {
          for (const field of Object.values(fields)) field.value = '';
          fields.source.value = button.dataset.archiveSource;
          status.focus();
          if (!fields.source.value) {
            status.textContent = '这个来源暂无单独的检索记录。';
            return;
          }
          return run();
        })
        .catch(fail);
    });
  }

  // 深链接：?code=…&source=…&date=…&outcome=…&q=… 直接展开并检索。
  const params = new URLSearchParams(window.location.search);
  const initial = Object.fromEntries(
    FILTER_KEYS.map((key) => [key, (params.get(key) ?? '').trim()]),
  );
  if (FILTER_KEYS.some((key) => initial[key])) {
    details.open = true;
    form.hidden = false;
    loadManifest()
      .then((data) => {
        const known = new Set((data.sources ?? []).map((source) => source.id));
        if (initial.source && !known.has(initial.source)) {
          throw new Error(`未找到来源 ${initial.source}`);
        }
        for (const key of FILTER_KEYS) if (initial[key]) fields[key].value = initial[key];
        return run();
      })
      .catch(fail);
    return;
  }
  form.hidden = false;
}

if (typeof document !== 'undefined') {
  initSourceTools();
  initArchive();
}

/**
 * 复习清单的纯函数：筛选项、按年份 / 访问要求 / 进度筛选，以及 Markdown 导出文本。
 * 不访问 DOM 与存储；书架页与 Node 测试共用。
 */

export const ACCESS_FALLBACK = Object.freeze({
  public: '公开',
  login: '需登录',
  campus: '校园网',
  paid: '付费',
  unknown: '待确认',
});
export const ACCESS_ORDER = Object.freeze(['public', 'login', 'campus', 'paid', 'unknown']);
export const TYPE_FALLBACK = Object.freeze({
  exams: '试题与解析',
  homework: '作业、习题与小测',
  study: '学习资料',
  books: '教材与参考书',
  projects: '大作业与考核作品',
});
export const EXAM_KIND_FALLBACK = Object.freeze({
  midterm: '期中',
  final: '期末',
  quiz: '小测',
  mixed: '期中期末混合',
  unknown: '卷别待确认',
});
export const YEAR_UNKNOWN = 'unknown';
export const PROGRESS_ORDER = Object.freeze(['todo', 'done', 'corrected', 'redo']);
export const PROGRESS_TEXT = Object.freeze({
  todo: '未做',
  done: '已做',
  corrected: '已订正',
  redo: '需要重做',
});

/** 年份筛选项：[{ value, label, count }]，公历年从新到旧，学年随后，最后是年份待确认。 */
export function yearOptions(items) {
  const counts = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const keys =
      Array.isArray(item.yearKeys) && item.yearKeys.length ? item.yearKeys : [YEAR_UNKNOWN];
    for (const key of new Set(keys)) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const isCalendarYear = (key) => /^\d{4}$/u.test(key);
  const years = [...counts.keys()]
    .filter((key) => key !== YEAR_UNKNOWN)
    .sort((a, b) => Number(isCalendarYear(b)) - Number(isCalendarYear(a)) || b.localeCompare(a));
  const options = years.map((value) => ({
    value,
    label: /^\d{4}$/u.test(value) ? `${value} 年` : value.replace('-', '—') + ' 学年',
    count: counts.get(value),
  }));
  if (counts.has(YEAR_UNKNOWN)) {
    options.push({ value: YEAR_UNKNOWN, label: '年份待确认', count: counts.get(YEAR_UNKNOWN) });
  }
  return options;
}

/** 访问要求筛选项：只列出清单里实际出现的访问要求，顺序固定；labels 为访问要求 id → 名称。 */
export function accessOptions(items, labels = ACCESS_FALLBACK) {
  const counts = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const key = ACCESS_ORDER.includes(item.access) ? item.access : 'unknown';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return ACCESS_ORDER.filter((key) => counts.has(key)).map((value) => ({
    value,
    label: labels[value] ?? ACCESS_FALLBACK[value],
    count: counts.get(value),
  }));
}

/** 进度筛选项：固定四项，count 由清单统计。 */
export function progressOptions(items) {
  const counts = new Map(PROGRESS_ORDER.map((value) => [value, 0]));
  for (const item of Array.isArray(items) ? items : []) {
    const key = PROGRESS_ORDER.includes(item.progress) ? item.progress : 'todo';
    counts.set(key, counts.get(key) + 1);
  }
  return PROGRESS_ORDER.map((value) => ({
    value,
    label: PROGRESS_TEXT[value],
    count: counts.get(value),
  }));
}

/**
 * 按年份、访问要求、进度筛选；空串表示不限。年份为 unknown 时只保留没有年份的条目。
 */
export function filterReviewItems(items, { year = '', access = '', progress = '' } = {}) {
  return (Array.isArray(items) ? items : []).filter((item) => {
    if (year) {
      const keys = Array.isArray(item.yearKeys) ? item.yearKeys : [];
      if (year === YEAR_UNKNOWN ? keys.length > 0 : !keys.includes(year)) return false;
    }
    if (access && (ACCESS_ORDER.includes(item.access) ? item.access : 'unknown') !== access)
      return false;
    if (
      progress &&
      (PROGRESS_ORDER.includes(item.progress) ? item.progress : 'todo') !== progress
    ) {
      return false;
    }
    return true;
  });
}

/** 已完成（已做或已订正）的条数。 */
export function doneCount(items) {
  return (Array.isArray(items) ? items : []).filter(
    (item) => item.progress === 'done' || item.progress === 'corrected',
  ).length;
}

function escapeText(value) {
  return String(value ?? '')
    .replace(/[\\[\]]/gu, '\\$&')
    .replace(/\s*\n\s*/gu, ' ');
}

/**
 * 复习清单的 Markdown：按课程分组，勾选框反映进度（已做、已订正为已勾选）。
 * base 给出时链接写成绝对地址；notes 为 true 时附带个人笔记。
 */
export function reviewMarkdown(items, { date = '', filters = [], base = '', notes = true } = {}) {
  const list = Array.isArray(items) ? items : [];
  const lines = ['# 复习清单 · 也西书架', ''];
  if (date) lines.push(`- 导出日期：${date}`);
  if (Array.isArray(filters) && filters.length) lines.push(`- 筛选：${filters.join(' · ')}`);
  lines.push(`- 共 ${list.length} 条，已完成 ${doneCount(list)} 条`, '');

  const groups = new Map();
  for (const item of list) {
    const key = item.course ?? '';
    if (!groups.has(key))
      groups.set(key, {
        name: [item.course, item.courseName].filter(Boolean).join(' '),
        items: [],
      });
    groups.get(key).items.push(item);
  }
  for (const group of groups.values()) {
    lines.push(`## ${group.name || '未归属课程'}`, '');
    for (const item of group.items) {
      const checked = item.progress === 'done' || item.progress === 'corrected' ? 'x' : ' ';
      const parts = [item.yearsLabel, ...(Array.isArray(item.meta) ? item.meta : [])].filter(
        Boolean,
      );
      if (item.progress === 'redo') parts.push(PROGRESS_TEXT.redo);
      if (item.gone) parts.push('已不在收录中');
      const title = escapeText(item.title || '未命名资料');
      const href = item.href ? (base ? absolute(item.href, base) : item.href) : '';
      const label = href ? `[${title}](<${href}>)` : title;
      lines.push(
        `- [${checked}] ${label}${parts.length ? ` — ${parts.map(escapeText).join(' · ')}` : ''}`,
      );
      if (notes && item.note) lines.push(`  - 笔记：${escapeText(item.note)}`);
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd() + '\n';
}

function absolute(href, base) {
  try {
    return new URL(href, base).href;
  } catch {
    return href;
  }
}

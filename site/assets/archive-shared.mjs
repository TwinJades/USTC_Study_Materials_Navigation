/**
 * 来源页「检索档案」的口径函数：课号分组、分片选择、条目筛选与排序。
 *
 * 构建脚本（scripts/lib/archive-pages.mjs）与页面脚本（archive.mjs）共用本模块，
 * 保证「分片怎么切」与「页面怎么找」是同一套规则；纯函数无 DOM 依赖，Node 测试可直接导入。
 */

/** 按需数据目录与清单，相对站点根目录（页面用相对路径，兼容子路径部署）。 */
export const ARCHIVE_BASE = 'data/archive/';
export const ARCHIVE_MANIFEST = `${ARCHIVE_BASE}manifest.json`;

/** 没有可归属课号的记录（通用检索、课号未登记）统一归入通用分片。 */
export const GENERAL_GROUP = 'general';

/**
 * 课号分组：字母前缀原样大写，纯数字课号取前三位，其余归入 other。
 * 结果只含 [A-Z0-9]，可直接用作文件名与 URL 片段。
 */
export function codeGroup(code) {
  const value = String(code ?? '').trim();
  const letters = /^[A-Za-z]+/.exec(value);
  if (letters) return letters[0].toUpperCase();
  const digits = /^\d{3}/.exec(value);
  return digits ? digits[0] : 'other';
}

/** 课号比较统一忽略大小写与首尾空白；课号本身保留原样。 */
export function normalizeCode(code) {
  return String(code ?? '')
    .trim()
    .toUpperCase();
}

/** 检索记录排序：日期倒序，同日按 ID 升序（与构建报告一致）。 */
export function sortLogEntries(entries) {
  return [...(Array.isArray(entries) ? entries : [])].sort(
    (a, b) =>
      String(b?.date ?? '').localeCompare(String(a?.date ?? '')) ||
      String(a?.id ?? '').localeCompare(String(b?.id ?? '')),
  );
}

/**
 * 按筛选条件选出需要读取的分片：课号、来源、日期、结果同时给出时取交集。
 * 关键词不参与选片，由 filterEntries 在已读分片内匹配。
 */
export function selectShards(manifest, filters = {}) {
  const shards = Array.isArray(manifest?.shards) ? manifest.shards : [];
  const code = normalizeCode(filters.code);
  return shards.filter((shard) => {
    if (code && shard.group !== codeGroup(code) && !(shard.other_codes ?? []).includes(code)) {
      return false;
    }
    if (filters.source && !(shard.sources?.[filters.source] > 0)) return false;
    if (filters.date && !(shard.dates?.[filters.date] > 0)) return false;
    if (filters.outcome && !(shard.outcomes?.[filters.outcome] > 0)) return false;
    return true;
  });
}

/** 关键词匹配范围：查询词、地址、检查范围、说明、课号与来源名称。 */
function entryHaystack(entry, sourceNames) {
  const sources = (entry.source_ids ?? []).map((id) => sourceNames?.[id] ?? id);
  return [
    entry.id,
    entry.query,
    entry.url,
    entry.checked_scope,
    entry.notes,
    ...(entry.course_codes ?? []),
    ...sources,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

/**
 * 在已读分片内按条件筛选条目。filters.terms 为已拆分的关键词数组，全部命中才保留。
 */
export function filterEntries(entries, filters = {}, sourceNames = {}) {
  const code = normalizeCode(filters.code);
  const terms = (filters.terms ?? []).map((term) => String(term).toLowerCase());
  return (Array.isArray(entries) ? entries : []).filter((entry) => {
    if (code && !(entry.course_codes ?? []).some((value) => normalizeCode(value) === code)) {
      return false;
    }
    if (filters.source && !(entry.source_ids ?? []).includes(filters.source)) return false;
    if (filters.date && entry.date !== filters.date) return false;
    if (filters.outcome && entry.outcome !== filters.outcome) return false;
    if (
      terms.length > 0 &&
      !terms.every((term) => entryHaystack(entry, sourceNames).includes(term))
    ) {
      return false;
    }
    return true;
  });
}

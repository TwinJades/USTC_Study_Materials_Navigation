/**
 * 收录看板的数据约定：构建脚本（scripts/lib/insights.mjs）与页面（assets/insights.mjs）共用。
 *
 * 看板数据用「字段顺序 + 数组行」压缩体积，这里是列名、位标记与核验状态顺序的唯一来源；
 * 两边都只通过 encodeRow / decodeTable 读写，列顺序调整后不会各自错位。
 */
export const INSIGHTS_SCHEMA_VERSION = 1;

/** 课程行：research 为 [已查看, 待核验, 访问受限, 无相关结果, 其他, GitHub, 评课社区, 公开网页]。 */
export const COURSE_FIELDS = Object.freeze(['code', 'name', 'kind', 'tags', 'research']);
/** 资料行：codes 为课程下标，sources 为来源下标，urls 为外链下标，date 为核验日期下标（-1 表示未记录）。 */
export const RESOURCE_FIELDS = Object.freeze([
  'id',
  'title',
  'type',
  'date',
  'codes',
  'sources',
  'urls',
  'flags',
  'access',
  'years',
]);
/** 来源行：url 为来源主页的外链下标（-1 表示未登记主页）。 */
export const SOURCE_FIELDS = Object.freeze(['id', 'name', 'kind', 'maintainer', 'url', 'host']);
/** 需关注的外链明细：只包含未归入「已响应」的链接。 */
export const URL_FIELDS = Object.freeze([
  'id',
  'url',
  'evidence',
  'http_status',
  'reason',
  'checked_at',
]);

/** 资料行的位标记（占用第 0–9 位）。 */
export const FLAGS = Object.freeze({
  SOLUTION_YES: 1,
  SOLUTION_NO: 2,
  EXAM_KIND_UNKNOWN: 4,
  EXAM_FORM_UNKNOWN: 8,
  UNDATED: 16,
  DIRECT_FILE: 32,
  FINGERPRINT: 64,
  SHARED: 512,
});

export function encodeRow(fields, record) {
  return fields.map((field) => record[field]);
}

export function decodeRow(fields, row) {
  return Object.fromEntries(fields.map((field, index) => [field, row[index]]));
}

export function decodeTable(fields, table) {
  return Array.isArray(table) ? table.map((row) => decodeRow(fields, row)) : [];
}

export function hasFlag(flags, flag) {
  return (flags & flag) === flag;
}

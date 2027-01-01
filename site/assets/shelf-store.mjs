/**
 * 个人书架的本地记录层：课程与资料收藏、固定、排序、学期分组、笔记、复习进度、
 * 搜索历史与访问历史的纯函数和数据读写。浏览器页面与 Node 测试共用。
 *
 * 约定：
 * - 所有数据只写入当前浏览器的 localStorage，键名见 KEYS；同步到 ./api/shelf 由别的模块负责。
 * - 课号保留目录里的原样大小写（001670f），比较时统一大写；课号是课程的唯一标识。
 * - 资源 id 全站唯一，进度与收藏按资源 id 记录；收藏时记下从哪门课收藏的，用于在书架里定位。
 * - 本模块不访问 DOM、不发网络请求、不在 import 时读写存储。
 */

/** 本模块写入的存储键。 */
export const KEYS = Object.freeze({
  /** 课程书架：{ courses: { [课号]: { code, pinned, group, added } }, order: [课号], groups: [分组名] }。 */
  courses: 'ustc-course-nav.shelf.courses',
  /** 资料收藏：{ [资源 id]: { course, added } }。 */
  resources: 'ustc-course-nav.shelf.resources',
  /** 复习进度：{ [资源 id]: { status, updated } }；未做不记录。 */
  progress: 'ustc-course-nav.shelf.progress',
  /** 课程笔记：{ [课号]: { text, updated } }。 */
  notes: 'ustc-course-nav.shelf.notes',
  /** 最近搜索词（最新在前）。 */
  searches: 'ustc-course-nav.shelf.searches',
  /** 课程访问次数：{ [课号]: 次数 }。与 app.mjs 的课程访问计数共用同一个键，这里只在隐私页读取和清空。 */
  visits: 'ustc-course-nav.course.visits',
  /** 设置：{ history: boolean }。 */
  settings: 'ustc-course-nav.shelf.settings',
  /** 已读快照：{ [资源 id]: { title, type, year, solutions, access } }，用于和当前索引比较是否更新。 */
  seen: 'ustc-course-nav.shelf.seen',
  /** 课程资料基线：{ [课号]: [资源 id…] }，记录某门课上次的资料清单，用于提醒新增资料。 */
  courseSeen: 'ustc-course-nav.shelf.courseSeen',
});

export const SHELF_VERSION = 1;
export const STORAGE_PREFIX = 'ustc-course-nav.shelf.';

export const PROGRESS_IDS = Object.freeze(['todo', 'done', 'corrected', 'redo']);
export const PROGRESS_LABELS = Object.freeze({
  todo: '未做',
  done: '已做',
  corrected: '已订正',
  redo: '需要重做',
});
export const DEFAULT_GROUP = '未分组';
export const MAX_GROUPS = 12;
export const MAX_GROUP_LENGTH = 24;
export const MAX_NOTE_LENGTH = 2000;
export const MAX_SEARCHES = 10;
export const MAX_SEARCH_LENGTH = 60;
export const MAX_TEXT_LENGTH = 120;
export const MAX_IMPORT_LINES = 500;
/** 每门课在基线里最多记下的资料数，防止异常数据把存储撑满。 */
export const MAX_COURSE_SEEN = 5000;

/** 课号：大写或小写字母、数字与结尾的加号，至少含一位数字。 */
const CODE_PATTERN = /^(?=[0-9A-Za-z+]*\d)[0-9A-Za-z][0-9A-Za-z+]{2,15}$/u;
const RESOURCE_ID_PATTERN = /^[\w.+-]{1,120}$/u;

/* ------------------------------ 基础工具 ------------------------------ */

/** 整理课号：NFKC、去空白、校验形态；保留原样大小写，非法输入返回空串。 */
export function normalizeCode(value) {
  if (typeof value !== 'string') return '';
  const code = value.normalize('NFKC').trim().replace(/\s+/gu, '');
  return CODE_PATTERN.test(code) ? code : '';
}

/** 课号的比较键（大写）。 */
export function codeKey(value) {
  return normalizeCode(value).toUpperCase();
}

export function normalizeResourceId(value) {
  if (typeof value !== 'string') return '';
  const id = value.normalize('NFKC').trim();
  return RESOURCE_ID_PATTERN.test(id) ? id : '';
}

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n?/gu, '\n')
    .replace(/[\t\f\v]/gu, ' ')
    .trim()
    .slice(0, max);
}

export function normalizeNote(value) {
  return cleanText(value, MAX_NOTE_LENGTH);
}

export function normalizeQuery(value) {
  return cleanText(value, MAX_SEARCH_LENGTH).replace(/\s+/gu, ' ');
}

function normalizeGroupName(value) {
  return cleanText(value, MAX_GROUP_LENGTH).replace(/\s+/gu, ' ');
}

export function normalizeProgress(value) {
  return PROGRESS_IDS.includes(value) ? value : 'todo';
}

export function nowIso(now = Date.now()) {
  const time = now instanceof Date ? now.getTime() : Number(now);
  return Number.isFinite(time) ? new Date(time).toISOString() : new Date().toISOString();
}

function validIso(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 访问要求的已知取值，按从宽松到严格排列。 */
const ACCESS_ORDER = Object.freeze(['public', 'login', 'campus', 'paid']);
/**
 * 原来确实打不开的访问要求：只有快照里记着这些时，现在变成 public 才算新增免登录入口。
 * 快照里没记过（空串）或当时就没入口（unknown）时不报，避免把信息不全误报成更新。
 */
const RESTRICTED_ACCESS = Object.freeze(['login', 'campus', 'paid']);

/**
 * 资料的访问要求：只看资料本身的入口（不含解答），有任一公开入口即为 public，
 * 否则取要求最宽松的一个已知取值；没有可用入口时为 unknown。
 */
export function resourceAccess(resource) {
  const locations = (Array.isArray(resource?.locations) ? resource.locations : []).filter(
    (location) => isPlainObject(location) && location.role !== 'solution',
  );
  if (locations.some((location) => location.access === 'public')) return 'public';
  const first = locations.find((location) => ACCESS_ORDER.includes(location.access));
  return first ? first.access : 'unknown';
}

/** 资料是否带解答：true / false / null（目录里未确认）。 */
function solutionsOf(resource) {
  const value = isPlainObject(resource) ? resource.coverage?.has_solutions : null;
  return typeof value === 'boolean' ? value : null;
}

function normalizeNameKey(value) {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s()（）[\]【】·・\-—_]/gu, '');
}

/* ------------------------------ 存储读写 ------------------------------ */

function createMemoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => void data.set(key, String(value)),
    removeItem: (key) => void data.delete(key),
    key: (index) => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    },
  };
}

let memoryStorage = null;

/** 测试可注入内存存储；默认使用 globalThis.localStorage，不可用时退化为本次会话内的内存存储。 */
export function useStorage(storage) {
  memoryStorage = storage ?? null;
  parsed.clear();
}

function storage() {
  try {
    const available = memoryStorage ?? globalThis.localStorage;
    if (available) return available;
  } catch {
    // 隐私模式等情况下访问 localStorage 抛错。
  }
  memoryStorage ??= createMemoryStorage();
  return memoryStorage;
}

/** 解析结果按原始字符串缓存：同一份 JSON 只解析一次，存储变化后自动失效。 */
const parsed = new Map();

function readJson(key, fallback) {
  let raw;
  try {
    raw = storage().getItem(key);
  } catch {
    return fallback;
  }
  const cached = parsed.get(key);
  if (cached && cached.raw === raw) return cached.value;
  let value = fallback;
  if (raw !== null) {
    try {
      const decoded = JSON.parse(raw);
      if (decoded !== null && typeof decoded === 'object') value = decoded;
    } catch {
      // 损坏的片段按空值处理，由调用方的规范化补齐。
    }
  }
  parsed.set(key, { raw, value });
  return value;
}

const listeners = new Set();

/** 订阅本模块的写入（收藏、进度、导入、清空等）；返回取消订阅函数。 */
export function subscribe(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit(reason, key = null) {
  for (const listener of [...listeners]) {
    try {
      listener({ reason, key });
    } catch {
      // 订阅者出错不影响数据写入。
    }
  }
}

function writeState(key, value, reason = 'write') {
  let ok = false;
  try {
    storage().setItem(key, JSON.stringify(value));
    ok = true;
  } catch {
    // 配额已满或存储不可用：本次修改不落盘，调用方不因此中断。
  }
  parsed.delete(key);
  if (ok) emit(reason, key);
  return ok;
}

function removeState(key) {
  try {
    storage().removeItem(key);
  } catch {
    // 同上。
  }
  parsed.delete(key);
  emit('clear', key);
}

/* ------------------------------ 规范化 ------------------------------ */

function sanitizeGroups(value, courses) {
  const groups = [];
  const seen = new Set();
  for (const raw of Array.isArray(value) ? value : []) {
    const name = normalizeGroupName(isPlainObject(raw) ? raw.name : raw);
    if (!name || name === DEFAULT_GROUP || seen.has(name) || groups.length >= MAX_GROUPS) continue;
    seen.add(name);
    groups.push(name);
  }
  for (const entry of Object.values(courses)) {
    const name = entry.group;
    if (name === DEFAULT_GROUP || seen.has(name)) continue;
    if (groups.length >= MAX_GROUPS) {
      entry.group = DEFAULT_GROUP;
      continue;
    }
    seen.add(name);
    groups.push(name);
  }
  return groups;
}

/**
 * 把任意来源的课程表整理成合法状态：{ courses: { [比较键]: { code, pinned, group, added } }, order: [比较键], groups }。
 * 非法课号、重复课号被丢弃；课程引用了分组列表之外的分组时补进分组列表。
 */
export function normalizeCourses(value) {
  const rawCourses = isPlainObject(value?.courses) ? value.courses : {};
  const courses = {};
  for (const [rawCode, raw] of Object.entries(rawCourses)) {
    const code = normalizeCode(isPlainObject(raw) && raw.code ? raw.code : rawCode);
    const key = code.toUpperCase();
    if (!code || courses[key] || !isPlainObject(raw)) continue;
    courses[key] = {
      code,
      pinned: raw.pinned === true,
      group: normalizeGroupName(raw.group) || DEFAULT_GROUP,
      added: validIso(raw.added) ?? nowIso(),
    };
  }
  const order = [];
  const placed = new Set();
  for (const rawCode of Array.isArray(value?.order) ? value.order : []) {
    const key = codeKey(rawCode);
    if (!key || placed.has(key) || !courses[key]) continue;
    placed.add(key);
    order.push(key);
  }
  const rest = Object.keys(courses)
    .filter((key) => !placed.has(key))
    .sort((a, b) => a.localeCompare(b));
  return { courses, order: [...order, ...rest], groups: sanitizeGroups(value?.groups, courses) };
}

export function normalizeResources(value) {
  const resources = {};
  for (const [rawId, raw] of Object.entries(isPlainObject(value) ? value : {})) {
    const id = normalizeResourceId(rawId);
    const course = normalizeCode(isPlainObject(raw) ? raw.course : '');
    if (!id || !course || resources[id]) continue;
    resources[id] = { course, added: validIso(raw.added) ?? nowIso() };
  }
  return resources;
}

export function normalizeProgressMap(value) {
  const progress = {};
  for (const [rawId, raw] of Object.entries(isPlainObject(value) ? value : {})) {
    const id = normalizeResourceId(rawId);
    const status = isPlainObject(raw) ? raw.status : raw;
    if (!id || progress[id] || !PROGRESS_IDS.includes(status) || status === 'todo') continue;
    progress[id] = {
      status,
      updated: validIso(isPlainObject(raw) ? raw.updated : null) ?? nowIso(),
    };
  }
  return progress;
}

export function normalizeNotes(value) {
  const notes = {};
  for (const [rawCode, raw] of Object.entries(isPlainObject(value) ? value : {})) {
    const key = codeKey(rawCode);
    const text = normalizeNote(isPlainObject(raw) ? raw.text : raw);
    if (!key || notes[key] || !text) continue;
    notes[key] = { text, updated: validIso(isPlainObject(raw) ? raw.updated : null) ?? nowIso() };
  }
  return notes;
}

export function normalizeSearches(value) {
  const searches = [];
  for (const raw of Array.isArray(value) ? value : []) {
    const query = normalizeQuery(raw);
    if (!query || searches.includes(query)) continue;
    searches.push(query);
    if (searches.length >= MAX_SEARCHES) break;
  }
  return searches;
}

export function normalizeVisits(value) {
  const visits = {};
  for (const [rawCode, raw] of Object.entries(isPlainObject(value) ? value : {})) {
    const key = codeKey(rawCode);
    const count = isPlainObject(raw) ? raw.count : raw;
    if (!key || visits[key] || !Number.isSafeInteger(count) || count <= 0) continue;
    visits[key] = count;
  }
  return visits;
}

export function normalizeSettings(value) {
  return { history: isPlainObject(value) ? value.history !== false : true };
}

export function normalizeSeen(value) {
  const seen = {};
  for (const [rawId, raw] of Object.entries(isPlainObject(value) ? value : {})) {
    const id = normalizeResourceId(rawId);
    if (!id || seen[id] || !isPlainObject(raw)) continue;
    seen[id] = {
      title: cleanText(raw.title, MAX_TEXT_LENGTH),
      type: cleanText(raw.type, 24),
      year: Number.isInteger(raw.year) ? raw.year : null,
      // 旧快照没有这两项：null / 空串表示「当时没记」，比较时不据此报更新。
      solutions: typeof raw.solutions === 'boolean' ? raw.solutions : null,
      access: cleanText(raw.access, 24),
    };
  }
  return seen;
}

function normalizeIdList(value) {
  const ids = [];
  const unique = new Set();
  for (const raw of Array.isArray(value) ? value : []) {
    const id = normalizeResourceId(raw);
    if (!id || unique.has(id)) continue;
    unique.add(id);
    ids.push(id);
    if (ids.length >= MAX_COURSE_SEEN) break;
  }
  return ids;
}

export function normalizeCourseSeen(value) {
  const known = {};
  for (const [rawCode, raw] of Object.entries(isPlainObject(value) ? value : {})) {
    const key = codeKey(rawCode);
    if (!key || known[key]) continue;
    known[key] = normalizeIdList(raw);
  }
  return known;
}

/** 读取全部记录；任何损坏的片段都退化为空值，不影响其余记录。 */
export function readState() {
  return {
    courses: normalizeCourses(readJson(KEYS.courses, null)),
    resources: normalizeResources(readJson(KEYS.resources, null)),
    progress: normalizeProgressMap(readJson(KEYS.progress, null)),
    notes: normalizeNotes(readJson(KEYS.notes, null)),
    searches: normalizeSearches(readJson(KEYS.searches, null)),
    visits: normalizeVisits(readJson(KEYS.visits, null)),
    settings: normalizeSettings(readJson(KEYS.settings, null)),
    seen: normalizeSeen(readJson(KEYS.seen, null)),
    courseSeen: normalizeCourseSeen(readJson(KEYS.courseSeen, null)),
  };
}

/* ------------------------------ 课程书架 ------------------------------ */

/** 课程是否在书架中。 */
export function isCourseSaved(code) {
  const key = codeKey(code);
  return Boolean(key && normalizeCourses(readJson(KEYS.courses, null)).courses[key]);
}

/** 书架里的课程，按书架顺序；每项 { code, pinned, group, added }。 */
export function courseList() {
  const { courses, order } = normalizeCourses(readJson(KEYS.courses, null));
  return order.map((key) => ({ ...courses[key] }));
}

/** 书架里的全部课号，固定课程在前，其余按书架顺序。首页「课程直达」优先展示这些课程。 */
export function pinnedCodes() {
  const list = courseList();
  return [...list.filter((entry) => entry.pinned), ...list.filter((entry) => !entry.pinned)].map(
    (entry) => entry.code,
  );
}

/** 收藏课程；已收藏时只按传入的字段更新（pinned 只能由 false 变 true）。返回是否发生变化。 */
export function addCourse(code, { pinned = false, group, now } = {}) {
  const display = normalizeCode(code);
  if (!display) return false;
  const key = display.toUpperCase();
  const state = normalizeCourses(readJson(KEYS.courses, null));
  const existing = state.courses[key];
  const name = group === undefined ? null : normalizeGroupName(group) || DEFAULT_GROUP;
  const next = {
    code: existing?.code ?? display,
    pinned: existing ? existing.pinned || pinned === true : pinned === true,
    group: name ?? existing?.group ?? DEFAULT_GROUP,
    added: existing?.added ?? nowIso(now),
  };
  if (existing && existing.pinned === next.pinned && existing.group === next.group) return false;
  state.courses[key] = next;
  if (!existing) state.order.push(key);
  if (next.group !== DEFAULT_GROUP && !state.groups.includes(next.group)) {
    if (state.groups.length < MAX_GROUPS) state.groups.push(next.group);
    else state.courses[key].group = DEFAULT_GROUP;
  }
  return writeState(KEYS.courses, state);
}

/** 取消收藏，同时清掉这门课的笔记；资料收藏与进度保留（资料可能属于多门课）。 */
export function removeCourse(code) {
  const key = codeKey(code);
  if (!key) return false;
  const state = normalizeCourses(readJson(KEYS.courses, null));
  if (!state.courses[key]) return false;
  delete state.courses[key];
  state.order = state.order.filter((item) => item !== key);
  const notes = normalizeNotes(readJson(KEYS.notes, null));
  if (notes[key]) {
    delete notes[key];
    writeState(KEYS.notes, notes);
  }
  return writeState(KEYS.courses, state);
}

export function setCoursePinned(code, pinned) {
  const key = codeKey(code);
  if (!key) return false;
  const state = normalizeCourses(readJson(KEYS.courses, null));
  const entry = state.courses[key];
  if (!entry) return false;
  entry.pinned = pinned === true;
  return writeState(KEYS.courses, state);
}

/** 把课程移到书架中的第 index 位（0 起，越界视为末尾）。 */
export function moveCourse(code, index) {
  const key = codeKey(code);
  if (!key) return false;
  const state = normalizeCourses(readJson(KEYS.courses, null));
  if (!state.courses[key]) return false;
  const order = state.order.filter((item) => item !== key);
  const target = Number.isInteger(index)
    ? Math.min(Math.max(index, 0), order.length)
    : order.length;
  order.splice(target, 0, key);
  state.order = order;
  return writeState(KEYS.courses, state);
}

/** 整体改写书架顺序；只接受书架中已有的课号，未提及的课号保持原有相对顺序排在后面。 */
export function reorderCourses(codes) {
  const state = normalizeCourses(readJson(KEYS.courses, null));
  const order = [];
  for (const raw of Array.isArray(codes) ? codes : []) {
    const key = codeKey(raw);
    if (key && state.courses[key] && !order.includes(key)) order.push(key);
  }
  for (const key of state.order) if (!order.includes(key)) order.push(key);
  state.order = order;
  return writeState(KEYS.courses, state);
}

/** 新建学期分组；名称为空、重复或已达上限时返回 false。 */
export function addGroup(name) {
  const group = normalizeGroupName(name);
  if (!group || group === DEFAULT_GROUP) return false;
  const state = normalizeCourses(readJson(KEYS.courses, null));
  if (state.groups.includes(group) || state.groups.length >= MAX_GROUPS) return false;
  state.groups.push(group);
  return writeState(KEYS.courses, state);
}

/** 重命名分组；原分组下的课程一并改到新分组。 */
export function renameGroup(name, nextName) {
  const from = normalizeGroupName(name);
  const to = normalizeGroupName(nextName);
  if (!from || !to || from === to) return false;
  const state = normalizeCourses(readJson(KEYS.courses, null));
  if (!state.groups.includes(from)) return false;
  if (to !== DEFAULT_GROUP && state.groups.includes(to)) return false;
  state.groups = state.groups.map((group) => (group === from ? to : group));
  for (const entry of Object.values(state.courses)) if (entry.group === from) entry.group = to;
  return writeState(KEYS.courses, state);
}

/** 删除分组；组内课程回到「未分组」，其余分组顺序保留。 */
export function removeGroup(name) {
  const group = normalizeGroupName(name);
  const state = normalizeCourses(readJson(KEYS.courses, null));
  if (!state.groups.includes(group)) return false;
  state.groups = state.groups.filter((item) => item !== group);
  for (const entry of Object.values(state.courses))
    if (entry.group === group) entry.group = DEFAULT_GROUP;
  return writeState(KEYS.courses, state);
}

/** 把分组移到第 index 位（0 起）。 */
export function moveGroup(name, index) {
  const group = normalizeGroupName(name);
  const state = normalizeCourses(readJson(KEYS.courses, null));
  if (!state.groups.includes(group)) return false;
  const groups = state.groups.filter((item) => item !== group);
  const target = Number.isInteger(index)
    ? Math.min(Math.max(index, 0), groups.length)
    : groups.length;
  groups.splice(target, 0, group);
  state.groups = groups;
  return writeState(KEYS.courses, state);
}

/** 把课程放进已有分组或「未分组」；分组不存在时新建，分组已满时返回 false。 */
export function setCourseGroup(code, group) {
  const key = codeKey(code);
  if (!key) return false;
  const state = normalizeCourses(readJson(KEYS.courses, null));
  const entry = state.courses[key];
  if (!entry) return false;
  const name = normalizeGroupName(group) || DEFAULT_GROUP;
  if (name !== DEFAULT_GROUP && !state.groups.includes(name)) {
    if (state.groups.length >= MAX_GROUPS) return false;
    state.groups.push(name);
  }
  entry.group = name;
  return writeState(KEYS.courses, state);
}

/* ------------------------------ 资料收藏与进度 ------------------------------ */

/** 收藏资料；course 是从哪门课收藏的，用于在书架里定位。已收藏时返回 false。 */
export function addResource(resourceId, course, { now } = {}) {
  const id = normalizeResourceId(resourceId);
  const code = normalizeCode(course);
  if (!id || !code) return false;
  const resources = normalizeResources(readJson(KEYS.resources, null));
  if (resources[id]) return false;
  resources[id] = { course: code, added: nowIso(now) };
  return writeState(KEYS.resources, resources);
}

export function removeResource(resourceId) {
  const id = normalizeResourceId(resourceId);
  if (!id) return false;
  const resources = normalizeResources(readJson(KEYS.resources, null));
  if (!resources[id]) return false;
  delete resources[id];
  return writeState(KEYS.resources, resources);
}

export function isResourceSaved(resourceId) {
  const id = normalizeResourceId(resourceId);
  return Boolean(id && normalizeResources(readJson(KEYS.resources, null))[id]);
}

/** 收藏的资料 id；给出 course 时只返回从该课程收藏的资料，按收藏时间从新到旧。 */
export function savedResourceIds(course) {
  const key = course === undefined ? '' : codeKey(course);
  return Object.entries(normalizeResources(readJson(KEYS.resources, null)))
    .filter(([, entry]) => !key || codeKey(entry.course) === key)
    .sort((a, b) => b[1].added.localeCompare(a[1].added) || a[0].localeCompare(b[0]))
    .map(([id]) => id);
}

/** 资料的学习进度：未做、已做、已订正、需要重做；没有记录时是未做。 */
export function progressOf(resourceId) {
  const id = normalizeResourceId(resourceId);
  if (!id) return 'todo';
  return normalizeProgressMap(readJson(KEYS.progress, null))[id]?.status ?? 'todo';
}

export function setProgress(resourceId, status, { now } = {}) {
  const id = normalizeResourceId(resourceId);
  const next = normalizeProgress(status);
  if (!id) return false;
  const progress = normalizeProgressMap(readJson(KEYS.progress, null));
  if (next === 'todo') {
    if (!progress[id]) return false;
    delete progress[id];
  } else {
    progress[id] = { status: next, updated: nowIso(now) };
  }
  return writeState(KEYS.progress, progress);
}

/** 各进度的资料数量；未做包含没有记录的 id。 */
export function progressCounts(ids) {
  const progress = normalizeProgressMap(readJson(KEYS.progress, null));
  const counts = { todo: 0, done: 0, corrected: 0, redo: 0 };
  for (const raw of Array.isArray(ids) ? ids : []) {
    const id = normalizeResourceId(raw);
    if (id) counts[progress[id]?.status ?? 'todo'] += 1;
  }
  return counts;
}

/* ------------------------------ 笔记、搜索与访问历史 ------------------------------ */

export function noteOf(code) {
  const key = codeKey(code);
  return key ? (normalizeNotes(readJson(KEYS.notes, null))[key]?.text ?? '') : '';
}

export function setNote(code, text, { now } = {}) {
  const key = codeKey(code);
  if (!key) return false;
  const notes = normalizeNotes(readJson(KEYS.notes, null));
  const value = normalizeNote(text);
  if (!value) {
    if (!notes[key]) return false;
    delete notes[key];
  } else {
    if (notes[key]?.text === value) return false;
    notes[key] = { text: value, updated: nowIso(now) };
  }
  // 笔记就地保存，reason 用 note 让页面只更新提示文字、不整页重绘。
  return writeState(KEYS.notes, notes, 'note');
}

/** 最近搜索词（最新在前）。 */
export function recentSearches() {
  return normalizeSearches(readJson(KEYS.searches, null));
}

/** 记录一次搜索；空词忽略，重复词移到最前。 */
export function rememberSearch(query) {
  const value = normalizeQuery(query);
  if (!value) return false;
  const searches = [value, ...recentSearches().filter((item) => item !== value)].slice(
    0,
    MAX_SEARCHES,
  );
  return writeState(KEYS.searches, searches);
}

/** 删除某一条搜索词；词不存在或无法识别时返回 false。 */
export function removeSearch(query) {
  const value = normalizeQuery(query);
  if (!value) return false;
  const searches = recentSearches();
  if (!searches.includes(value)) return false;
  return writeState(
    KEYS.searches,
    searches.filter((item) => item !== value),
  );
}

export function clearSearches() {
  removeState(KEYS.searches);
}

/** 是否记录搜索词与课程访问。关闭后不再记录，并清掉已有的访问记录。 */
export function historyEnabled() {
  return normalizeSettings(readJson(KEYS.settings, null)).history;
}

export function setHistoryEnabled(enabled) {
  const history = enabled === true;
  const changed = historyEnabled() !== history;
  if (!changed) return false;
  writeState(KEYS.settings, { history });
  if (!history) removeState(KEYS.visits);
  return true;
}

/** 课程访问记录 [{ code, count }]，按次数从多到少；课号是大写比较键，名称由页面按目录还原。 */
export function courseVisits() {
  return Object.entries(normalizeVisits(readJson(KEYS.visits, null)))
    .map(([code, count]) => ({ code, count }))
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
}

export function clearVisits() {
  removeState(KEYS.visits);
}

/* ------------------------------ 已读与更新比较 ------------------------------ */

/** 记下资料当前的样子（标题、分类、年份），供以后比较是否更新。 */
export function rememberSeen(resourceId, resource) {
  const id = normalizeResourceId(resourceId);
  if (!id || !isPlainObject(resource)) return false;
  const seen = normalizeSeen(readJson(KEYS.seen, null));
  const year = Array.isArray(resource.coverage?.years) ? resource.coverage.years[0] : null;
  const next = {
    title: cleanText(resource.title, MAX_TEXT_LENGTH),
    type: cleanText(resource.type, 24),
    year: Number.isInteger(year) ? year : null,
    solutions: solutionsOf(resource),
    access: resourceAccess(resource),
  };
  const current = seen[id];
  if (
    current &&
    current.title === next.title &&
    current.type === next.type &&
    current.year === next.year &&
    current.solutions === next.solutions &&
    current.access === next.access
  ) {
    return false;
  }
  seen[id] = next;
  return writeState(KEYS.seen, seen);
}

/**
 * 把已读快照和当前索引比较：已收藏的资料里，哪些标题、分类或年份变了（changed），哪些已不在索引中（gone）。
 * 索引按资源 id 给出 { title, type, coverage }；只有留有快照的收藏资料参与比较。
 * 给出 course 时只比较从该课程收藏的资料，用于课程详情还没读到的课程不误报「已不在收录中」。
 */
export function compareSeen(resourcesById, course) {
  const seen = normalizeSeen(readJson(KEYS.seen, null));
  const saved = normalizeResources(readJson(KEYS.resources, null));
  const scope = course === undefined ? null : codeKey(course);
  const changed = [];
  const gone = [];
  for (const [id, entry] of Object.entries(saved)) {
    const snapshot = seen[id];
    if (!snapshot || (scope && codeKey(entry.course) !== scope)) continue;
    const current = isPlainObject(resourcesById) ? resourcesById[id] : null;
    if (!current) {
      gone.push({ id, title: snapshot.title, course: entry.course });
      continue;
    }
    const year = Number.isInteger(current.coverage?.years?.[0]) ? current.coverage.years[0] : null;
    const title = cleanText(current.title, MAX_TEXT_LENGTH);
    const type = cleanText(current.type, 24);
    const fields = [];
    if (title !== snapshot.title) fields.push('标题');
    if (type !== snapshot.type) fields.push('分类');
    if (year !== snapshot.year) fields.push('年份');
    if (solutionsOf(current) === true && snapshot.solutions === false) fields.push('解答');
    if (resourceAccess(current) === 'public' && RESTRICTED_ACCESS.includes(snapshot.access))
      fields.push('免登录入口');
    if (fields.length) changed.push({ id, title, course: entry.course, fields });
  }
  return { changed, gone };
}

/* ------------------------------ 离线缓存名 ------------------------------ */

/**
 * 本站离线缓存的名字前缀（与 sw.js 一致）：只覆盖以本站路径为根的 Service Worker 写出的缓存。
 * pathname 须以 / 结尾，例如 '/' 或 '/bookshelf/'。
 */
export function offlineCachePrefix(pathname) {
  return typeof pathname === 'string' && pathname.startsWith('/') ? `yexi-${pathname}-` : '';
}

/** 缓存名里哪些是本站的；前缀为空（路径不可用）时一个都不算，避免误删别的应用的缓存。 */
export function ownOfflineCacheNames(names, pathname) {
  const prefix = offlineCachePrefix(pathname);
  if (!prefix) return [];
  return (Array.isArray(names) ? names : []).filter(
    (name) => typeof name === 'string' && name.startsWith(prefix),
  );
}

/* ------------------------------ 课程资料基线 ------------------------------ */

/**
 * 当前资料里不在基线中的 id；基线不是数组（这门课还没有基线）时返回空数组，不提醒。
 */
export function newResourceIds(baseline, ids) {
  if (!Array.isArray(baseline)) return [];
  const known = new Set(baseline);
  return normalizeIdList(ids).filter((id) => !known.has(id));
}

function writeCourseSeen(key, ids) {
  const known = normalizeCourseSeen(readJson(KEYS.courseSeen, null));
  const next = normalizeIdList(ids);
  const current = known[key];
  if (
    current &&
    current.length === next.length &&
    current.every((id, index) => id === next[index])
  ) {
    return false;
  }
  known[key] = next;
  return writeState(KEYS.courseSeen, known);
}

/**
 * 第一次读到某门课的详情时建立基线；已有基线时不动，返回 false。
 * 没有基线的课程不提醒新增资料，避免刚收藏就报出一堆「新增」。
 */
export function seedCourseSeen(code, ids) {
  const key = codeKey(code);
  if (!key || normalizeCourseSeen(readJson(KEYS.courseSeen, null))[key]) return false;
  return writeCourseSeen(key, ids);
}

/** 用户确认看过：把基线换成当前资料清单（新增与已下架的一并记下）。 */
export function markCourseSeen(code, ids) {
  const key = codeKey(code);
  if (!key) return false;
  return writeCourseSeen(key, ids);
}

/* ------------------------------ 批量导入与消歧 ------------------------------ */

/**
 * 解析粘贴文本里的课程：每行一个，可以是纯课号、「课号 课名」、「课名 课号」、纯课名，
 * 也可以用逗号、分号、顿号分隔多项。返回 [{ line, token, name }]：
 * token 是课号（纯课名时为空），name 是同一项里的课名文字；两者都尚未对照目录校验。
 */
export function parseImportText(text) {
  const entries = [];
  const seen = new Set();
  const isCode = (part) => CODE_PATTERN.test(part.normalize('NFKC'));
  const tokenOf = (part) => part.normalize('NFKC').toUpperCase();
  const lines = String(text ?? '').split('\n');
  for (let index = 0; index < lines.length && entries.length < MAX_IMPORT_LINES; index += 1) {
    const line = lines[index].trim();
    if (!line) continue;
    const found = [];
    const colon = /^(\S+)\s*[:：]\s*(.+)$/u.exec(line);
    if (colon && isCode(colon[1])) {
      found.push({ token: tokenOf(colon[1]), name: colon[2].trim() });
    } else {
      for (const segment of line.split(/[,，;；、]+/u)) {
        const parts = segment.trim().split(/\s+/u).filter(Boolean);
        if (parts.length === 0) continue;
        if (parts.every(isCode)) {
          for (const part of parts) found.push({ token: tokenOf(part), name: '' });
        } else if (isCode(parts[0])) {
          found.push({ token: tokenOf(parts[0]), name: parts.slice(1).join(' ') });
        } else if (parts.length > 1 && isCode(parts.at(-1))) {
          found.push({ token: tokenOf(parts.at(-1)), name: parts.slice(0, -1).join(' ') });
        } else {
          found.push({ token: '', name: parts.join(' ') });
        }
      }
    }
    for (const item of found) {
      const nameKey = normalizeNameKey(item.name);
      if (!item.token && !nameKey) continue;
      const key = item.token || `name:${nameKey}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({ line: index + 1, ...item });
      if (entries.length >= MAX_IMPORT_LINES) break;
    }
  }
  return entries;
}

/**
 * 用课程目录解析导入条目。课号精确命中、或课名唯一命中时直接通过（resolved）；
 * 同名课程多于一个、或课号与课名指向不同课程时进入 ambiguous，由用户逐条选择；
 * 目录里查不到时进入 unknown；同一门课被多项命中时只在第一次计入，其余记入 duplicates。
 */
export function resolveImports(entries, catalogCourses) {
  const courses = (Array.isArray(catalogCourses) ? catalogCourses : []).filter(
    (course) => isPlainObject(course) && normalizeCode(course.code),
  );
  const byCode = new Map(courses.map((course) => [codeKey(course.code), course]));
  const byName = new Map();
  for (const course of courses) {
    for (const name of [course.name, ...(Array.isArray(course.names) ? course.names : [])]) {
      const key = normalizeNameKey(name);
      if (!key) continue;
      const list = byName.get(key) ?? [];
      if (!list.some((item) => item.code === course.code)) list.push(course);
      byName.set(key, list);
    }
  }
  const resolved = [];
  const ambiguous = [];
  const unknown = [];
  const duplicates = [];
  const chosen = new Set();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const token = normalizeCode(entry?.token);
    const nameKey = normalizeNameKey(entry?.name);
    if (!token && !nameKey) continue;
    const codeHit = token ? (byCode.get(token.toUpperCase()) ?? null) : null;
    const nameHits = nameKey ? (byName.get(nameKey) ?? []) : [];
    let candidates = [];
    if (codeHit && nameHits.length === 0) candidates = [codeHit];
    else if (codeHit && nameHits.some((course) => course.code === codeHit.code))
      candidates = [codeHit];
    else if (codeHit) candidates = [codeHit, ...nameHits];
    else candidates = nameHits;

    if (candidates.length === 0) {
      unknown.push({ line: entry.line, token, name: entry.name ?? '' });
    } else if (candidates.length === 1) {
      const course = candidates[0];
      if (chosen.has(course.code)) {
        duplicates.push({ line: entry.line, token, code: course.code, name: course.name });
      } else {
        chosen.add(course.code);
        resolved.push({ line: entry.line, token, code: course.code, name: course.name });
      }
    } else {
      ambiguous.push({
        line: entry.line,
        token,
        name: entry.name ?? '',
        options: candidates.map((course) => ({ code: course.code, name: course.name })),
      });
    }
  }
  return { resolved, ambiguous, unknown, duplicates };
}

/* ------------------------------ 导出、分享与整体导入 ------------------------------ */

/**
 * 备份内容（JSON 可序列化，带版本号）。courseNames 可选（课号 → 课名），只用于让备份可读，导入不依赖它。
 * includeNotes 为 false 时不导出个人笔记。
 */
export function exportBackup({ courseNames = {}, includeNotes = true } = {}) {
  const state = readState();
  const names = isPlainObject(courseNames) ? courseNames : {};
  return {
    app: 'yexi-bookshelf',
    kind: 'shelf-backup',
    version: SHELF_VERSION,
    exported_at: nowIso(),
    include_notes: includeNotes === true,
    courses: courseList().map((entry) => ({
      code: entry.code,
      name: cleanText(names[entry.code], MAX_TEXT_LENGTH),
      group: entry.group,
      pinned: entry.pinned,
      added: entry.added,
    })),
    resources: state.resources,
    progress: state.progress,
    ...(includeNotes ? { notes: state.notes } : {}),
    searches: state.searches,
    settings: state.settings,
  };
}

/** 分享用的纯课号文本：固定课程在前，其余按书架顺序，每行一个。 */
export function shareText() {
  return pinnedCodes().join('\n');
}

/**
 * 校验备份并整理成待写入的各部分；不写存储。返回 { ok, errors, parts }。
 * 非本应用的文件、版本不符、课程列表缺失或课号非法时整体拒绝，避免用空数据覆盖现有书架。
 */
export function validateBackup(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { ok: false, errors: ['文件内容不是有效的 JSON 对象。'], parts: null };
  }
  if (input.app !== 'yexi-bookshelf' || input.kind !== 'shelf-backup') {
    errors.push('这不是也西书架的书架备份文件。');
  }
  if (input.version !== SHELF_VERSION)
    errors.push(`不支持的备份版本：${input.version ?? '未知'}。`);
  if (!Array.isArray(input.courses)) errors.push('备份缺少课程列表。');
  else if (input.courses.some((course) => !isPlainObject(course) || !normalizeCode(course.code))) {
    errors.push('课程列表里有无法识别的课号。');
  }
  if (errors.length) return { ok: false, errors, parts: null };
  return {
    ok: true,
    errors: [],
    parts: {
      courses: normalizeCourses({
        courses: Object.fromEntries(
          input.courses.map((course) => [
            course.code,
            { pinned: course.pinned, group: course.group, added: course.added },
          ]),
        ),
        order: input.courses.map((course) => course.code),
        groups: input.courses.map((course) => course.group),
      }),
      resources: normalizeResources(input.resources),
      progress: normalizeProgressMap(input.progress),
      notes: normalizeNotes(input.notes),
      searches: normalizeSearches(input.searches),
      settings: normalizeSettings(input.settings),
    },
  };
}

/**
 * 导入备份。merge 为 true 时与现有记录合并（课程与资料取并集，笔记、进度、搜索词以备份为准）；
 * 否则整体覆盖。返回 { ok, errors, summary }，成功后各部分已写入本地存储。
 */
export function importBackup(input, { merge = false } = {}) {
  const { ok, errors, parts } = validateBackup(input);
  if (!ok) return { ok: false, errors, summary: null };
  const before = readState();
  let { courses, resources, progress, notes, searches } = parts;
  if (merge) {
    courses = normalizeCourses({
      courses: { ...before.courses.courses, ...parts.courses.courses },
      order: [...before.courses.order, ...parts.courses.order],
      groups: [...before.courses.groups, ...parts.courses.groups],
    });
    resources = { ...before.resources, ...parts.resources };
    progress = { ...before.progress, ...parts.progress };
    notes = { ...before.notes, ...parts.notes };
    searches = normalizeSearches([...parts.searches, ...before.searches]);
  }
  writeState(KEYS.courses, courses);
  writeState(KEYS.resources, resources);
  writeState(KEYS.progress, progress);
  writeState(KEYS.notes, notes);
  writeState(KEYS.searches, searches);
  writeState(KEYS.settings, parts.settings);
  return {
    ok: true,
    errors: [],
    summary: {
      courses: courses.order.length,
      resources: Object.keys(resources).length,
      progress: Object.keys(progress).length,
      notes: Object.keys(notes).length,
      merged: merge,
    },
  };
}

/** 清空本模块写入的全部记录（不含主题、显示模式等其它模块的偏好）。 */
export function clearAll() {
  for (const key of Object.values(KEYS)) removeState(key);
}

/** 本模块当前占用的存储条数与估算字符数，供隐私页展示。 */
export function storageUsage() {
  const store = storage();
  let entries = 0;
  let chars = 0;
  try {
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (!key || !key.startsWith(STORAGE_PREFIX)) continue;
      entries += 1;
      chars += key.length + (store.getItem(key)?.length ?? 0);
    }
  } catch {
    // 读不到时不报数。
  }
  return { entries, chars };
}

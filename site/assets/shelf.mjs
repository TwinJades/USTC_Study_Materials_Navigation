/**
 * 个人书架对外接口：课程与资料收藏按钮、学习进度控件，以及首页、课程页用到的只读查询。
 *
 * - import 本模块没有任何副作用：不访问 DOM、不读写存储、不注册监听；一切都在调用时发生。
 * - 课程页与首页只需调用 courseButton / resourceButton / progressControl / pinnedCodes /
 *   rememberSearch / recentSearches / historyEnabled / progressOf。
 * - 每次写入成功后派发 window 事件 `ustc-shelf-change`（detail 为 { reason: write | clear, key }），
 *   书架页据此重绘；跨标签页的修改由 storage 事件同步到已创建的按钮和进度控件。
 * - 书架页、导入导出与可选同步共用的数据函数（exportBackup、validateBackup、importBackup 等）
 *   全部来自 shelf-store.mjs，并经由本模块转出，保证事件只在这里派发一次。
 */
import * as store from './shelf-store.mjs';

export const {
  KEYS,
  SHELF_VERSION,
  STORAGE_PREFIX,
  PROGRESS_IDS,
  PROGRESS_LABELS,
  DEFAULT_GROUP,
  MAX_GROUPS,
  MAX_GROUP_LENGTH,
  MAX_NOTE_LENGTH,
  MAX_SEARCHES,
  normalizeCode,
  codeKey,
  normalizeResourceId,
  normalizeProgress,
  readState,
  isCourseSaved,
  courseList,
  isResourceSaved,
  savedResourceIds,
  progressCounts,
  noteOf,
  recentSearches,
  historyEnabled,
  courseVisits,
  compareSeen,
  parseImportText,
  resolveImports,
  exportBackup,
  shareText,
  validateBackup,
  storageUsage,
  subscribe,
  useStorage,
} = store;

/* ------------------------------ 事件桥接 ------------------------------ */

let bridged = false;
/** 已创建的按钮与进度控件：{ node, sync }。 */
const live = new Set();

/** 丢掉已经离开文档的控件（列表反复重绘后旧控件不再保留）。 */
function prune() {
  for (const entry of live) {
    if (entry.node.isConnected === false) live.delete(entry);
  }
}

function syncAll() {
  for (const entry of [...live]) {
    if (entry.node.isConnected === false) live.delete(entry);
    else entry.sync();
  }
}

/** 登记控件并立即按当前记录设置文字与状态；创建时节点还没插入文档，所以不做剔除。 */
function track(node, sync) {
  if (live.size >= 512) prune();
  live.add({ node, sync });
  sync();
}

function ensureBridge() {
  if (bridged || typeof window === 'undefined') return;
  bridged = true;
  store.subscribe(({ reason, key }) => {
    syncAll();
    if (typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('ustc-shelf-change', { detail: { reason, key } }));
    }
  });
  window.addEventListener('storage', (event) => {
    if (
      event.key === null ||
      event.key.startsWith(store.STORAGE_PREFIX) ||
      event.key === store.KEYS.visits
    ) {
      syncAll();
    }
  });
}

/** 只读的页面（如书架页）显式建立事件桥接，之后的写入才会派发 ustc-shelf-change。 */
export function connect() {
  ensureBridge();
}

/** 写入类接口统一经由这里，保证先建立事件桥接再写存储。 */
function bound(name) {
  return (...args) => {
    ensureBridge();
    return store[name](...args);
  };
}

export const addCourse = bound('addCourse');
export const removeCourse = bound('removeCourse');
export const setCoursePinned = bound('setCoursePinned');
export const moveCourse = bound('moveCourse');
export const reorderCourses = bound('reorderCourses');
export const addGroup = bound('addGroup');
export const renameGroup = bound('renameGroup');
export const removeGroup = bound('removeGroup');
export const moveGroup = bound('moveGroup');
export const setCourseGroup = bound('setCourseGroup');
export const addResource = bound('addResource');
export const removeResource = bound('removeResource');
export const setProgress = bound('setProgress');
export const setNote = bound('setNote');
export const rememberSearch = bound('rememberSearch');
export const clearSearches = bound('clearSearches');
export const setHistoryEnabled = bound('setHistoryEnabled');
export const clearVisits = bound('clearVisits');
export const rememberSeen = bound('rememberSeen');
export const importBackup = bound('importBackup');
export const clearAll = bound('clearAll');

/* ------------------------------ 查询 ------------------------------ */

/** 书架里的全部课号，固定课程在前，其余按书架顺序。 */
export function pinnedCodes() {
  return store.pinnedCodes();
}

/** 资料的学习进度：todo / done / corrected / redo。 */
export function progressOf(resourceId) {
  return store.progressOf(resourceId);
}

/* ------------------------------ 控件 ------------------------------ */

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function labelOf(...parts) {
  return parts
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean)
    .join(' ');
}

/**
 * 课程收藏按钮：点击在「收藏 / 已收藏」之间切换。
 * course 形如 { code, name }；课号无法识别时返回禁用按钮。
 */
export function courseButton(course) {
  ensureBridge();
  const code = store.normalizeCode(course?.code);
  const button = element('button', 'shelf-toggle shelf-course-toggle');
  button.type = 'button';
  button.disabled = !code;
  const sync = () => {
    const saved = code ? store.isCourseSaved(code) : false;
    button.setAttribute('aria-pressed', String(saved));
    button.textContent = saved ? '已收藏' : '收藏';
    const label = `${saved ? '已收藏，点击取消' : '收藏'}：${labelOf(code, course?.name)}`;
    button.setAttribute('aria-label', label);
    button.title = label;
  };
  button.addEventListener('click', () => {
    if (!code) return;
    if (store.isCourseSaved(code)) store.removeCourse(code);
    else store.addCourse(code);
  });
  track(button, sync);
  return button;
}

/**
 * 资料收藏按钮：点击在「收藏 / 已收藏」之间切换。
 * course 形如 { code, name }，resource 形如课程详情里的资料对象；收藏时记下资料的已读快照。
 */
export function resourceButton(course, resource) {
  ensureBridge();
  const id = store.normalizeResourceId(resource?.id);
  const code = store.normalizeCode(course?.code ?? resource?.course_codes?.[0]);
  const button = element('button', 'shelf-toggle shelf-resource-toggle');
  button.type = 'button';
  button.disabled = !id || !code;
  const sync = () => {
    const saved = id ? store.isResourceSaved(id) : false;
    button.setAttribute('aria-pressed', String(saved));
    button.textContent = saved ? '已收藏' : '收藏';
    const label = `${saved ? '已收藏，点击取消' : '收藏'}：${labelOf(resource?.title)}`;
    button.setAttribute('aria-label', label);
    button.title = label;
  };
  button.addEventListener('click', () => {
    if (!id || !code) return;
    if (store.isResourceSaved(id)) {
      store.removeResource(id);
    } else {
      store.addResource(id, code);
      store.rememberSeen(id, resource);
    }
  });
  track(button, sync);
  return button;
}

/**
 * 学习进度控件：下拉选择「未做 / 已做 / 已订正 / 需要重做」，改动即写入并冒泡 change 事件。
 * resource 只需带 id 与 title；无法识别 id 时返回禁用控件。
 */
export function progressControl(resource) {
  ensureBridge();
  const id = store.normalizeResourceId(resource?.id);
  const select = element('select', 'shelf-progress');
  select.disabled = !id;
  for (const value of store.PROGRESS_IDS) {
    const option = element('option', null, store.PROGRESS_LABELS[value]);
    option.value = value;
    select.append(option);
  }
  const label = `学习进度：${labelOf(resource?.title)}`;
  select.setAttribute('aria-label', label);
  select.title = label;
  const sync = () => {
    select.value = store.progressOf(id);
    select.dataset.status = select.value;
  };
  select.addEventListener('change', () => {
    if (!id) return;
    store.setProgress(id, select.value);
    if (select.value !== 'todo') store.rememberSeen(id, resource);
  });
  track(select, sync);
  return select;
}

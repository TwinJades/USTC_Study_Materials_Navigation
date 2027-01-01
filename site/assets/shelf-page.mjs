/**
 * 书架页（shelf.html）的页面逻辑：课程书架、收藏的资料、复习清单、导入与备份、历史与隐私。
 *
 * 数据来源：本机记录（shelf.mjs / shelf-store.mjs）+ 站点索引 data/site/index.json + 收藏课程的单课详情。
 * 课名、更新比较、链接失效判断只依据站点数据；本机记录里没有的内容不补造。
 * 写入统一经由 shelf.mjs（shelf-store.mjs 里尚未经由 shelf.mjs 转出的接口直接调用 store），页面只监听
 * `ustc-shelf-change` 与 `storage` 事件后重绘。
 */
import * as shelf from './shelf.mjs';
import * as store from './shelf-store.mjs';
import {
  courseDataPath,
  courseHref,
  linkHealth,
  normalizeResourceType,
  resourceAcademicYears,
  resourceYearText,
  resourceYears,
  safeExternalUrl,
} from './search.mjs';
import { classifyHealth } from './health-evidence.mjs';
import {
  ACCESS_FALLBACK,
  EXAM_KIND_FALLBACK,
  TYPE_FALLBACK,
  accessOptions,
  doneCount,
  filterReviewItems,
  progressOptions,
  reviewMarkdown,
  yearOptions,
} from './shelf-review.mjs';

const $ = (id) => document.getElementById(id);

/** 站点数据里的名称表；站点数据缺失时退回固定名称。 */
const labels = {
  access: { ...ACCESS_FALLBACK },
  type: { ...TYPE_FALLBACK },
  examKind: { ...EXAM_KIND_FALLBACK },
};

/** 课程目录：ready 表示已加载，failed 表示加载失败（此时只展示本机记录）。 */
const catalog = { ready: false, failed: false, list: [], courses: new Map() };
/** 单课详情：key → 详情对象；null 表示没有或读取失败；尚未请求的课不在表里。 */
const details = new Map();
const loading = new Map();
const filters = { year: '', access: '', progress: '' };
const ui = { renaming: null };
let importPlan = null;
let stagedBackup = null;
let renderQueued = false;
let renderPending = false;

/* ------------------------------ 小工具 ------------------------------ */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(
  text,
  focusKey,
  onClick,
  { pressed, disabled, title, className = 'secondary' } = {},
) {
  const node = el('button', className, text);
  node.type = 'button';
  if (focusKey) node.dataset.focusKey = focusKey;
  if (pressed !== undefined) node.setAttribute('aria-pressed', String(pressed));
  if (disabled) node.disabled = true;
  if (title) {
    node.title = title;
    node.setAttribute('aria-label', title);
  }
  node.addEventListener('click', onClick);
  return node;
}

function badge(text, tone = 'muted') {
  const node = el('span', 'shelf-badge', text);
  node.dataset.tone = tone;
  return node;
}

function hint(text) {
  return el('p', 'shelf-hint', text);
}

function emptyState(title, text) {
  const node = el('section', 'empty-state');
  node.append(el('h3', null, title), el('p', null, text));
  return node;
}

function say(message) {
  $('shelf-status').textContent = message;
}

function refocus(key) {
  if (!key || typeof CSS?.escape !== 'function') return;
  document.querySelector(`[data-focus-key="${CSS.escape(key)}"]`)?.focus();
}

async function copyText(text, done) {
  if (!text) {
    say('没有可复制的内容。');
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    say(done);
  } catch {
    window.prompt('请复制以下内容', text);
  }
}

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = el('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function today() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function resourceHref(code, id) {
  return `${courseHref(code)}&rid=${encodeURIComponent(id)}`;
}

/** 破坏性操作先确认：原生对话框可用时用对话框，否则退回 window.confirm。 */
function confirmAction(message, okLabel = '确认') {
  const dialog = $('shelf-confirm');
  if (typeof dialog?.showModal !== 'function') return Promise.resolve(window.confirm(message));
  $('shelf-confirm-text').textContent = message;
  $('shelf-confirm-ok').textContent = okLabel;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
  });
}

/* ------------------------------ 数据加载 ------------------------------ */

function applyLabels(data) {
  for (const [name, items] of [
    ['access', data.access],
    ['type', data.resource_types],
    ['examKind', data.exam_kinds],
  ]) {
    for (const item of Array.isArray(items) ? items : []) {
      if (item && typeof item.id === 'string' && typeof item.label === 'string') {
        labels[name][item.id] = item.label;
      }
    }
  }
}

function detailFor(code) {
  const key = shelf.codeKey(code);
  if (loading.has(key)) return loading.get(key);
  const course = catalog.courses.get(key);
  const promise = (async () => {
    let data = null;
    if (catalog.ready && course && course.has_resources !== false) {
      try {
        const response = await fetch(courseDataPath(code, true), {
          cache: 'no-cache',
          headers: { accept: 'application/json' },
        });
        if (response.ok) {
          const json = await response.json();
          if (Array.isArray(json?.course?.resources)) {
            data = json;
            applyLabels(json);
          }
        }
      } catch {
        // 单课详情读不到时按「未能核对」展示。
      }
    }
    details.set(key, data);
    return data;
  })();
  loading.set(key, promise);
  return promise;
}

/** 并发读取书架里各课程的详情（最多 6 个同时进行）。 */
async function hydrate() {
  const codes = shelf.courseList().map((entry) => entry.code);
  let next = 0;
  const worker = async () => {
    while (next < codes.length) {
      const code = codes[next];
      next += 1;
      await detailFor(code);
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, codes.length) }, worker));
  // 第一次读到某门课的详情：只建立资料基线，不把已有的资料当作新增。
  for (const code of codes) {
    const key = shelf.codeKey(code);
    if (details.get(key)) store.seedCourseSeen(key, detailResourceIds(key));
  }
}

async function loadCatalog() {
  try {
    const response = await fetch('data/site/index.json', {
      cache: 'no-cache',
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (data?.schema_version !== 1 || !Array.isArray(data.courses)) throw new Error('结构有误');
    catalog.list = data.courses;
    for (const course of data.courses) catalog.courses.set(shelf.codeKey(course.code), course);
    catalog.ready = true;
  } catch {
    catalog.failed = true;
    const error = $('shelf-error');
    error.textContent =
      '课程目录加载失败：暂时无法显示课名、核对更新和批量导入；本机记录仍可查看、导出和清理。';
    error.hidden = false;
  }
  await hydrate();
  requestRender();
}

/* ------------------------------ 资料条目 ------------------------------ */

function describeResource(id, courseCode, current, snapshot) {
  const courseKey = shelf.codeKey(courseCode);
  const course = catalog.courses.get(courseKey);
  const detail = details.get(courseKey);
  const coverage = current?.coverage ?? {};
  const type = current ? normalizeResourceType(current.type) : null;
  const examLike = type === 'exams' || coverage.exam_kind === 'quiz';
  const yearKeys = current
    ? [...resourceYears(current).map(String), ...resourceAcademicYears(current)]
    : [];
  const meta = [];
  const typeLabel = type
    ? (labels.type[type] ?? type)
    : snapshot?.type
      ? (labels.type[snapshot.type] ?? '')
      : '';
  if (typeLabel) meta.push(typeLabel);
  if (current) meta.push(resourceYearText(current));
  if (examLike && coverage.exam_kind)
    meta.push(labels.examKind[coverage.exam_kind] ?? coverage.exam_kind);
  if (examLike && coverage.has_solutions === true) meta.push('含解答');
  else if (examLike && coverage.has_solutions === false) meta.push('无解答');
  const locations = (current?.locations ?? []).filter((location) => location.role !== 'solution');
  const access = current ? store.resourceAccess(current) : 'unknown';
  meta.push(labels.access[access]);
  const urls = locations
    .flatMap((location) => [location.download_url, location.page_url, location.download_page])
    .filter((url) => safeExternalUrl(url));
  const missing = detail?.links
    ? urls.filter((url) => classifyHealth(linkHealth(detail.links, url)) === 'missing').length
    : 0;
  const entry = locations.find((location) => location.access === 'public') ?? locations[0];
  return {
    id,
    course: courseCode,
    courseKey,
    courseName: course?.name ?? '',
    courseGone: catalog.ready && !course,
    title: current?.title ?? snapshot?.title ?? '未命名资料',
    href: resourceHref(courseCode, id),
    url: entry
      ? safeExternalUrl(entry.download_url ?? entry.download_page ?? entry.page_url)
      : null,
    type,
    yearKeys,
    yearsLabel: current ? resourceYearText(current) : '',
    access,
    meta,
    progress: shelf.progressOf(id),
    current,
    loaded: Boolean(detail),
    gone: Boolean(detail) && !current,
    urls: urls.length,
    missing,
  };
}

/** 某门课当前收录的全部资料 id；详情没读到时为空。 */
function detailResourceIds(key) {
  const detail = details.get(key);
  return detail ? detail.course.resources.map((resource) => resource.id) : [];
}

/**
 * 各课程相对上次基线新增的资料：课号比较键 → 新增的资源 id。
 * 没有基线（刚收藏）或详情没读到的课程不提醒。
 */
function newResourcesByCourse() {
  const fresh = new Map();
  const known = shelf.readState().courseSeen;
  for (const entry of shelf.courseList()) {
    const key = shelf.codeKey(entry.code);
    const ids = store.newResourceIds(known[key], detailResourceIds(key));
    if (ids.length) fresh.set(key, ids);
  }
  return fresh;
}

/** 记下某门课现在的资料清单：之后不再提醒这门课的新增资料。 */
function markCourseRead(key) {
  return store.markCourseSeen(key, detailResourceIds(key));
}

/** 已收藏资料的更新比较结果：资源 id → 变化的字段；已不在收录中的记为 gone。 */
function updateFields() {
  const fields = new Map();
  const saved = shelf.readState().resources;
  const byCourse = new Map();
  for (const [id, entry] of Object.entries(saved)) {
    const key = shelf.codeKey(entry.course);
    if (!byCourse.has(key)) byCourse.set(key, []);
    byCourse.get(key).push(id);
  }
  for (const [key, ids] of byCourse) {
    const detail = details.get(key);
    if (!detail) continue;
    const index = Object.fromEntries(
      detail.course.resources.map((resource) => [resource.id, resource]),
    );
    const diff = shelf.compareSeen(index, key);
    for (const item of diff.changed) fields.set(item.id, item.fields);
    for (const item of diff.gone) if (ids.includes(item.id)) fields.set(item.id, ['gone']);
    for (const id of ids) if (!index[id] && !fields.has(id)) fields.set(id, ['gone']);
  }
  return fields;
}

function savedItems(fields = updateFields()) {
  const state = shelf.readState();
  return shelf.savedResourceIds().map((id) => {
    const saved = state.resources[id];
    const detail = details.get(shelf.codeKey(saved.course));
    const current = detail?.course.resources.find((resource) => resource.id === id) ?? null;
    const item = describeResource(id, saved.course, current, state.seen[id]);
    item.changed = fields.get(id) ?? null;
    item.saved = true;
    return item;
  });
}

/** 复习清单：书架里各课程已收录的试题，加上收藏的资料。 */
function reviewItems() {
  const state = shelf.readState();
  const items = [];
  const seen = new Set();
  const push = (id, code, current, snapshot) => {
    if (seen.has(id)) return;
    seen.add(id);
    items.push(describeResource(id, code, current, snapshot));
  };
  for (const entry of shelf.courseList()) {
    const detail = details.get(shelf.codeKey(entry.code));
    if (!detail) continue;
    for (const resource of detail.course.resources) {
      if (normalizeResourceType(resource.type) === 'exams')
        push(resource.id, entry.code, resource, null);
    }
  }
  for (const id of shelf.savedResourceIds()) {
    const saved = state.resources[id];
    const detail = details.get(shelf.codeKey(saved.course));
    const current = detail?.course.resources.find((resource) => resource.id === id) ?? null;
    push(id, saved.course, current, state.seen[id]);
  }
  return items;
}

function groupByCourse(items) {
  const groups = new Map();
  for (const item of items) {
    if (!groups.has(item.courseKey)) {
      groups.set(item.courseKey, { code: item.course, name: item.courseName, items: [] });
    }
    groups.get(item.courseKey).items.push(item);
  }
  return [...groups.values()];
}

function courseLink(code, name) {
  const link = el('a', 'shelf-row-title');
  link.href = courseHref(code);
  link.append(el('code', null, code));
  if (name) link.append(el('span', null, name));
  return link;
}

function resourceRow(item, { compact = false } = {}) {
  const li = el('li', 'shelf-row');
  const main = el('div', 'shelf-row-main');
  const link = el('a', 'shelf-row-title', item.title);
  link.href = item.href;
  main.append(link);
  if (compact)
    main.append(el('span', 'shelf-meta', [item.course, item.courseName].filter(Boolean).join(' ')));
  if (item.meta.length) main.append(el('span', 'shelf-meta', item.meta.join(' · ')));
  const badges = el('span', 'shelf-badges');
  if (item.gone) badges.append(badge('已不在收录中，可能已合并或下架', 'bad'));
  if (item.changed && !item.changed.includes('gone')) {
    badges.append(badge(`有更新：${item.changed.join('、')}`, 'ok'));
  }
  if (item.urls > 0 && item.missing === item.urls)
    badges.append(badge('原站入口已失效（确认 404/410）', 'bad'));
  else if (item.missing > 0)
    badges.append(badge(`部分入口已失效（${item.missing}/${item.urls}）`, 'warn'));
  if (item.courseGone) badges.append(badge('课程已不在目录中', 'bad'));
  if (!item.loaded && catalog.ready && !item.courseGone)
    badges.append(badge('课程详情读取失败，未能核对', 'muted'));
  if (badges.childNodes.length) main.append(badges);
  const tools = el('div', 'shelf-tools');
  // 进度改动时控件会重写已读快照，所以把完整资料交给它，免得把分类、年份、解答和访问要求清空。
  const progress = shelf.progressControl(
    item.current
      ? { ...item.current, id: item.id, title: item.title }
      : { id: item.id, title: item.title },
  );
  progress.dataset.focusKey = `resource:${item.id}:progress`;
  tools.append(progress);
  if (item.url) {
    const external = el('a', 'link-button', '打开原站');
    external.href = item.url;
    external.target = '_blank';
    external.rel = 'noopener noreferrer';
    tools.append(external);
  }
  if (!compact) {
    tools.append(
      button(
        '标为已读',
        `resource:${item.id}:read`,
        () => shelf.rememberSeen(item.id, item.current),
        {
          disabled: !item.changed || !item.current,
          title: item.changed
            ? '标为已读：记下资料现在的标题、分类、年份、解答情况和访问要求'
            : '标为已读：没有待读的更新',
        },
      ),
      button('移除', `resource:${item.id}:remove`, () => shelf.removeResource(item.id), {
        title: `移除：取消收藏「${item.title}」`,
      }),
    );
  }
  li.append(main, tools);
  return li;
}

function listOf(rows) {
  const list = el('ul', 'shelf-list');
  list.setAttribute('role', 'list');
  list.append(...rows);
  return list;
}

/* ------------------------------ 我的课程 ------------------------------ */

function groupForm() {
  const form = el('form', 'shelf-inline-form');
  const label = el('label', 'shelf-field shelf-field-inline', '新建分组 ');
  const input = el('input');
  input.type = 'text';
  input.maxLength = shelf.MAX_GROUP_LENGTH;
  input.placeholder = '例如 2026 春';
  input.dataset.focusKey = 'group:new';
  label.append(input);
  const submit = el('button', 'secondary', '新建');
  submit.type = 'submit';
  form.append(label, submit);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (shelf.addGroup(input.value)) say(`已新建分组「${input.value.trim()}」。`);
    else say('分组名称为空、已存在，或分组数量已达上限。');
  });
  return form;
}

function renameForm(name) {
  const form = el('form', 'shelf-inline-form');
  const label = el('label', 'shelf-field shelf-field-inline', '新名称 ');
  const input = el('input');
  input.type = 'text';
  input.maxLength = shelf.MAX_GROUP_LENGTH;
  input.value = name;
  input.dataset.focusKey = `group:${name}:rename`;
  label.append(input);
  const submit = el('button', 'secondary', '保存');
  submit.type = 'submit';
  const cancel = button('取消', null, () => {
    ui.renaming = null;
    requestRender();
  });
  form.append(label, submit, cancel);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (shelf.renameGroup(name, input.value)) {
      ui.renaming = null;
      say('分组已重命名。');
    } else say('新名称为空或与已有分组重复。');
  });
  return form;
}

function shift(code, items, index, delta) {
  const target = items[index + delta];
  if (!target) return;
  const order = shelf.courseList().map((entry) => entry.code);
  const from = order.indexOf(code);
  const to = order.indexOf(target.code);
  if (from < 0 || to < 0) return;
  order.splice(to, 0, order.splice(from, 1)[0]);
  shelf.reorderCourses(order);
}

function noteEditor(code) {
  const note = shelf.noteOf(code);
  const detailsNode = el('details', 'shelf-note');
  if (note) detailsNode.open = true;
  detailsNode.append(el('summary', null, note ? '个人笔记' : '添加个人笔记'));
  const label = el('label', 'visually-hidden', `${code} 的个人笔记`);
  label.htmlFor = `shelf-note-${code}`;
  const textarea = el('textarea');
  textarea.id = `shelf-note-${code}`;
  textarea.rows = 3;
  textarea.maxLength = shelf.MAX_NOTE_LENGTH;
  textarea.value = note;
  textarea.placeholder = '默认只保存在本机，例如复习重点、考试时间。';
  const status = el('span', 'shelf-note-status');
  status.setAttribute('role', 'status');
  let timer = 0;
  const save = () => {
    window.clearTimeout(timer);
    shelf.setNote(code, textarea.value);
    status.textContent =
      shelf.noteOf(code) === textarea.value.trim() ? '已保存' : '保存失败：本地存储不可用';
  };
  textarea.addEventListener('input', () => {
    status.textContent = '编辑中…';
    window.clearTimeout(timer);
    timer = window.setTimeout(save, 800);
  });
  textarea.addEventListener('change', save);
  detailsNode.append(label, textarea, status);
  return detailsNode;
}

function courseRow(entry, section, index, updatedCourses, fresh) {
  const key = shelf.codeKey(entry.code);
  const course = catalog.courses.get(key);
  const li = el('li', 'shelf-row');
  const main = el('div', 'shelf-row-main');
  main.append(courseLink(entry.code, course?.name));
  const badges = el('span', 'shelf-badges');
  if (catalog.failed) badges.append(badge('目录未加载，暂无法显示课名', 'muted'));
  else if (catalog.ready && !course) badges.append(badge('目录中已无此课号', 'bad'));
  else if (course && course.has_resources === false) badges.append(badge('暂未收录资料', 'warn'));
  const added = fresh.get(key)?.length ?? 0;
  if (added) badges.append(badge(`新增 ${added} 份资料`, 'ok'));
  const changed = updatedCourses.get(key) ?? 0;
  if (changed) badges.append(badge(`${changed} 条资料有更新`, 'ok'));
  if (entry.pinned && entry.group !== shelf.DEFAULT_GROUP)
    badges.append(badge(entry.group, 'muted'));
  if (badges.childNodes.length) main.append(badges);

  const tools = el('div', 'shelf-tools');
  const title = [entry.code, course?.name].filter(Boolean).join(' ');
  if (added) {
    tools.append(
      button(
        '新资料已知悉',
        `course:${entry.code}:fresh`,
        () => {
          markCourseRead(key);
          say(`已记下 ${title} 现在的资料清单，之后不再提醒新增资料。`);
        },
        {
          title: `新资料已知悉：${title} 新增的 ${added} 份资料已看过`,
        },
      ),
    );
  }
  tools.append(
    button('上移', `course:${entry.code}:up`, () => shift(entry.code, section.items, index, -1), {
      disabled: index === 0,
      title: `上移 ${title}`,
    }),
    button('下移', `course:${entry.code}:down`, () => shift(entry.code, section.items, index, 1), {
      disabled: index === section.items.length - 1,
      title: `下移 ${title}`,
    }),
    button(
      entry.pinned ? '取消固定' : '固定',
      `course:${entry.code}:pin`,
      () => shelf.setCoursePinned(entry.code, !entry.pinned),
      {
        pressed: entry.pinned,
        title: `${entry.pinned ? '取消固定' : '固定'} ${title}，固定后排在最前`,
      },
    ),
  );
  const groupLabel = el('label', 'shelf-field shelf-field-inline', '分组 ');
  const groupSelect = el('select');
  groupSelect.dataset.focusKey = `course:${entry.code}:group`;
  for (const name of [shelf.DEFAULT_GROUP, ...shelf.readState().courses.groups]) {
    groupSelect.append(new Option(name, name));
  }
  groupSelect.value = entry.group;
  groupSelect.addEventListener('change', () => shelf.setCourseGroup(entry.code, groupSelect.value));
  groupLabel.append(groupSelect);
  tools.append(groupLabel);
  if (catalog.ready && course?.has_resources) {
    tools.append(
      button('试题加入复习清单', `course:${entry.code}:exams`, () => addExams(entry.code), {
        title: `试题加入复习清单：把 ${title} 已收录的试题全部加入收藏的资料`,
      }),
    );
  }
  tools.append(
    button(
      '移除',
      `course:${entry.code}:remove`,
      async () => {
        const ok = await confirmAction(
          `取消收藏 ${title}？这门课的笔记会一并删除，收藏的资料和学习进度保留。`,
          '移除',
        );
        if (ok) shelf.removeCourse(entry.code);
      },
      { title: `移除：取消收藏 ${title}` },
    ),
  );
  li.append(main, tools, noteEditor(entry.code));
  return li;
}

async function addExams(code) {
  const detail = await detailFor(code);
  const resources = (detail?.course.resources ?? []).filter(
    (resource) => normalizeResourceType(resource.type) === 'exams',
  );
  let added = 0;
  for (const resource of resources) {
    if (shelf.addResource(resource.id, code)) {
      shelf.rememberSeen(resource.id, resource);
      added += 1;
    }
  }
  say(added ? `已把 ${added} 份试题加入收藏的资料。` : '这门课的试题都已在收藏里。');
}

function markAllRead() {
  let count = 0;
  for (const item of savedItems()) {
    if (item.changed && item.current) {
      shelf.rememberSeen(item.id, item.current);
      count += 1;
    }
  }
  let fresh = 0;
  for (const [key, ids] of newResourcesByCourse()) {
    if (markCourseRead(key)) fresh += ids.length;
  }
  if (!count && !fresh) {
    say('没有待读的更新。');
    return;
  }
  say(
    (count ? `已把 ${count} 条资料标为已读` : '') +
      (count && fresh ? '，' : '') +
      (fresh ? `${fresh} 份新资料已知悉` : '') +
      '。',
  );
}

function groupSection(section, updatedCourses, fresh) {
  const node = el('section', 'shelf-group');
  const head = el('div', 'shelf-group-head');
  if (section.kind === 'group' && ui.renaming === section.name) {
    head.append(renameForm(section.name));
  } else {
    head.append(el('h3', null, `${section.name}（${section.items.length}）`));
  }
  if (section.kind === 'group') {
    const position = shelf.readState().courses.groups.indexOf(section.name);
    const total = shelf.readState().courses.groups.length;
    const tools = el('div', 'shelf-tools');
    tools.append(
      button(
        '上移',
        `group:${section.name}:up`,
        () => shelf.moveGroup(section.name, position - 1),
        {
          disabled: position <= 0,
          title: `上移分组「${section.name}」`,
        },
      ),
      button(
        '下移',
        `group:${section.name}:down`,
        () => shelf.moveGroup(section.name, position + 1),
        {
          disabled: position >= total - 1,
          title: `下移分组「${section.name}」`,
        },
      ),
      button(
        '重命名',
        `group:${section.name}:rename`,
        () => {
          ui.renaming = section.name;
          requestRender();
        },
        { title: `重命名分组「${section.name}」` },
      ),
      button(
        '删除分组',
        `group:${section.name}:remove`,
        async () => {
          const ok = await confirmAction(
            `删除分组「${section.name}」？组内课程会回到「${shelf.DEFAULT_GROUP}」，课程本身不会被移除。`,
            '删除分组',
          );
          if (ok) shelf.removeGroup(section.name);
        },
        { title: `删除分组：移除「${section.name}」，组内课程回到未分组` },
      ),
    );
    head.append(tools);
  }
  node.append(head);
  node.append(
    section.items.length
      ? listOf(
          section.items.map((entry, index) =>
            courseRow(entry, section, index, updatedCourses, fresh),
          ),
        )
      : hint('这个分组里还没有课程。'),
  );
  return node;
}

function renderCourses() {
  const list = shelf.courseList();
  const groups = shelf.readState().courses.groups;
  const fields = updateFields();
  const fresh = newResourcesByCourse();
  const updatedCourses = new Map();
  for (const id of fields.keys()) {
    const key = shelf.codeKey(shelf.readState().resources[id]?.course);
    if (key) updatedCourses.set(key, (updatedCourses.get(key) ?? 0) + 1);
  }
  $('shelf-course-tools').replaceChildren(
    button('全部标为已读', 'courses:read-all', markAllRead, {
      disabled: fields.size === 0 && fresh.size === 0,
      title: '全部标为已读：把有更新的资料和新增的资料记为已读',
    }),
    button('复制课号', 'courses:share', () => copyText(shelf.shareText(), '已复制全部课号。')),
    groupForm(),
  );
  if (list.length === 0) {
    $('shelf-course-body').replaceChildren(
      emptyState(
        '还没有收藏课程',
        '在课程目录或课程页点「收藏」即可加入；也可以到「导入与备份」粘贴课号批量导入。',
      ),
    );
    return;
  }
  const sections = [];
  const pinned = list.filter((entry) => entry.pinned);
  if (pinned.length) sections.push({ name: '固定', kind: 'pinned', items: pinned });
  for (const name of groups) {
    sections.push({
      name,
      kind: 'group',
      items: list.filter((entry) => !entry.pinned && entry.group === name),
    });
  }
  const rest = list.filter((entry) => !entry.pinned && entry.group === shelf.DEFAULT_GROUP);
  if (rest.length) sections.push({ name: shelf.DEFAULT_GROUP, kind: 'default', items: rest });
  $('shelf-course-body').replaceChildren(
    ...sections.map((section) => groupSection(section, updatedCourses, fresh)),
  );
}

/* ------------------------------ 收藏的资料 ------------------------------ */

function renderResources() {
  const items = savedItems();
  if (items.length === 0) {
    $('shelf-resource-body').replaceChildren(
      emptyState(
        '还没有收藏资料',
        '在课程页的资料条目上点「收藏」即可加入；也可以在课程卡片上把全部试题加入复习清单。',
      ),
    );
    return;
  }
  $('shelf-resource-body').replaceChildren(
    ...groupByCourse(items).map((group) => {
      const section = el('section', 'shelf-group');
      const head = el('h3');
      head.append(courseLink(group.code, group.name));
      section.append(head, listOf(group.items.map((item) => resourceRow(item))));
      return section;
    }),
  );
}

/* ------------------------------ 复习清单 ------------------------------ */

function filterLabels(all) {
  const parts = [];
  const year = yearOptions(all).find((option) => option.value === filters.year);
  const access = accessOptions(all, labels.access).find(
    (option) => option.value === filters.access,
  );
  const progress = progressOptions(all).find((option) => option.value === filters.progress);
  if (year) parts.push(`年份 ${year.label}`);
  if (access) parts.push(`访问 ${access.label}`);
  if (progress) parts.push(`进度 ${progress.label}`);
  return parts;
}

function filterField(text, name, options, allLabel) {
  const label = el('label', 'shelf-field shelf-field-inline', `${text} `);
  const select = el('select');
  select.name = name;
  select.dataset.focusKey = `review:${name}`;
  select.append(new Option(allLabel, ''));
  for (const option of options)
    select.append(new Option(`${option.label}（${option.count}）`, option.value));
  select.value = filters[name];
  select.addEventListener('change', () => {
    filters[name] = select.value;
    const url = new URL(location.href);
    for (const key of Object.keys(filters)) {
      if (filters[key]) url.searchParams.set(key, filters[key]);
      else url.searchParams.delete(key);
    }
    history.replaceState(null, '', url);
    renderReview();
    refocus(`review:${name}`);
  });
  label.append(select);
  return label;
}

function reviewMarkdownText(all) {
  return reviewMarkdown(filterReviewItems(all, filters), {
    date: today(),
    filters: filterLabels(all),
    base: location.href,
    notes: false,
  });
}

function renderReview() {
  const all = reviewItems();
  const years = yearOptions(all);
  const accesses = accessOptions(all, labels.access);
  const progresses = progressOptions(all);
  if (filters.year && !years.some((option) => option.value === filters.year)) filters.year = '';
  if (filters.access && !accesses.some((option) => option.value === filters.access))
    filters.access = '';
  const filtered = filterReviewItems(all, filters);
  $('shelf-review-filters').replaceChildren(
    filterField('年份', 'year', years, '不限年份'),
    filterField('访问', 'access', accesses, '不限访问要求'),
    filterField('进度', 'progress', progresses, '全部进度'),
  );
  $('shelf-review-tools').replaceChildren(
    button('复制 Markdown', 'review:copy', () =>
      copyText(reviewMarkdownText(all), '已复制复习清单 Markdown。'),
    ),
    button(
      '下载 .md',
      'review:download',
      () =>
        download(`复习清单-${today()}.md`, reviewMarkdownText(all), 'text/markdown;charset=utf-8'),
      { title: '下载 .md：复习清单 Markdown 文件' },
    ),
    button('打印', 'review:print', () => window.print(), { title: '打印：当前筛选下的复习清单' }),
  );
  const active = filterLabels(all);
  $('shelf-review-summary').textContent =
    `共 ${filtered.length} 条，已完成 ${doneCount(filtered)} 条` +
    (active.length ? ` · ${active.join(' · ')}` : '');
  if (all.length === 0) {
    $('shelf-review-body').replaceChildren(
      emptyState(
        '复习清单是空的',
        '收藏课程后，这里会列出这些课已收录的试题；收藏的资料也会出现在这里。',
      ),
    );
    return;
  }
  if (filtered.length === 0) {
    $('shelf-review-body').replaceChildren(
      emptyState('没有符合筛选条件的资料', '放宽筛选条件后再试。'),
    );
    return;
  }
  $('shelf-review-body').replaceChildren(
    ...groupByCourse(filtered).map((group) => {
      const section = el('section', 'shelf-group');
      const head = el('h3');
      head.append(courseLink(group.code, group.name));
      section.append(head, listOf(group.items.map((item) => resourceRow(item, { compact: true }))));
      return section;
    }),
  );
}

/* ------------------------------ 批量导入 ------------------------------ */

function importSelection() {
  if (!importPlan) return [];
  return [...new Set([...importPlan.picked, ...importPlan.choices.values()])];
}

function renderImportResult() {
  const box = $('shelf-import-result');
  if (!importPlan) {
    box.replaceChildren();
    return;
  }
  const { resolved, ambiguous, unknown, duplicates } = importPlan;
  const rows = [];
  for (const item of resolved) {
    const li = el('li', 'shelf-row');
    const saved = shelf.isCourseSaved(item.code);
    const course = catalog.courses.get(shelf.codeKey(item.code));
    const check = el('input');
    check.type = 'checkbox';
    check.checked = !saved;
    check.disabled = saved;
    check.dataset.focusKey = `import:${item.code}`;
    check.addEventListener('change', () => {
      if (check.checked) importPlan.picked.add(item.code);
      else importPlan.picked.delete(item.code);
      renderImportResult();
      refocus(`import:${item.code}`);
    });
    const label = el('label', 'shelf-check');
    label.append(check, document.createTextNode(`${item.code} ${item.name}`));
    li.append(label);
    if (saved) li.append(badge('已在书架', 'muted'));
    else if (course && course.has_resources === false) li.append(badge('暂未收录资料', 'warn'));
    rows.push(li);
  }
  ambiguous.forEach((item, index) => {
    const li = el('li', 'shelf-row');
    li.append(
      el(
        'span',
        'shelf-row-main',
        `第 ${item.line} 行「${[item.token, item.name].filter(Boolean).join(' ')}」需要选择：`,
      ),
    );
    const label = el('label', 'shelf-field shelf-field-inline', '对应课程 ');
    const select = el('select');
    select.dataset.focusKey = `import:ambiguous:${index}`;
    select.append(new Option('请选择', ''));
    for (const option of item.options)
      select.append(new Option(`${option.code} ${option.name}`, option.code));
    select.value = importPlan.choices.get(index) ?? '';
    select.addEventListener('change', () => {
      if (select.value) importPlan.choices.set(index, select.value);
      else importPlan.choices.delete(index);
      renderImportResult();
      refocus(`import:ambiguous:${index}`);
    });
    label.append(select);
    li.append(label);
    rows.push(li);
  });
  for (const item of unknown) {
    const li = el('li', 'shelf-row');
    li.append(
      el(
        'span',
        'shelf-row-main',
        `第 ${item.line} 行「${[item.token, item.name].filter(Boolean).join(' ')}」`,
      ),
      badge('目录里没有这门课，未导入', 'bad'),
    );
    rows.push(li);
  }
  for (const item of duplicates) {
    const li = el('li', 'shelf-row');
    li.append(
      el(
        'span',
        'shelf-row-main',
        `第 ${item.line} 行「${[item.token, item.name].filter(Boolean).join(' ')}」`,
      ),
      badge(`与前面的 ${item.code} 是同一门课，只算一次`, 'muted'),
    );
    rows.push(li);
  }
  const count = importSelection().length;
  const tools = el('div', 'shelf-tools');
  tools.append(
    button(`导入 ${count} 门`, 'import:confirm', runImport, {
      className: 'primary',
      disabled: count === 0,
    }),
    button('取消', 'import:cancel', () => {
      importPlan = null;
      renderImportResult();
    }),
  );
  box.replaceChildren(listOf(rows), tools);
}

function previewImport() {
  const box = $('shelf-import-result');
  if (!catalog.ready) {
    importPlan = null;
    box.replaceChildren(hint('课程目录还没加载，暂时无法预览；本机记录仍可正常管理。'));
    return;
  }
  const entries = shelf.parseImportText($('shelf-import-text').value);
  if (entries.length === 0) {
    importPlan = null;
    box.replaceChildren(hint('没有识别到课号或课名。'));
    return;
  }
  const result = shelf.resolveImports(entries, catalog.list);
  importPlan = {
    ...result,
    picked: new Set(result.resolved.map((item) => item.code)),
    choices: new Map(),
  };
  renderImportResult();
}

function runImport() {
  const group = $('shelf-import-group').value.trim();
  let added = 0;
  let existing = 0;
  let ungrouped = 0;
  for (const code of importSelection()) {
    if (shelf.isCourseSaved(code)) {
      existing += 1;
      continue;
    }
    if (!shelf.addCourse(code)) continue;
    added += 1;
    if (group && !shelf.setCourseGroup(code, group)) ungrouped += 1;
  }
  importPlan = null;
  renderImportResult();
  $('shelf-import-text').value = '';
  say(
    `已导入 ${added} 门课程` +
      (existing ? `，${existing} 门已在书架` : '') +
      (ungrouped ? `；${ungrouped} 门因分组已满留在「${shelf.DEFAULT_GROUP}」` : '') +
      '。',
  );
}

/* ------------------------------ 备份 ------------------------------ */

function backupObject() {
  const names = Object.fromEntries(catalog.list.map((course) => [course.code, course.name]));
  const backup = shelf.exportBackup({
    courseNames: names,
    includeNotes: $('shelf-export-notes').checked,
  });
  const note = $('shelf-export-note').value.trim();
  if (note) backup.note = note;
  return backup;
}

function backupText() {
  return `${JSON.stringify(backupObject(), null, 2)}\n`;
}

function applyBackup(merge) {
  const result = shelf.importBackup(stagedBackup, { merge });
  if (!result.ok) {
    say(result.errors.join(' '));
    return;
  }
  stagedBackup = null;
  $('shelf-backup-result').replaceChildren();
  $('shelf-backup-text').value = '';
  $('shelf-backup-file').value = '';
  $('shelf-backup-file-name').textContent = '';
  const { courses, resources, notes } = result.summary;
  say(
    `已${merge ? '合并' : '覆盖'}导入：现有 ${courses} 门课程、${resources} 条资料、${notes} 条笔记。`,
  );
}

function stageBackup(text) {
  const box = $('shelf-backup-result');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    stagedBackup = null;
    box.replaceChildren(hint('内容不是有效的 JSON。'));
    return;
  }
  const checked = shelf.validateBackup(parsed);
  if (!checked.ok) {
    stagedBackup = null;
    box.replaceChildren(hint(checked.errors.join(' ')));
    return;
  }
  stagedBackup = parsed;
  const parts = checked.parts;
  const lines = [
    `备份含 ${parts.courses.order.length} 门课程、${Object.keys(parts.resources).length} 条资料、` +
      `${Object.keys(parts.progress).length} 条进度、${Object.keys(parts.notes).length} 条笔记。`,
  ];
  if (typeof parsed.note === 'string' && parsed.note) lines.push(`备注：${parsed.note}`);
  if (parsed.exported_at) lines.push(`导出时间：${parsed.exported_at}`);
  const tools = el('div', 'shelf-tools');
  tools.append(
    button('合并导入', 'backup:merge', () => applyBackup(true), {
      title: '合并导入：与本机记录取并集，笔记、进度和搜索词以备份为准',
    }),
    button(
      '覆盖导入',
      'backup:replace',
      async () => {
        const ok = await confirmAction(
          '覆盖会用备份替换本机现有的全部书架内容（课程、资料、进度、笔记、搜索词和历史开关），无法撤销。',
          '覆盖',
        );
        if (ok) applyBackup(false);
      },
      { title: '覆盖导入：用备份整体替换本机书架' },
    ),
  );
  box.replaceChildren(hint(lines.join(' ')), tools);
}

/* ------------------------------ 历史与隐私 ------------------------------ */

function renderPrivacy() {
  $('shelf-history-toggle').checked = shelf.historyEnabled();
  const searches = shelf.recentSearches();
  const visits = shelf.courseVisits().slice(0, 30);
  const body = $('shelf-history-body');
  const children = [el('h3', null, '最近搜索')];
  children.push(
    searches.length
      ? listOf(
          searches.map((query) => {
            const li = el('li', 'shelf-row shelf-row-inline');
            li.append(
              el('span', 'shelf-row-main', query),
              button(
                '删除',
                `privacy:search:${query}`,
                () => {
                  if (store.removeSearch(query)) say(`已删除搜索词「${query}」。`);
                },
                { title: `删除搜索词「${query}」` },
              ),
            );
            return li;
          }),
        )
      : hint('还没有搜索记录。'),
  );
  children.push(
    button('清空搜索记录', 'privacy:clear-searches', () => shelf.clearSearches(), {
      disabled: searches.length === 0,
    }),
  );
  children.push(el('h3', null, '课程访问'));
  if (visits.length) {
    children.push(
      listOf(
        visits.map((visit) => {
          const li = el('li', 'shelf-row');
          li.append(
            courseLink(visit.code, catalog.courses.get(visit.code)?.name),
            el('span', 'shelf-meta', `${visit.count} 次`),
          );
          return li;
        }),
      ),
    );
  } else {
    children.push(
      hint(shelf.historyEnabled() ? '还没有访问记录。' : '历史记录已关闭，不再记录搜索词和访问。'),
    );
  }
  children.push(
    button('清空访问记录', 'privacy:clear-visits', () => shelf.clearVisits(), {
      disabled: visits.length === 0,
    }),
  );
  body.replaceChildren(...children);

  const state = shelf.readState();
  const usage = shelf.storageUsage();
  $('shelf-storage-summary').textContent =
    `本机现有 ${state.courses.order.length} 门课程、${Object.keys(state.resources).length} 条资料、` +
    `${Object.keys(state.progress).length} 条进度、${Object.keys(state.notes).length} 条笔记；` +
    `书架数据占 ${usage.entries} 个存储项、约 ${Math.max(1, Math.round(usage.chars / 1024))} KB。`;
}

/**
 * 注销本站的离线缓存：先让 Service Worker 停用并注销，再只删除缓存名以本站路径开头的缓存，
 * 其它网站、其它应用（含同源下别的路径）的缓存一律不动。缓存接口不可用时返回 false。
 */
async function dropOfflineCaches() {
  const scope = new URL('./', location.href);
  let available = false;
  try {
    available = 'serviceWorker' in navigator && 'caches' in window;
  } catch {
    return false;
  }
  if (!available) return false;
  try {
    const registration = await navigator.serviceWorker.getRegistration(scope.href);
    if (registration?.scope === scope.href) {
      for (const worker of [registration.active, registration.waiting, registration.installing]) {
        worker?.postMessage('disable');
      }
      await registration.unregister();
    }
    for (const name of store.ownOfflineCacheNames(await caches.keys(), scope.pathname)) {
      await caches.delete(name);
    }
    return true;
  } catch {
    return false;
  }
}

async function clearEverything() {
  try {
    for (const storage of [localStorage, sessionStorage]) {
      for (const key of Object.keys(storage)) {
        if (key.startsWith('ustc-course-nav.')) storage.removeItem(key);
      }
    }
  } catch {
    // 存储不可用时直接刷新。
  }
  // Service Worker 被注销后，当前页面仍由它控制：先让它停用再刷新，避免重新写出缓存。
  await dropOfflineCaches();
  location.reload();
}

/* ------------------------------ 重绘与启动 ------------------------------ */

function render() {
  renderQueued = false;
  if (document.activeElement?.tagName === 'TEXTAREA') {
    // 正在输入笔记：等离开输入框再重绘，避免打断输入。
    renderPending = true;
    return;
  }
  renderPending = false;
  const focusKey = document.activeElement?.dataset?.focusKey ?? null;
  renderCourses();
  renderResources();
  renderReview();
  renderPrivacy();
  refocus(focusKey);
}

function requestRender() {
  if (renderQueued) return;
  renderQueued = true;
  window.setTimeout(render, 0);
}

function onShelfChange(event) {
  const { reason, key } = event.detail ?? {};
  if (reason === 'note') return;
  if (key === shelf.KEYS.courses) hydrate().then(requestRender);
  requestRender();
}

function onStorage(event) {
  if (
    event.key === null ||
    event.key.startsWith(shelf.STORAGE_PREFIX) ||
    event.key === shelf.KEYS.visits
  ) {
    requestRender();
  }
}

function wireControls() {
  $('shelf-import-preview').addEventListener('click', previewImport);
  $('shelf-export-download').addEventListener('click', () => {
    download(`yexi-bookshelf-${today()}.json`, backupText(), 'application/json');
    say('已下载备份文件。');
  });
  $('shelf-export-copy').addEventListener('click', () =>
    copyText(backupText(), '已复制备份 JSON。'),
  );
  $('shelf-share-copy').addEventListener('click', () =>
    copyText(shelf.shareText(), '已复制纯课号。'),
  );
  $('shelf-backup-check').addEventListener('click', () =>
    stageBackup($('shelf-backup-text').value),
  );
  $('shelf-backup-file').addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    $('shelf-backup-file-name').textContent = file
      ? `已选择：${file.name}（${Math.max(1, Math.round(file.size / 1024))} KB）`
      : '';
    if (file) stageBackup(await file.text());
  });
  $('shelf-history-toggle').addEventListener('change', (event) => {
    const enabled = event.target.checked;
    shelf.setHistoryEnabled(enabled);
    say(enabled ? '已开启历史记录。' : '已关闭历史记录，并清空了已有的访问记录。');
  });
  $('shelf-clear-shelf').addEventListener('click', async () => {
    const ok = await confirmAction(
      '清空书架会删除本机保存的全部课程收藏、资料收藏、学习进度、笔记、分组、搜索记录和更新提醒的已读记录，无法撤销；建议先导出备份。',
      '清空书架',
    );
    if (ok) {
      shelf.clearAll();
      say('已清空书架。');
    }
  });
  $('shelf-clear-all').addEventListener('click', async () => {
    const ok = await confirmAction(
      '清除本站全部本地记录会删除书架、历史、主题、显示模式和筛选偏好，并注销本站的离线缓存（只影响本站，不影响其它网站和应用），无法撤销；页面随后重新加载。',
      '全部清除',
    );
    if (ok) await clearEverything();
  });
}

async function init() {
  shelf.connect();
  const params = new URLSearchParams(location.search);
  for (const key of Object.keys(filters)) filters[key] = params.get(key) ?? '';
  wireControls();
  window.addEventListener('ustc-shelf-change', onShelfChange);
  window.addEventListener('storage', onStorage);
  document.addEventListener('focusout', () => {
    if (!renderPending) return;
    window.setTimeout(() => {
      if (document.activeElement?.tagName !== 'TEXTAREA') render();
    }, 0);
  });
  render();
  await loadCatalog();
}

init();

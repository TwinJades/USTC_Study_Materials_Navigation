/**
 * 个人书架（site/assets/shelf*.mjs）的单元测试：本地记录、批量导入、备份、复习清单与控件。
 * 只用内存存储与最小 DOM 替身，不读正式数据、不起服务。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => void data.set(key, String(value)),
    removeItem: (key) => void data.delete(key),
    key: (index) => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    },
    dump: () => Object.fromEntries(data),
  };
}

function fakeDocument() {
  return {
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        className: '',
        textContent: '',
        type: '',
        title: '',
        value: '',
        disabled: false,
        isConnected: true,
        dataset: {},
        attributes: {},
        children: [],
        listeners: {},
        setAttribute(name, value) {
          this.attributes[name] = String(value);
        },
        getAttribute(name) {
          return this.attributes[name] ?? null;
        },
        append(...nodes) {
          this.children.push(...nodes);
        },
        addEventListener(type, handler) {
          (this.listeners[type] ??= []).push(handler);
        },
        fire(type) {
          for (const handler of this.listeners[type] ?? []) handler({ type, target: this });
        },
      };
    },
  };
}

test('import shelf.mjs 不触碰存储、DOM 与 window', async () => {
  const touched = [];
  for (const name of ['localStorage', 'document', 'window']) {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      get() {
        touched.push(name);
        throw new Error(`${name} 不应在 import 时访问`);
      },
    });
  }
  const shelf = await import('../site/assets/shelf.mjs');
  assert.deepEqual(touched, []);
  assert.equal(typeof shelf.courseButton, 'function');
  assert.equal(typeof shelf.pinnedCodes, 'function');
  for (const name of ['localStorage', 'document', 'window']) delete globalThis[name];
});

const shelf = await import('../site/assets/shelf.mjs');
const store = await import('../site/assets/shelf-store.mjs');
const review = await import('../site/assets/shelf-review.mjs');

function fresh() {
  const storage = memoryStorage();
  shelf.useStorage(storage);
  return storage;
}

test('课程收藏、固定与顺序', () => {
  fresh();
  assert.deepEqual(shelf.pinnedCodes(), []);
  shelf.addCourse('001670f');
  shelf.addCourse('PHYS1008B+');
  shelf.addCourse('MATH1001', { pinned: true });
  assert.deepEqual(shelf.pinnedCodes(), ['MATH1001', '001670f', 'PHYS1008B+']);
  assert.equal(shelf.isCourseSaved('phys1008b+'), true);
  assert.equal(shelf.isCourseSaved('MATH9999'), false);

  shelf.setCoursePinned('PHYS1008B+', true);
  assert.deepEqual(
    shelf.pinnedCodes(),
    ['PHYS1008B+', 'MATH1001', '001670f'],
    '固定课程之间保持书架顺序',
  );
  shelf.moveCourse('001670f', 0);
  assert.deepEqual(
    shelf.courseList().map((entry) => entry.code),
    ['001670f', 'PHYS1008B+', 'MATH1001'],
  );

  shelf.reorderCourses(['MATH1001', 'NOPE', 'PHYS1008B+']);
  assert.deepEqual(
    shelf.courseList().map((entry) => entry.code),
    ['MATH1001', 'PHYS1008B+', '001670f'],
  );

  shelf.removeCourse('MATH1001');
  assert.deepEqual(
    shelf.courseList().map((entry) => entry.code),
    ['PHYS1008B+', '001670f'],
  );
});

test('学期分组：新建、归组、重命名、删除与上限', () => {
  fresh();
  assert.equal(shelf.addGroup('2026 春'), true);
  assert.equal(shelf.addGroup('2026 春'), false);
  assert.equal(shelf.addGroup('  '), false);
  shelf.addCourse('MATH1001');
  shelf.addCourse('MATH1002');
  assert.equal(shelf.setCourseGroup('MATH1001', '2026 春'), true);
  assert.equal(shelf.setCourseGroup('MATH1002', '2025 秋'), true, '不存在的分组自动新建');
  assert.deepEqual(shelf.readState().courses.groups, ['2026 春', '2025 秋']);

  assert.equal(shelf.renameGroup('2026 春', '2026 秋'), true);
  assert.equal(shelf.courseList().find((entry) => entry.code === 'MATH1001').group, '2026 秋');
  assert.equal(shelf.renameGroup('2026 秋', '2025 秋'), false, '不能并入已有分组');

  shelf.moveGroup('2025 秋', 0);
  assert.deepEqual(shelf.readState().courses.groups, ['2025 秋', '2026 秋']);
  shelf.removeGroup('2025 秋');
  assert.equal(
    shelf.courseList().find((entry) => entry.code === 'MATH1002').group,
    shelf.DEFAULT_GROUP,
  );

  for (let index = 0; index < shelf.MAX_GROUPS + 3; index += 1) shelf.addGroup(`分组${index}`);
  assert.equal(shelf.readState().courses.groups.length, shelf.MAX_GROUPS);
});

test('资料收藏、进度与笔记', () => {
  fresh();
  const resource = {
    id: 'mp-uexam-001046-2023-final',
    title: '数值分析 2023 期末',
    type: 'exams',
    coverage: { years: [2023] },
  };
  assert.equal(shelf.progressOf(resource.id), 'todo');
  shelf.addResource(resource.id, '001046');
  assert.equal(shelf.addResource(resource.id, '001046'), false);
  assert.deepEqual(shelf.savedResourceIds('001046'), [resource.id]);
  assert.deepEqual(shelf.savedResourceIds('MATH1001'), []);

  shelf.setProgress(resource.id, 'done');
  assert.equal(shelf.progressOf(resource.id), 'done');
  shelf.setProgress(resource.id, 'todo');
  assert.equal(shelf.progressOf(resource.id), 'todo');
  assert.deepEqual(shelf.progressCounts([resource.id, 'other-id']), {
    todo: 2,
    done: 0,
    corrected: 0,
    redo: 0,
  });

  shelf.addCourse('001046');
  shelf.setNote('001046', '  重点：插值与拟合  ');
  assert.equal(shelf.noteOf('001046'), '重点：插值与拟合');
  shelf.removeCourse('001046');
  assert.equal(shelf.noteOf('001046'), '', '取消收藏课程时清掉笔记');
  assert.equal(shelf.isResourceSaved(resource.id), true, '资料收藏与课程收藏相互独立');

  shelf.removeResource(resource.id);
  assert.equal(shelf.isResourceSaved(resource.id), false);
});

test('最近搜索：去重、置顶、上限与清空', () => {
  fresh();
  shelf.rememberSearch('  数值分析  ');
  shelf.rememberSearch('复变函数');
  shelf.rememberSearch('数值分析');
  assert.deepEqual(shelf.recentSearches(), ['数值分析', '复变函数']);
  for (let index = 0; index < 15; index += 1) shelf.rememberSearch(`课${index}`);
  assert.equal(shelf.recentSearches().length, shelf.MAX_SEARCHES);
  assert.equal(shelf.rememberSearch('   '), false);
  shelf.clearSearches();
  assert.deepEqual(shelf.recentSearches(), []);
});

test('历史开关：关闭后清空访问记录，重新打开后默认记录', () => {
  const storage = memoryStorage({ [shelf.KEYS.visits]: JSON.stringify({ MATH1001: 3 }) });
  shelf.useStorage(storage);
  assert.equal(shelf.historyEnabled(), true);
  assert.deepEqual(shelf.courseVisits(), [{ code: 'MATH1001', count: 3 }]);

  assert.equal(shelf.setHistoryEnabled(false), true);
  assert.equal(shelf.historyEnabled(), false);
  assert.deepEqual(shelf.courseVisits(), []);
  assert.equal(storage.getItem(shelf.KEYS.visits), null);

  assert.equal(shelf.setHistoryEnabled(true), true);
  assert.equal(shelf.setHistoryEnabled(true), false, '重复设置不产生写入');
});

test('损坏或被篡改的存储不影响读取', () => {
  shelf.useStorage(
    memoryStorage({
      [shelf.KEYS.courses]: '{oops',
      [shelf.KEYS.progress]: JSON.stringify({
        'bad id!': { status: 'done' },
        'ok-id': { status: 'nope' },
        'good-id': 'corrected',
      }),
      [shelf.KEYS.resources]: JSON.stringify({
        'good-id': { course: 'MATH1001' },
        'no-course': { course: '??' },
      }),
      [shelf.KEYS.notes]: JSON.stringify({ MATH1001: { text: 'x'.repeat(5000) } }),
    }),
  );
  assert.deepEqual(shelf.courseList(), []);
  assert.equal(shelf.progressOf('good-id'), 'corrected');
  assert.equal(shelf.progressOf('ok-id'), 'todo');
  assert.equal(shelf.progressOf('bad id!'), 'todo');
  assert.deepEqual(shelf.savedResourceIds(), ['good-id']);
  assert.equal(shelf.noteOf('MATH1001').length, shelf.MAX_NOTE_LENGTH);
});

test('存储不可用时静默降级为本次会话内的内存记录', () => {
  shelf.useStorage({
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('quota');
    },
    removeItem() {},
    key: () => null,
    length: 0,
  });
  assert.equal(shelf.addCourse('MATH1001'), false);
  assert.deepEqual(shelf.courseList(), []);
  fresh();
});

test('批量导入解析：课号、课名、混合写法与分隔符', () => {
  const entries = shelf.parseImportText(
    [
      '001046 数值分析',
      '数值分析(A1) MATH1001',
      '001065, 001101；001122、001139',
      '量子物理',
      '动手学 AI：人工智能通识与实践',
      'phys1008b+',
      '',
    ].join('\n'),
  );
  assert.deepEqual(
    entries.map((entry) => [entry.token, entry.name]),
    [
      ['001046', '数值分析'],
      ['MATH1001', '数值分析(A1)'],
      ['001065', ''],
      ['001101', ''],
      ['001122', ''],
      ['001139', ''],
      ['', '量子物理'],
      ['', '动手学 AI：人工智能通识与实践'],
      ['PHYS1008B+', ''],
    ],
  );
  assert.equal(entries.at(-1).line, 6);
  assert.deepEqual(
    shelf
      .parseImportText('001101：常微分方程\nphys1008b+：大学物理')
      .map((entry) => [entry.token, entry.name]),
    [
      ['001101', '常微分方程'],
      ['PHYS1008B+', '大学物理'],
    ],
  );
});

test('批量导入消歧：同名课程、课号与课名冲突、重复与未知', () => {
  const catalog = [
    { code: 'PHYS2001', name: '量子物理' },
    { code: 'PHYS2002', name: '量子物理' },
    { code: 'MATH1001', name: '数学分析(A1)', names: ['数学分析A1'] },
    { code: 'MATH1002', name: '数学分析(A2)' },
  ];
  const result = shelf.resolveImports(
    shelf.parseImportText(
      [
        '量子物理',
        'MATH1002 数学分析(A1)',
        'MATH1001',
        '数学分析A1',
        'MATH9999 量子物理',
        '不存在的课',
      ].join('\n'),
    ),
    catalog,
  );
  assert.deepEqual(result.resolved, [
    { line: 3, token: 'MATH1001', code: 'MATH1001', name: '数学分析(A1)' },
  ]);
  assert.deepEqual(result.duplicates, [
    { line: 4, token: '', code: 'MATH1001', name: '数学分析(A1)' },
  ]);
  assert.deepEqual(
    result.ambiguous.map((item) => item.options.map((option) => option.code)),
    [
      ['PHYS2001', 'PHYS2002'],
      ['MATH1002', 'MATH1001'],
      ['PHYS2001', 'PHYS2002'],
    ],
  );
  assert.deepEqual(
    result.ambiguous.map((item) => [item.token, item.name]),
    [
      ['', '量子物理'],
      ['MATH1002', '数学分析(A1)'],
      ['MATH9999', '量子物理'],
    ],
  );
  assert.deepEqual(
    result.unknown.map((item) => item.token || item.name),
    ['不存在的课'],
  );
});

test('备份校验：拒绝非本应用文件、版本不符与非法课号', () => {
  fresh();
  for (const input of [
    null,
    'text',
    { app: 'other', kind: 'shelf-backup', version: 1, courses: [] },
    { app: 'yexi-bookshelf', kind: 'shelf-backup', version: 99, courses: [] },
    { app: 'yexi-bookshelf', kind: 'shelf-backup', version: 1 },
    { app: 'yexi-bookshelf', kind: 'shelf-backup', version: 1, courses: [{ code: '不是课号' }] },
  ]) {
    const checked = shelf.validateBackup(input);
    assert.equal(checked.ok, false);
    assert.ok(checked.errors.length > 0);
    assert.equal(checked.parts, null);
  }
  assert.deepEqual(shelf.readState().courses.order, [], '校验失败不写存储');
});

test('备份导入：覆盖与合并，可选备注', () => {
  fresh();
  shelf.addCourse('MATH1001');
  shelf.addCourse('MATH1002', { pinned: true });
  shelf.setNote('MATH1001', '本机笔记');
  shelf.setProgress('r-local', 'done');
  const backup = shelf.exportBackup({
    courseNames: { MATH1001: '数学分析(A1)' },
    includeNotes: true,
  });
  assert.equal(backup.app, 'yexi-bookshelf');
  assert.equal(backup.version, shelf.SHELF_VERSION);
  assert.deepEqual(
    backup.courses.map((course) => course.code),
    ['MATH1001', 'MATH1002'],
  );
  assert.equal(backup.courses[0].name, '数学分析(A1)');
  assert.equal(backup.notes.MATH1001.text, '本机笔记');
  assert.deepEqual(JSON.parse(JSON.stringify(backup)), backup, '备份可直接 JSON 序列化');

  const other = structuredClone(backup);
  other.courses = [
    { code: 'PHYS1001', name: '力学', group: '2026 秋', pinned: false, added: backup.exported_at },
  ];
  other.resources = { 'r-remote': { course: 'PHYS1001', added: backup.exported_at } };
  other.progress = { 'r-remote': { status: 'redo', updated: backup.exported_at } };
  other.notes = { PHYS1001: { text: '备份笔记', updated: backup.exported_at } };

  const merged = shelf.importBackup(other, { merge: true });
  assert.equal(merged.ok, true);
  assert.equal(merged.summary.merged, true);
  assert.deepEqual(shelf.pinnedCodes(), ['MATH1002', 'MATH1001', 'PHYS1001']);
  assert.equal(shelf.noteOf('MATH1001'), '本机笔记');
  assert.equal(shelf.noteOf('PHYS1001'), '备份笔记');
  assert.equal(shelf.progressOf('r-local'), 'done');
  assert.equal(shelf.progressOf('r-remote'), 'redo');
  assert.deepEqual(shelf.readState().courses.groups, ['2026 秋']);

  const replaced = shelf.importBackup(other);
  assert.equal(replaced.ok, true);
  assert.deepEqual(shelf.pinnedCodes(), ['PHYS1001']);
  assert.equal(shelf.noteOf('MATH1001'), '');
  assert.equal(shelf.progressOf('r-local'), 'todo');
  assert.equal(shelf.isResourceSaved('r-remote'), true);
});

test('备份导出可不含笔记', () => {
  fresh();
  shelf.addCourse('MATH1001');
  shelf.setNote('MATH1001', '私密');
  const backup = shelf.exportBackup({ includeNotes: false });
  assert.equal(backup.include_notes, false);
  assert.equal('notes' in backup, false);
  shelf.importBackup(backup);
  assert.equal(shelf.noteOf('MATH1001'), '');
});

test('分享文本是纯课号，固定课程在前', () => {
  fresh();
  shelf.addCourse('MATH1001');
  shelf.addCourse('MATH1002');
  shelf.addCourse('PHYS1001', { pinned: true });
  assert.equal(shelf.shareText(), 'PHYS1001\nMATH1001\nMATH1002');
});

test('已读快照与更新比较', () => {
  fresh();
  shelf.addResource('r1', 'MATH1001');
  shelf.addResource('r2', 'MATH1001');
  shelf.rememberSeen('r1', { title: '2023 期末', type: 'exams', coverage: { years: [2023] } });
  shelf.rememberSeen('r2', { title: '2024 期末', type: 'exams', coverage: { years: [2024] } });
  const index = {
    r1: { title: '2023 期末（修订）', type: 'exams', coverage: { years: [2023] } },
    r3: { title: '新增资料', type: 'exams', coverage: { years: [2025] } },
  };
  const diff = shelf.compareSeen(index, 'MATH1001');
  assert.deepEqual(diff.changed, [
    { id: 'r1', title: '2023 期末（修订）', course: 'MATH1001', fields: ['标题'] },
  ]);
  assert.deepEqual(diff.gone, [{ id: 'r2', title: '2024 期末', course: 'MATH1001' }]);

  shelf.rememberSeen('r1', index.r1);
  assert.deepEqual(shelf.compareSeen(index).changed, []);
});

test('最近搜索：删除单条只去掉这一条', () => {
  fresh();
  shelf.rememberSearch('数值分析');
  shelf.rememberSearch('复变函数');
  shelf.rememberSearch('量子物理');
  assert.equal(store.removeSearch('  复变函数 '), true, '按规范化后的词匹配');
  assert.deepEqual(shelf.recentSearches(), ['量子物理', '数值分析']);
  assert.equal(store.removeSearch('复变函数'), false, '已经删掉的词不写存储');
  assert.equal(store.removeSearch('   '), false);
  assert.equal(store.removeSearch('不存在的词'), false);
  assert.deepEqual(shelf.recentSearches(), ['量子物理', '数值分析']);
});

test('更新比较：新增解答与新增免登录入口', () => {
  fresh();
  const paper = ({ locations, ...coverage }) => ({
    title: '2023 期末',
    type: 'exams',
    locations,
    coverage: { years: [2023], ...coverage },
  });
  for (const id of ['r1', 'r2', 'r3', 'r4']) shelf.addResource(id, 'MATH1001');
  shelf.rememberSeen(
    'r1',
    paper({ has_solutions: false, locations: [{ role: 'paper', access: 'login' }] }),
  );
  shelf.rememberSeen('r2', paper({ locations: [{ role: 'paper', access: 'login' }] }));
  shelf.rememberSeen('r3', paper({ has_solutions: false }));
  shelf.rememberSeen(
    'r4',
    paper({ has_solutions: false, locations: [{ role: 'paper', access: 'login' }] }),
  );

  const index = {
    r1: paper({
      has_solutions: true,
      locations: [
        { role: 'paper', access: 'login' },
        { role: 'solution', access: 'public' },
      ],
    }),
    r2: paper({ locations: [{ role: 'paper', access: 'public' }] }),
    r3: paper({ has_solutions: true, locations: [{ role: 'paper', access: 'public' }] }),
    r4: paper({ locations: [{ role: 'paper', access: 'login' }] }),
  };
  assert.deepEqual(
    shelf.compareSeen(index, 'MATH1001').changed.map((item) => [item.id, item.fields]),
    [
      ['r1', ['解答']],
      ['r2', ['免登录入口']],
      ['r3', ['解答']],
    ],
    '只有原来记着需登录的才报新增免登录入口；只有原来记着没有解答的才报新增解答',
  );

  for (const id of ['r1', 'r2', 'r3', 'r4']) shelf.rememberSeen(id, index[id]);
  assert.deepEqual(shelf.compareSeen(index).changed, []);
});

test('更新比较：旧快照缺解答与访问要求时不误报', () => {
  shelf.useStorage(
    memoryStorage({
      [shelf.KEYS.resources]: JSON.stringify({ r1: { course: 'MATH1001' } }),
      [shelf.KEYS.seen]: JSON.stringify({ r1: { title: '2023 期末', type: 'exams', year: 2023 } }),
    }),
  );
  const index = {
    r1: {
      title: '2023 期末',
      type: 'exams',
      coverage: { years: [2023], has_solutions: true },
      locations: [{ role: 'paper', access: 'public' }],
    },
  };
  assert.deepEqual(shelf.compareSeen(index, 'MATH1001').changed, []);
});

test('课程资料基线：首次只建基线，之后报新增，确认后不再提醒', () => {
  const storage = fresh();
  shelf.addCourse('MATH1001');
  assert.equal(store.seedCourseSeen('MATH1001', ['a', 'b']), true);
  assert.equal(store.seedCourseSeen('MATH1001', ['a', 'b', 'c']), false, '已有基线不被覆盖');
  assert.deepEqual(store.newResourceIds(['a', 'b'], ['a', 'b', 'c']), ['c']);
  assert.deepEqual(store.newResourceIds(undefined, ['a']), [], '没有基线的课程不提醒');
  assert.deepEqual(store.newResourceIds(['a', 'b'], ['a', 'b']), []);

  assert.equal(store.markCourseSeen('MATH1001', ['a', 'b', 'c']), true);
  assert.equal(store.markCourseSeen('MATH1001', ['a', 'b', 'c']), false, '清单没变不写存储');
  assert.deepEqual(
    store.newResourceIds(shelf.readState().courseSeen.MATH1001, ['a', 'b', 'c']),
    [],
  );
  assert.deepEqual(store.newResourceIds(['a', 'b', 'c'], ['a']), [], '已下架的资料不提醒');

  shelf.clearAll();
  assert.equal(storage.getItem(shelf.KEYS.courseSeen), null, '清空书架时一并清掉基线');
});

test('离线缓存名：只认本站路径下的缓存', () => {
  const names = [
    'yexi-/-v1',
    'yexi-/bookshelf/-v2',
    'yexi-/other-app/-v1',
    'workbox-precache',
    'yexi-bookshelf',
  ];
  assert.deepEqual(store.ownOfflineCacheNames(names, '/'), ['yexi-/-v1']);
  assert.deepEqual(store.ownOfflineCacheNames(names, '/bookshelf/'), ['yexi-/bookshelf/-v2']);
  assert.deepEqual(store.ownOfflineCacheNames(names, 'bookshelf'), [], '路径不可用时不删');
  assert.deepEqual(store.ownOfflineCacheNames(undefined, '/'), []);
});

test('清空全部书架记录', () => {
  const storage = fresh();
  shelf.addCourse('MATH1001');
  shelf.setNote('MATH1001', '笔记');
  shelf.setProgress('r1', 'done');
  shelf.rememberSearch('复变');
  shelf.setHistoryEnabled(false);
  shelf.addResource('r1', 'MATH1001');
  assert.ok(shelf.storageUsage().entries > 0);

  shelf.clearAll();
  assert.equal(storage.length, 0);
  assert.equal(shelf.historyEnabled(), true);
  assert.deepEqual(shelf.pinnedCodes(), []);
  assert.equal(shelf.progressOf('r1'), 'todo');
});

test('收藏按钮：创建即有文字，点击切换收藏', () => {
  fresh();
  globalThis.document = fakeDocument();
  globalThis.window = { addEventListener() {}, dispatchEvent() {} };
  const button = shelf.courseButton({ code: 'MATH1001', name: '数学分析(A1)' });
  assert.equal(button.tagName, 'BUTTON');
  assert.equal(button.type, 'button');
  assert.equal(button.textContent, '收藏');
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  assert.match(button.getAttribute('aria-label'), /^收藏：MATH1001 数学分析\(A1\)$/u);

  button.fire('click');
  assert.equal(button.textContent, '已收藏');
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(shelf.pinnedCodes(), ['MATH1001']);

  const twin = shelf.courseButton({ code: 'MATH1001' });
  assert.equal(twin.textContent, '已收藏', '同一页面的另一个按钮同步');
  button.fire('click');
  assert.equal(button.textContent, '收藏');
  assert.equal(twin.textContent, '收藏');
  assert.deepEqual(shelf.pinnedCodes(), []);

  assert.equal(shelf.courseButton({ code: '不是课号' }).disabled, true);
});

test('资料收藏按钮与进度控件', () => {
  fresh();
  globalThis.document = fakeDocument();
  globalThis.window = { addEventListener() {}, dispatchEvent() {} };
  const course = { code: '001046', name: '数值分析' };
  const resource = {
    id: 'mp-uexam-001046-2023',
    title: '数值分析 2023 期末',
    type: 'exams',
    coverage: { years: [2023] },
  };
  const save = shelf.resourceButton(course, resource);
  assert.equal(save.textContent, '收藏');
  save.fire('click');
  assert.equal(save.textContent, '已收藏');
  assert.equal(shelf.isResourceSaved(resource.id), true);
  assert.equal(shelf.readState().seen[resource.id].title, '数值分析 2023 期末');
  save.fire('click');
  assert.equal(shelf.isResourceSaved(resource.id), false);

  const select = shelf.progressControl(resource);
  assert.equal(select.tagName, 'SELECT');
  assert.equal(select.value, 'todo');
  assert.deepEqual(
    select.children.map((option) => option.value),
    ['todo', 'done', 'corrected', 'redo'],
  );
  select.value = 'corrected';
  select.fire('change');
  assert.equal(shelf.progressOf(resource.id), 'corrected');
  assert.equal(select.dataset.status, 'corrected');
  assert.equal(shelf.progressControl(resource).value, 'corrected', '新控件读取已有进度');

  assert.equal(shelf.resourceButton(course, { id: 'bad id!' }).disabled, true);
  assert.equal(shelf.progressControl({ id: 'bad id!' }).disabled, true);
  delete globalThis.document;
  delete globalThis.window;
});

test('写入后派发 ustc-shelf-change，带上存储键', () => {
  fresh();
  const events = [];
  globalThis.window = {
    addEventListener() {},
    dispatchEvent: (event) => events.push(event.detail),
  };
  shelf.connect();
  shelf.addCourse('MATH1001');
  shelf.setNote('MATH1001', '笔记');
  assert.deepEqual(events, [
    { reason: 'write', key: shelf.KEYS.courses },
    { reason: 'note', key: shelf.KEYS.notes },
  ]);
  delete globalThis.window;
});

/* ------------------------------ 复习清单 ------------------------------ */

const reviewItems = [
  {
    id: 'a',
    course: 'MATH1001',
    courseName: '数学分析(A1)',
    title: '2023 期末',
    yearKeys: ['2023'],
    yearsLabel: '2023 年',
    meta: ['期末', '含解答'],
    access: 'public',
    progress: 'done',
    href: 'course.html?code=MATH1001&rid=a',
    note: '已做完',
  },
  {
    id: 'b',
    course: 'MATH1001',
    courseName: '数学分析(A1)',
    title: '2024 期中',
    yearKeys: ['2024', '2024-2025'],
    yearsLabel: '2024 年',
    meta: ['期中'],
    access: 'login',
    progress: 'redo',
    href: 'course.html?code=MATH1001&rid=b',
  },
  {
    id: 'c',
    course: 'PHYS1001',
    courseName: '力学',
    title: '年份不明的试卷',
    yearKeys: [],
    yearsLabel: '年份待确认',
    meta: [],
    access: 'public',
    progress: 'todo',
    href: 'course.html?code=PHYS1001&rid=c',
  },
];

test('复习清单筛选项与筛选', () => {
  assert.deepEqual(review.yearOptions(reviewItems), [
    { value: '2024', label: '2024 年', count: 1 },
    { value: '2023', label: '2023 年', count: 1 },
    { value: '2024-2025', label: '2024—2025 学年', count: 1 },
    { value: 'unknown', label: '年份待确认', count: 1 },
  ]);
  assert.deepEqual(
    review.accessOptions(reviewItems).map((option) => option.value),
    ['public', 'login'],
  );
  assert.deepEqual(
    review.progressOptions(reviewItems).map((option) => [option.value, option.count]),
    [
      ['todo', 1],
      ['done', 1],
      ['corrected', 0],
      ['redo', 1],
    ],
  );
  assert.deepEqual(
    review.filterReviewItems(reviewItems, { year: '2024' }).map((item) => item.id),
    ['b'],
  );
  assert.deepEqual(
    review.filterReviewItems(reviewItems, { year: 'unknown' }).map((item) => item.id),
    ['c'],
  );
  assert.deepEqual(
    review
      .filterReviewItems(reviewItems, { access: 'public', progress: 'todo' })
      .map((item) => item.id),
    ['c'],
  );
  assert.equal(review.filterReviewItems(reviewItems).length, 3);
  assert.equal(review.doneCount(reviewItems), 1);
});

test('复习清单 Markdown：勾选框、筛选说明、分组与笔记', () => {
  const markdown = review.reviewMarkdown(reviewItems, {
    date: '2026-12-12',
    filters: ['年份 2024', '进度 需要重做'],
    base: 'https://example.org/shelf.html',
  });
  assert.equal(
    markdown,
    [
      '# 复习清单 · 也西书架',
      '',
      '- 导出日期：2026-12-12',
      '- 筛选：年份 2024 · 进度 需要重做',
      '- 共 3 条，已完成 1 条',
      '',
      '## MATH1001 数学分析(A1)',
      '',
      '- [x] [2023 期末](<https://example.org/course.html?code=MATH1001&rid=a>) — 2023 年 · 期末 · 含解答',
      '  - 笔记：已做完',
      '- [ ] [2024 期中](<https://example.org/course.html?code=MATH1001&rid=b>) — 2024 年 · 期中 · 需要重做',
      '',
      '## PHYS1001 力学',
      '',
      '- [ ] [年份不明的试卷](<https://example.org/course.html?code=PHYS1001&rid=c>) — 年份待确认',
      '',
    ].join('\n'),
  );
  assert.equal(review.reviewMarkdown(reviewItems, { notes: false }).includes('笔记'), false);
  assert.equal(review.reviewMarkdown([]), '# 复习清单 · 也西书架\n\n- 共 0 条，已完成 0 条\n');
});

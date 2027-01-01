import test from 'node:test';
import assert from 'node:assert/strict';

import {
  courseRank,
  filterResources,
  normalizeSearchScope,
  parseResourceQuery,
  resourceAnchorId,
  searchCourses,
  suggestCourses,
} from '../site/assets/course-search.mjs';
import { filterCourses } from '../site/assets/search.mjs';
import { COURSE_ALIASES } from '../site/assets/course-aliases.mjs';
import { buildPageData } from '../scripts/lib/page-data.mjs';

function course(code, name, extra = {}) {
  return { code, name, kind: 'common', tags: [], resources: [], has_resources: true, ...extra };
}

function baseFilters(overrides = {}) {
  return {
    q: '',
    kind: 'all',
    tags: [],
    type: 'all',
    year: 'all',
    status: 'all',
    ...overrides,
  };
}

test('课程拼音支持全拼、首字母、混拼与多音字，等级与加号不丢失', () => {
  const list = [
    course('MATH1001', '数学分析(A1)'),
    course('MATH1002', '数学分析(A2)'),
    course('MATH1006', '数学分析(B1)'),
    course('PHYS1008B+', '普通物理实验'),
    course('MUSC1001', '乐理基础'),
  ];
  const codes = (q) => searchCourses(list, baseFilters({ q })).map((c) => c.code);

  assert.ok(codes('shuxuefenxi').includes('MATH1001'));
  assert.ok(codes('sxf').includes('MATH1001'));
  assert.ok(codes('shuxuefx').includes('MATH1001'));
  assert.deepEqual(codes('sxfxb1'), ['MATH1006'], '数学分析B1 的首字母+等级只命中 B1');
  assert.ok(codes('yueli').includes('MUSC1001'), '乐 的第二读音 yue 参与匹配');
  assert.ok(codes('leli').includes('MUSC1001'), '乐 的第一读音 le 参与匹配');
  assert.equal(courseRank({ code: 'TEST1', name: '普通物理实验' }, 'wulishiyan'), 5);
});

test('拼音 ü 与 v 输入法习惯互通，且简称仍只有 course-aliases 一张表', () => {
  const list = [
    course('STAT2002', '概率论与数理统计'),
    course('017048', '概率论'),
    course('210002', '操作系统'),
  ];
  assert.ok(
    searchCourses(list, baseFilters({ q: 'gailvlun' })).some((c) => c.code === 'STAT2002'),
    'gailvlun 命中含 lü 的概率论',
  );
  assert.ok(
    searchCourses(list, baseFilters({ q: 'gailülun' })).some((c) => c.code === 'STAT2002'),
    '直接输入 ü 同样命中',
  );
  assert.deepEqual(
    searchCourses(list, baseFilters({ q: 'os' })).map((c) => c.code),
    ['210002'],
    'ASCII 简称 os 只按简称表匹配，不混入拼音误配',
  );
});

test('增强 searchCourses 在非拼音查询下与 filterCourses 完全一致且保持纯函数', () => {
  const list = [
    course('001001', '数学分析(A1)', {
      tags: ['math'],
      resources: [
        { id: 'a1', type: 'exams', coverage: { years: [2021] } },
        { id: 'a2', type: 'study', coverage: { years: [] } },
      ],
    }),
    course('MATH1006', '数学分析(B1)', {
      kind: 'professional',
      resources: [{ id: 'r1', type: 'exams', coverage: { years: [2021] } }],
    }),
    course('210002', '操作系统', {
      resources: [{ id: 'r3', type: 'homework', coverage: { years: [] } }],
    }),
    course('PHYS1008B+', '大学物理', { resources: [{ id: 'r2', type: 'study' }] }),
    course('000001', '暂未收录课', { has_resources: false }),
  ];
  const snapshot = JSON.stringify(list);
  for (const q of [
    '',
    'MATH1001',
    '001001',
    '数分',
    '数分B1',
    '数学',
    'os',
    'PHYS1008B+',
    '大学物理',
  ]) {
    for (const status of ['all', 'with', 'without', 'none']) {
      for (const type of ['all', 'exams']) {
        const filters = baseFilters({ q, status, type, year: type === 'exams' ? '2021' : 'all' });
        assert.deepEqual(
          searchCourses(list, filters),
          filterCourses(list, filters),
          `非拼音查询 ${q}/${status}/${type} 结果与基础筛选一致`,
        );
      }
    }
  }
  assert.equal(JSON.stringify(list), snapshot, '不改动传入课程数组');
});

test('精确课号与课名优先于拼音等级，简称表之外无第二张表', () => {
  const list = [
    course('SXF1001', '普通植物学', { resources: [{ id: 'p' }] }),
    course('MATH1006', '数学分析(B1)', { resources: [{ id: 'e' }] }),
  ];
  const ranked = searchCourses(list, baseFilters({ q: 'sxf1001' }));
  assert.equal(ranked[0].code, 'SXF1001', '精确课号 rank 1 排在拼音之前');
  assert.ok(COURSE_ALIASES['数分'], '简称仍来自 course-aliases.mjs');
});

test('错字建议给出相近课程并忽略过短输入', () => {
  const list = [
    course('MATH1001', '数学分析(A1)'),
    course('MATH1004', '线性代数(A1)'),
    course('210002', '操作系统'),
  ];
  assert.deepEqual(suggestCourses(list, ''), []);
  assert.deepEqual(suggestCourses(list, '数'), []);
  assert.ok(suggestCourses(list, '数学份析').some((c) => c.name === '数学分析(A1)'));
  assert.ok(suggestCourses(list, 'shuxuefenx').some((c) => c.name === '数学分析(A1)'));
  assert.ok(suggestCourses(list, '线带').some((c) => c.name === '线性代数(A1)'));
});

test('parseResourceQuery 保留资料关键词并识别课号、简称、年份与解答条件', () => {
  const courses = [course('MATH1001', '数学分析(A1)'), course('MATH1006', '数学分析(B1)')];
  assert.deepEqual(parseResourceQuery('MATH1001 光学', courses), {
    codes: ['MATH1001'],
    aliases: [],
    years: [],
    solution: false,
    terms: ['光学'],
  });
  assert.deepEqual(parseResourceQuery('线代 2020 期末 解答', courses), {
    codes: [],
    aliases: ['线代'],
    years: [2020],
    solution: true,
    terms: ['期末'],
  });
  const fullWidth = parseResourceQuery('ＭＡＴＨ１００１、答案 2021 2019 2021', courses);
  assert.deepEqual(fullWidth.codes, ['MATH1001']);
  assert.deepEqual(fullWidth.years, [2021, 2019]);
  assert.equal(fullWidth.solution, true);
});

function indexItem(id, codes, type, title, extra = {}) {
  return { id, codes, type, title, ...extra };
}

test('资料检索把课号与简称当课程范围，其余词一律参与过滤（MATH1001 光学 不丢关键词）', () => {
  const courses = [
    course('MATH1001', '数学分析(A1)'),
    course('MATH1006', '数学分析(B1)'),
    course('PHYS1001', '光学'),
  ];
  const items = [
    indexItem('r-exam', ['MATH1001'], 'exams', '2024 期末（含解答）', {
      years: [2024],
      sol: true,
      ek: 'final',
    }),
    indexItem('r-optics-m', ['MATH1001'], 'study', '几何光学专题笔记', { ek: undefined }),
    indexItem('r-optics-p', ['PHYS1001'], 'exams', '光学 2023 期末', {
      years: [2023],
      ek: 'final',
    }),
    indexItem('r-algebra', ['MATH1006'], 'exams', '2020 线性代数期末', {
      years: [2020],
      ek: 'final',
    }),
  ];
  const run = (q, filters = {}) =>
    filterResources(items, courses, baseFilters({ q, ...filters })).map((item) => item.id);

  assert.deepEqual(run('MATH1001 光学'), ['r-optics-m']);
  assert.deepEqual(run('MATH1001 不存在的词'), []);
  assert.deepEqual(run('数分 光学'), ['r-optics-m'], '简称限定课程范围，其余词作为标题关键词');
  assert.deepEqual(
    filterResources(items, courses, baseFilters({ q: '光学' })).map((i) => i.id),
    ['r-optics-p', 'r-optics-m'],
    '未指定课程范围时光学词命中标题或跨课资料',
  );
});

test('资料检索支持卷别标签、署名匹配与多关键词 AND，并过滤无课程的简称选择器', () => {
  const courses = [course('MATH1001', '数学分析(A1)'), course('MATH1004', '线性代数(A1)')];
  const items = [
    indexItem('a', ['MATH1001'], 'exams', 'A 卷精选（张三）', {
      years: [2022],
      ek: 'final',
      by: '张三',
    }),
    indexItem('b', ['MATH1001'], 'exams', '2022 期末（含答案）', {
      years: [2022],
      ek: 'final',
      sol: true,
    }),
    indexItem('c', ['MATH1004'], 'exams', '2022 期末', { years: [2022], ek: 'final' }),
  ];

  assert.deepEqual(
    filterResources(items, courses, baseFilters(), parseResourceQuery('期末', courses)).map(
      (i) => i.id,
    ),
    ['a', 'b', 'c'],
    '标题不含期末但卷别为 final 的资料也命中（按年份降序、课号、id 稳定排序）',
  );
  assert.deepEqual(
    filterResources(items, courses, baseFilters(), parseResourceQuery('张三 期末', courses)).map(
      (i) => i.id,
    ),
    ['a'],
    '多词 AND 同时命中',
  );
  assert.deepEqual(
    filterResources(items, courses, baseFilters(), parseResourceQuery('2022 解答', courses)).map(
      (i) => i.id,
    ),
    ['b'],
    '解答词筛选含解答资料',
  );

  const mathOnly = [course('MATH1001', '数学分析(A1)')];
  assert.deepEqual(
    filterResources(items, mathOnly, baseFilters(), parseResourceQuery('os', mathOnly)),
    [],
    '课程目录里没有简称对应课程时返回空，不退化成全量资料',
  );
});

test('年份词只认已确认公历年，页面类型/年份与分类标签在资料上取交集', () => {
  const courses = [
    course('MATH1001', '数学分析(A1)', { kind: 'common', tags: ['math'] }),
    course('CS1001', '计算机导论', { kind: 'professional', tags: ['cs'] }),
  ];
  const items = [
    indexItem('y2021', ['MATH1001'], 'exams', '期末卷', { years: [2021], ek: 'final' }),
    indexItem('academic', ['MATH1001'], 'exams', '2021 学年参考卷', {}),
    indexItem('hw2021', ['MATH1001'], 'homework', '2021 习题课作业', { years: [2021] }),
    indexItem('cs', ['CS1001'], 'exams', '导论期末', { years: [2021], ek: 'final' }),
  ];

  const byYearToken = filterResources(
    items,
    courses,
    baseFilters({ q: '2021' }),
    parseResourceQuery('2021', courses),
  ).map((i) => i.id);
  assert.ok(!byYearToken.includes('academic'), '只有学年的资料不被公历年份词命中');
  assert.ok(byYearToken.includes('y2021') && byYearToken.includes('cs'));

  const pageFilter = filterResources(
    items,
    courses,
    baseFilters({ type: 'exams', year: '2021', tags: ['math'] }),
  ).map((i) => i.id);
  assert.deepEqual(pageFilter, ['y2021'], 'type/year/tag 在单条资料与课程维度取交集');
  assert.equal(pageFilter.includes('hw2021'), false);

  assert.deepEqual(filterResources(items, courses, baseFilters({ status: 'without' })), []);
  assert.deepEqual(filterResources(items, courses, baseFilters({ status: 'none' })), []);
});

test('resourceIndex 合并跨课资料、省略空字段且锚点 id 稳定可定位', () => {
  const catalog = {
    schema_version: 1,
    counts: { courses: 2, with_resources: 2, resources: 2 },
    stats: {},
    kinds: [{ id: 'common', label: '通修' }],
    resource_types: [{ id: 'exams', label: '试题' }],
    tags: [{ id: 'math', label: '数学' }],
    exam_kinds: [],
    exam_forms: [],
    access: [],
    links: {},
    sources: [{ id: 's1', name: '来源一' }],
    courses: [
      {
        code: 'MATH1001',
        name: '数学分析(A1)',
        kind: 'common',
        tags: ['math'],
        has_resources: true,
        resources: [
          {
            id: 'shared-exam',
            type: 'exams',
            title: '2023 期末',
            authors: ['李老师'],
            coverage: { years: [2023], exam_kind: 'final', has_solutions: true },
            locations: [{ source_id: 's1', page_url: 'https://example.org/a', access: 'public' }],
          },
          {
            id: 'plain-note',
            type: 'study',
            title: '复习提纲',
            authors: [],
            coverage: { years: [], exam_kind: null, has_solutions: null },
            locations: [],
          },
        ],
      },
      {
        code: 'MATH1006',
        name: '数学分析(B1)',
        kind: 'common',
        tags: ['math'],
        has_resources: true,
        resources: [
          {
            id: 'shared-exam',
            type: 'exams',
            title: '2023 期末',
            authors: ['李老师'],
            coverage: { years: [2023], exam_kind: 'final', has_solutions: true },
            locations: [{ source_id: 's1', page_url: 'https://example.org/a', access: 'public' }],
          },
        ],
      },
    ],
  };
  const built = buildPageData(catalog);
  assert.equal(built.resourceIndex.schema_version, 1);
  assert.equal(built.resourceIndex.resources.length, 2, '跨课共享资料只出现一次');
  const shared = built.resourceIndex.resources.find((r) => r.id === 'shared-exam');
  assert.deepEqual(shared.codes, ['MATH1001', 'MATH1006']);
  assert.equal(shared.sol, true);
  assert.equal(shared.by, '李老师');
  assert.equal(shared.ek, 'final');
  const plain = built.resourceIndex.resources.find((r) => r.id === 'plain-note');
  assert.ok(!('years' in plain) && !('sol' in plain) && !('by' in plain) && !('ek' in plain));
  assert.equal(built.index.courses.length, 2, '首页索引结构不受影响');

  assert.match(resourceAnchorId('shared-exam'), /^res-[0-9a-f]{8}$/u);
  assert.equal(resourceAnchorId('shared-exam'), resourceAnchorId({ id: 'shared-exam' }));
  assert.notEqual(resourceAnchorId('shared-exam'), resourceAnchorId('plain-note'));
  assert.equal(normalizeSearchScope('resources'), 'resources');
  assert.equal(normalizeSearchScope('courses'), 'courses');
  assert.equal(normalizeSearchScope('unknown'), 'courses');
});

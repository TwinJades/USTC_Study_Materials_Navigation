import test from 'node:test';
import assert from 'node:assert/strict';

import {
  COURSE_ALIASES,
  matchCourseAlias,
  normalizeLooseText,
} from '../site/assets/course-aliases.mjs';
import {
  canonicalUrlKey,
  filterCourses,
  matchQuery,
  resourceLinkPlan,
} from '../site/assets/search.mjs';

function course(code, name, extra = {}) {
  return { code, name, kind: 'professional', tags: [], resources: [], ...extra };
}

function location({
  sourceId = 'src-a',
  pageUrl = null,
  downloadPage = null,
  downloadUrl = null,
  access = 'public',
  pageKind,
} = {}) {
  const item = {
    source_id: sourceId,
    page_url: pageUrl,
    download_page: downloadPage,
    download_url: downloadUrl,
    access,
    license_note: null,
    attribution: null,
  };
  if (pageKind !== undefined) item.page_kind = pageKind;
  return item;
}

function resource(locations) {
  return { id: 'res-1', type: 'study', title: '学习资料', coverage: {}, locations };
}

function codes(courses, query) {
  return filterCourses(courses, { q: query }).map((item) => item.code);
}

test('名称检索容忍空格与全角括号，精确代码仍然优先', () => {
  const analysis = course('MATH1001', '数学分析(A1)');
  assert.equal(matchQuery(analysis, '数学分析 A1'), 2);
  assert.equal(matchQuery(analysis, '数学分析（Ａ１）'), 2);
  assert.equal(matchQuery(analysis, '数学分析A1'), 2);
  assert.equal(matchQuery(analysis, '数学分析 a'), 3);
  assert.equal(matchQuery(analysis, 'MATH 1001'), 1);
  assert.equal(matchQuery(analysis, 'math1001'), 1);

  const named = course('X0001', 'MATH1001');
  assert.equal(matchQuery(named, 'MATH1001'), 2, '课程名相同只是精确名称');
  assert.deepEqual(
    codes([named, analysis], 'MATH1001'),
    ['MATH1001', 'X0001'],
    '精确代码排在精确名称之前',
  );
});

test('加号、前导 0 与 A/B/H 等级后缀不会被宽松比较抹掉', () => {
  const physics = [
    course('PHYS1008B', '大学物理-基础实验B'),
    course('PHYS1008B+', '大学物理-基础实验B进阶'),
    course('PHYS1008B2', '大学物理-综合实验B'),
  ];
  assert.deepEqual(codes(physics, 'phys1008b +'), ['PHYS1008B+']);
  assert.deepEqual(codes(physics, 'phys1008b'), ['PHYS1008B', 'PHYS1008B+', 'PHYS1008B2']);

  const numeric = course('001046', '数值分析');
  assert.equal(matchQuery(numeric, '001046'), 1);
  assert.equal(matchQuery(numeric, '1046'), 4, '前导 0 不折叠，只能算包含');

  const levels = [
    course('001505', '复变函数A'),
    course('001548', '复变函数B'),
    course('001702', '实分析(H)'),
  ];
  assert.deepEqual(codes(levels, '复变函数a'), ['001505']);
  assert.deepEqual(codes(levels, '复变函数'), ['001505', '001548']);
  assert.deepEqual(codes(levels, '实分析 h'), ['001702']);
  assert.deepEqual(codes(levels, '实分析（H）'), ['001702']);
});

test('简称与英文缩写只补上原本搜不到的课程，并排在包含匹配之后', () => {
  const catalog = [
    course('MATH1001', '数学分析(A1)'),
    course('MATH1006', '数学分析(B1)'),
    course('210002', '操作系统'),
    course('011174', '操作系统原理与设计'),
    course('EE2005A', '数字信号处理A'),
    course('210712', '自然语言处理'),
    course('COS1001', '宇宙学导论'),
  ];

  assert.deepEqual(codes(catalog, '数分'), ['MATH1001', 'MATH1006']);
  assert.deepEqual(codes(catalog, 'OS'), ['COS1001', '011174', '210002']);
  assert.deepEqual(codes(catalog, 'dsp'), ['EE2005A']);
  assert.deepEqual(codes(catalog, 'NLP'), ['210712']);
  assert.equal(matchQuery(course('210002', '操作系统'), 'os'), 5);

  assert.deepEqual(codes(catalog, '数分（Ｂ１）'), ['MATH1006']);
  assert.deepEqual(codes(catalog, '数分 A1'), ['MATH1001']);
  assert.deepEqual(codes(catalog, '数学分析 数分'), [], '基础 filterCourses 不做多词匹配');
  // 拼音展开由增强层 course-search.mjs 负责（见 tests/course-search.test.mjs），基础契约保持不变。
  assert.deepEqual(codes(catalog, 'shuxuefenxi'), [], '基础 filterCourses 不展开拼音');
  assert.deepEqual(codes(catalog, 'sxfx'), [], '基础 filterCourses 不展开拼音首字母');
  assert.deepEqual(codes(catalog, '数学分析A'), ['MATH1001'], '等级后缀不会被忽略成模糊匹配');
});

test('简称表按课程名开头匹配，未知简称与空课程名都不命中', () => {
  assert.equal(matchCourseAlias('数学分析a1', '数分'), true);
  assert.equal(matchCourseAlias('高等数学', '数分'), false);
  assert.equal(matchCourseAlias('操作系统原理与设计', 'os'), true);
  assert.equal(matchCourseAlias('', 'os'), false);
  assert.equal(matchCourseAlias('操作系统', 'OS'), false, '查询须先归一为宽松键');
  assert.equal(matchCourseAlias('操作系统', 'unknown-alias'), false);
  for (const [alias, targets] of Object.entries(COURSE_ALIASES)) {
    assert.ok(targets.length > 0, `${alias} 至少对应一个课程名开头`);
    for (const target of targets) {
      assert.equal(normalizeLooseText(target), target, `${alias} 的片段本身不含空白与括号`);
    }
  }
});

test('只剩括号或空白的查询不放宽匹配', () => {
  assert.equal(normalizeLooseText('（）　'), '');
  assert.equal(normalizeLooseText('PHYS1008B+'), 'phys1008b+');
  assert.equal(normalizeLooseText(null), '');
  const analysis = course('MATH1001', '数学分析(A1)');
  assert.equal(matchQuery(analysis, ''), 0);
  assert.equal(matchQuery(analysis, '   '), 0);
  assert.equal(matchQuery(analysis, '（）'), null);
  assert.equal(matchQuery(analysis, '()'), null);
  assert.equal(matchQuery(course('X1', '附()'), '()'), 4, '查询无字符可比较时沿用原样');
});

test('评课社区不同 #review-* 锚点不再被合并成同一条', () => {
  const first = canonicalUrlKey('https://icourse.club/course/2963/#review-49683');
  const second = canonicalUrlKey('https://icourse.club/course/2963/#review-52593');
  assert.notEqual(first, second);

  assert.equal(first, canonicalUrlKey('https://icourse.club/course/2963#review-49683'));
  assert.equal(first, canonicalUrlKey('https://ICOURSE.club/course/2963/#review-49683'));
  assert.equal(
    canonicalUrlKey('https://www.icourse.club/course/2963/#review-49683'),
    'https://www.icourse.club/course/2963#review-49683',
  );

  const page = canonicalUrlKey('https://icourse.club/course/2963/');
  assert.equal(canonicalUrlKey('https://icourse.club/course/2963/#comment-1'), page);
  assert.equal(canonicalUrlKey('https://icourse.club/course/2963/#review-abc'), page);
  assert.equal(
    canonicalUrlKey('https://icourse.club/uploads/files/a.pdf'),
    'https://icourse.club/uploads/files/a.pdf',
  );
  assert.equal(
    canonicalUrlKey('https://example.org/course/1/#review-1'),
    canonicalUrlKey('https://example.org/course/1'),
    '其他站点的片段仍按等价 URL 处理',
  );
  assert.equal(canonicalUrlKey('javascript:alert(1)'), null);
});

test('同一资料里指向不同帖子的评课链接各自保留', () => {
  const plan = resourceLinkPlan(
    resource([
      location({ pageUrl: 'https://icourse.club/course/2963/#review-49683' }),
      location({ pageUrl: 'https://icourse.club/course/2963/#review-52593' }),
    ]),
  );

  assert.deepEqual(
    plan.details.flatMap(({ entries }) => entries.map(({ url }) => url)),
    [
      'https://icourse.club/course/2963/#review-49683',
      'https://icourse.club/course/2963/#review-52593',
    ],
  );
  assert.equal(plan.keys.size, 2, '核验依据按锚点区分，不会误判为重复链接');
});

test('已确认缺失的入口不再优先，但核验依据仍然保留', () => {
  const item = resource([
    location({ sourceId: 'src-a', pageUrl: 'https://example.org/course/' }),
    location({
      sourceId: 'src-b',
      pageUrl: 'https://example.org/course/',
      downloadUrl: 'https://cdn.example.org/a.pdf',
    }),
    location({ sourceId: 'src-c', pageUrl: 'https://example.org/b.pdf' }),
  ]);

  const baseline = resourceLinkPlan(item);
  assert.equal(baseline.compact.entry.url, 'https://cdn.example.org/a.pdf');

  const links = {
    'https://cdn.example.org/a.pdf': {
      url: 'https://cdn.example.org/a.pdf',
      status: 'missing',
      http_status: 404,
      reason: 'http_404',
      checked_at: '2026-12-01T00:00:00.000Z',
    },
  };
  const plan = resourceLinkPlan(item, links);
  assert.equal(plan.compact.entry.url, 'https://example.org/b.pdf');
  assert.equal(plan.compact.entry.label, '文件页面');
  assert.equal(plan.compact.location.source_id, 'src-c');

  const detailUrls = plan.details.flatMap(({ entries }) => entries.map(({ url }) => url));
  assert.ok(detailUrls.includes('https://cdn.example.org/a.pdf'), '缺失入口仍留在详情里');
  assert.equal(plan.keys.size, baseline.keys.size, '等价键集合不因缺失而减少');
  assert.equal(resourceLinkPlan(item, null).compact.entry.url, 'https://cdn.example.org/a.pdf');
});

test('只有确认 404/410 才算缺失；全部缺失时仍给出最具体的入口', () => {
  const item = resource([
    location({
      sourceId: 'src-a',
      pageUrl: 'https://example.org/course/',
      downloadUrl: 'https://cdn.example.org/a.pdf',
    }),
  ]);

  for (const entry of [
    { status: 'unknown', reason: 'timeout' },
    { status: 'unknown', reason: 'private_host' },
    { status: 'reachable', http_status: 403, reason: 'auth_required' },
    { status: 'reachable', http_status: 500, reason: 'server_error' },
  ]) {
    const plan = resourceLinkPlan(item, { 'https://cdn.example.org/a.pdf': entry });
    assert.equal(plan.compact.entry.url, 'https://cdn.example.org/a.pdf', JSON.stringify(entry));
  }

  const allMissing = resourceLinkPlan(item, {
    'https://cdn.example.org/a.pdf': { status: 'reachable', http_status: 410 },
    'https://example.org/course/': { status: 'missing', http_status: 404 },
  });
  assert.equal(allMissing.compact.entry.url, 'https://cdn.example.org/a.pdf');
  assert.equal(allMissing.compact.entry.label, '打开文件');
});

test('等价 URL 的首选标签避开已确认缺失的那一条', () => {
  const item = resource([
    location({ sourceId: 'src-a', pageUrl: 'https://example.org/a.pdf' }),
    location({ sourceId: 'src-b', downloadUrl: 'https://example.org/a.pdf/' }),
  ]);

  assert.equal(resourceLinkPlan(item).details[0].entries[0].label, '打开文件');

  const plan = resourceLinkPlan(item, {
    'https://example.org/a.pdf/': { status: 'missing', http_status: 404 },
  });
  assert.equal(plan.details[0].entries[0].label, '文件页面');
  assert.equal(plan.details[0].entries[0].url, 'https://example.org/a.pdf');
  assert.equal(plan.compact.entry.url, 'https://example.org/a.pdf');
});

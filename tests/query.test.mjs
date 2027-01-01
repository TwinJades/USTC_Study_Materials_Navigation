import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchesResource, parseIntent, courseRank } from '../site/assets/query.mjs';
test('简称、全拼、拼音首字母保留级别限定', () => {
  const b = { name: '数学分析(B1)', code: 'MATH1006' },
    a = { name: '数学分析(A1)', code: 'MATH1001' };
  for (const key of ['数分B1', '数学分析 Ｂ１', 'sxfxb1', 'shuxuefenxib1']) {
    assert.ok(courseRank(b, key) > 0, key);
    assert.equal(courseRank(a, key), null, key);
  }
  assert.equal(courseRank({ name: '试验', code: 'PHYS1008B' }, 'PHYS1008B+'), null);
  assert.equal(courseRank({ name: '复变函数B', code: '001548' }, '001548'), 1);
});
test('自然语言不拆课号，交叉条件不混用入口或学年', () => {
  const p = parseIntent('MATH2001 2025 期末 免登录');
  assert.deepEqual(p.terms, ['MATH2001']);
  assert.equal(p.filters.year, '2025');
  assert.equal(p.filters.access, 'public');
  assert.equal(p.filters.exam_kind, 'final');
  assert.ok(parseIntent('数分 期中 期末').conflicts.length);
  const r = {
    type: 'exams',
    coverage: { academic_years: ['2024-2025'] },
    locations: [
      { access: 'public', page_url: 'https://example.com/info.pdf' },
      { access: 'login', download_url: 'https://example.com/file.pdf' },
    ],
  };
  assert.equal(matchesResource(r, { direct: '1', access: 'public' }), false);
  assert.equal(matchesResource(r, { year: '2024' }), false);
  assert.equal(matchesResource(r, { academic: '2024-2025' }), true);
});

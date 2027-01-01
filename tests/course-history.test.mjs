import test from 'node:test';
import assert from 'node:assert/strict';
import { withCourseHistory } from '../scripts/lib/course-history.mjs';

const sources = {
  semesters: { 20261: 'https://example.org/term' },
  candidates: 'https://example.org/?code=',
};
const courses = [
  { code: '001', name: '课程 A' },
  { code: 'B+', name: '课程 B+' },
];

test('只存一次替代关系，保留方向、历史名称和候选身份', () => {
  const [a, b] = withCourseHistory(
    courses,
    [
      { code: '001', terms: ['20261'], replaces: ['B+'] },
      { code: 'B+' },
      { code: 'old', names: ['旧课名'], candidate_successor: ['B+'] },
    ],
    sources,
  );
  assert.equal(a.history.related[0].relation, 'replaces');
  assert.equal(a.history.related[0].name, '课程 B+');
  assert.deepEqual(
    b.history.related.map((r) => [r.relation, r.name, r.listed]),
    [
      ['replaced_by', '课程 A', true],
      ['candidate_predecessor', '旧课名', false],
    ],
  );
  assert.equal(b.history.related[1].evidence_url, 'https://example.org/?code=old');
  assert.equal(courses[0].history, undefined);
});

test('双向替代不可重复登记，悬空课号和未注明来源的学期拒绝构建', () => {
  const a = { code: '001', interchangeable: ['B+'] };
  const b = { code: 'B+' };
  assert.equal(
    withCourseHistory(courses, [a, b], sources)[1].history.related[0].relation,
    'interchangeable',
  );
  assert.throws(
    () => withCourseHistory(courses, [a, { ...b, interchangeable: ['001'] }], sources),
    /重复课程关系/,
  );
  assert.throws(() => withCourseHistory(courses, [a], sources), /无效课程关系/);
  assert.throws(() => withCourseHistory(courses, [{ ...b, terms: ['20262'] }], sources), /学期/);
});

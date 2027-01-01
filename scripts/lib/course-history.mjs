import { CATALOG_BASE_URL } from './data.mjs';

// 只存一条有方向的事实；反向入口在构建时生成，候选从不提升为正式替代。
const inverse = new Map([
  ['replaces', 'replaced_by'],
  ['interchangeable', 'interchangeable'],
  ['candidate_successor', 'candidate_predecessor'],
]);
const order = [
  'replaces',
  'replaced_by',
  'interchangeable',
  'candidate_predecessor',
  'candidate_successor',
];

export function withCourseHistory(courses, rows, sources) {
  const names = new Map(courses.map(({ code, name }) => [code, name]));
  const history = new Map();
  for (const { code, terms = [], names: aliases = [] } of rows) {
    if (!code || history.has(code)) throw Error(`历史课号为空或重复：${code}`);
    const canonical = names.get(code);
    if (!canonical && !aliases.length) throw Error(`缺少历史课名：${code}`);
    if (
      terms.some(
        (term, i) => !Object.hasOwn(sources.semesters, term) || (i && term <= terms[i - 1]),
      )
    )
      throw Error(`开课学期未登记、重复或乱序：${code}`);
    history.set(code, {
      terms,
      related: [],
      names: canonical ? [canonical.normalize('NFKC'), ...aliases] : aliases,
    });
  }
  function connect(from, to, relation) {
    const target = history.get(to);
    if (!target || from === to) throw Error(`无效课程关系：${from} → ${to}`);
    const related = history.get(from).related;
    if (related.some((r) => r.code === to && r.relation === relation))
      throw Error(`重复课程关系：${from} → ${to}`);
    related.push({
      code: to,
      relation,
      evidence_url: relation.startsWith('candidate_')
        ? sources.candidates + encodeURIComponent(to)
        : `${CATALOG_BASE_URL}/query/substitute`,
      listed: names.has(to),
      name: names.get(to) ?? target.names[0],
    });
  }
  for (const row of rows) {
    for (const [relation, reverse] of inverse) {
      for (const to of row[relation] ?? []) {
        connect(row.code, to, relation);
        connect(to, row.code, reverse);
      }
    }
  }
  return courses.map((course) => {
    const record = history.get(course.code);
    if (!record) return course;
    record.related.sort(
      (a, b) => order.indexOf(a.relation) - order.indexOf(b.relation) || (a.code < b.code ? -1 : 1),
    );
    return { ...course, history: record };
  });
}

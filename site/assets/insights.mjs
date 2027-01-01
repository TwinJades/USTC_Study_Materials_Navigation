import {
  COURSE_FIELDS,
  RESOURCE_FIELDS,
  SOURCE_FIELDS,
  URL_FIELDS,
  FLAGS as F,
  decodeTable,
  hasFlag,
} from './insights-model.mjs';
import { courseRank } from './query.mjs';
import { HEALTH_EVIDENCE_LABELS } from './health-evidence.mjs';
import { selector, node, anchor, detailHref } from './discovery.mjs';
const $ = (id) => document.getElementById(id);
function line(text, note, actions = []) {
  const row = node('article', null, 'course-item');
  row.append(node('strong', text), node('p', note, 'source-note'));
  const box = node('div', null, 'tools');
  box.append(...actions);
  row.append(box);
  return row;
}
function init(data) {
  const courses = decodeTable(COURSE_FIELDS, data.courses),
    resources = decodeTable(RESOURCE_FIELDS, data.resources),
    sources = decodeTable(SOURCE_FIELDS, data.sources),
    warnings = decodeTable(URL_FIELDS, data.warnings);
  const keyOf = (course) => `${course.code} ${course.name}`;
  const affected = new Map();
  for (const c of courses) {
    c.rows = [];
    c.sources = new Set();
  }
  for (const s of sources) {
    s.courses = new Set();
    s.count = 0;
  }
  for (const r of resources) {
    for (const id of r.codes) {
      const c = courses[id];
      c.rows.push(r);
      for (const s of r.sources) {
        c.sources.add(s);
        sources[s].courses.add(id);
      }
    }
    for (const s of r.sources) sources[s].count++;
    for (const id of r.urls) {
      const group = affected.get(id) ?? [];
      group.push(r);
      affected.set(id, group);
    }
  }
  const exams = resources.filter((r) => r.type === 'exams');
  const solved = (r) => hasFlag(r.flags, F.SOLUTION_YES);
  const open = (r) => r.access.includes('public');
  const collected = courses.filter((c) => c.rows.length);
  $('updated').textContent =
    '最近核验 ' +
    data.dates[0] +
    ' · 巡检 ' +
    (data.checked_at?.slice(0, 10) ?? '未载入') +
    ' · 共 ' +
    courses.length +
    ' 门本科课';
  for (const [name, n] of Object.entries({
    已收录课程: collected.length,
    有免登录资料: collected.filter((c) => c.rows.some(open)).length,
    试题条目: exams.length,
    免登录且含解答: exams.filter((r) => open(r) && solved(r)).length,
  })) {
    const card = node('div', null, 'stat-card');
    card.append(
      node('span', name, 'stat-label'),
      node('strong', n.toLocaleString(), 'stat-number'),
    );
    $('stats').append(card);
  }
  for (const [name, n] of Object.entries({
    正式资料: resources.length,
    '唯一引用 URL': data.totalUrls,
    解答状态未知试题: exams.filter((r) => !(r.flags & (F.SOLUTION_YES | F.SOLUTION_NO))).length,
    日期未知试题: exams.filter((r) => hasFlag(r.flags, F.UNDATED)).length,
    有文件取样的资料: resources.filter((r) => hasFlag(r.flags, F.FINGERPRINT)).length,
    仅一个来源的课程: courses.filter((c) => c.sources.size === 1).length,
    考核类型未知: exams.filter((r) => hasFlag(r.flags, F.EXAM_KIND_UNKNOWN)).length,
    试题形式未知: exams.filter((r) => hasFlag(r.flags, F.EXAM_FORM_UNKNOWN)).length,
    近三年有试题的课程: courses.filter((c) =>
      c.rows.some(
        (r) => r.type === 'exams' && r.years.some((y) => y >= new Date().getFullYear() - 2),
      ),
    ).length,
    有免登录解答试题的课程: courses.filter((c) =>
      c.rows.some((r) => r.type === 'exams' && open(r) && solved(r)),
    ).length,
    含文件直链的资料: resources.filter((r) => hasFlag(r.flags, F.DIRECT_FILE)).length,
    '确认失效 URL': warnings.filter((w) => w.evidence === 'missing').length,
  })) {
    const box = node('div');
    box.append(node('dt', name), node('dd', String(n)));
    $('quality').append(box);
  }
  const views = {
    gaps: '暂未收录',
    thin: '仅一两条',
    login: '仅有登录入口',
    lacking: '近三年缺少已确认试题',
    single: '单一来源',
    answers: '解答待核实',
    recent: '最近核验',
    review: '年份或卷别待核对',
    links: '外链异常与未查',
    sources: '来源依赖',
    all: '全部课程',
  };
  const options = (items) => Object.fromEntries(items.map((t) => [t.id, t.label ?? t.name]));
  const view = selector('查看', 'view', views, false),
    kind = selector('类别', 'kind', options(data.kinds)),
    tag = selector('学科', 'tag', options(data.tags)),
    source = selector('来源', 'source', options(sources));
  const query = $('slice').querySelector('input');
  const fields = [view, kind, tag, source, query];
  const params = new URLSearchParams(location.search);
  for (const f of fields) {
    if (f !== query) $('slice').append(f.parentElement);
    if (params.has(f.name)) f.value = params.get(f.name);
  }
  const matter = (r) => anchor(r.title, detailHref(courses[r.codes[0]].code, { rid: r.id }));
  let records = [],
    render,
    shown;
  function more() {
    const end = Math.min(shown + 30, records.length);
    for (; shown < end; shown++) $('rows').append(render(records[shown]));
    $('more').hidden = shown >= records.length;
    $('status').textContent = '符合条件 ' + records.length + ' 项，已显示 ' + shown + ' 项。';
  }
  function refresh() {
    const url = new URL(location.href);
    for (const f of fields)
      if (f.value) url.searchParams.set(f.name, f.value);
      else url.searchParams.delete(f.name);
    history.replaceState(null, '', url);
    const base = courses.filter(
      (c) =>
        (!kind.value || kind.value === c.kind) &&
        (!tag.value || c.tags.includes(tag.value)) &&
        (!query.value || courseRank(c, query.value) != null) &&
        (!source.value || [...c.sources].some((i) => sources[i].id === source.value)),
    );
    const set = new Set(base);
    const valid = (r) =>
      r.codes.some((i) => set.has(courses[i])) &&
      (!source.value || r.sources.some((i) => sources[i].id === source.value));
    $('results').textContent = views[view.value] ?? '课程';
    $('rows').replaceChildren();
    shown = 0;
    if (view.value === 'sources') {
      records = sources
        .filter(
          (s) =>
            (!source.value || s.id === source.value) &&
            [...s.courses].some((i) => set.has(courses[i])),
        )
        .sort((a, b) => b.count - a.count);
      render = (s) =>
        line(
          s.name,
          '全站 ' +
            s.count +
            ' 条资料 · ' +
            s.courses.size +
            ' 门课 · ' +
            [...s.courses].filter((i) => courses[i].sources.size === 1).length +
            ' 门仅此来源',
          [
            anchor('来源与记录', 'sources.html?source=' + encodeURIComponent(s.id)),
            anchor('浏览关联课程', '?view=all&source=' + encodeURIComponent(s.id)),
          ],
        );
    } else if (view.value === 'links') {
      records = warnings
        .filter((w) => affected.get(w.id)?.some(valid))
        .sort((a, b) => Number(b.evidence === 'missing') - Number(a.evidence === 'missing'));
      render = (w) =>
        line(
          HEALTH_EVIDENCE_LABELS[w.evidence] + ' · ' + (w.http_status ?? '—'),
          w.url,
          affected.get(w.id).filter(valid).slice(0, 6).map(matter),
        );
    } else if (['review', 'answers', 'recent'].includes(view.value)) {
      records = resources
        .filter(
          (r) =>
            valid(r) &&
            (view.value === 'answers'
              ? r.type === 'exams' && !(r.flags & (F.SOLUTION_YES | F.SOLUTION_NO))
              : view.value === 'review'
                ? r.type === 'exams' && r.flags & (F.EXAM_KIND_UNKNOWN | F.UNDATED)
                : true),
        )
        .sort((a, b) => a.date - b.date);
      render = (r) =>
        line(
          r.title,
          [
            data.dates[r.date],
            hasFlag(r.flags, F.UNDATED) ? '年份待核对' : '',
            open(r) ? '免登录' : '查看访问要求',
          ]
            .filter(Boolean)
            .join(' · '),
          r.codes.map((i) => anchor(keyOf(courses[i]), detailHref(courses[i].code, { rid: r.id }))),
        );
    } else {
      records = base.filter(
        (c) =>
          ({
            gaps: !c.rows.length,
            lacking:
              c.rows.length > 0 &&
              !c.rows.some(
                (r) =>
                  r.type === 'exams' &&
                  r.years.some((year) => year >= new Date().getFullYear() - 2),
              ),
            thin: c.rows.length > 0 && c.rows.length < 3,
            login: c.rows.length > 0 && c.rows.every((r) => r.access.every((a) => a === 'login')),
            single: c.sources.size === 1,
            all: true,
          })[view.value],
      );
      render = (c) =>
        line(
          keyOf(c),
          c.rows.length +
            ' 条资料 · ' +
            c.sources.size +
            ' 个来源 · 检索受阻 ' +
            c.research[2] +
            ' 条',
          [
            anchor('查看课程', detailHref(c.code)),
            anchor('检索记录', 'sources.html?code=' + encodeURIComponent(c.code)),
            anchor(
              '推荐资料',
              'https://github.com/TwinJades/USTC_Study_Materials_Navigation/issues/new?' +
                new URLSearchParams({
                  template: 'suggest-source.yml',
                  courses: keyOf(c),
                  title: '[资料来源] ' + keyOf(c),
                }),
            ),
          ],
        );
    }
    more();
  }
  $('more').addEventListener('click', more);
  $('slice').addEventListener('change', refresh);
  query.addEventListener('input', (e) => {
    if (!e.isComposing) refresh();
  });
  refresh();
}
fetch('data/site/insights.json')
  .then((r) => r.json())
  .then(init)
  .catch((e) => {
    $('status').textContent = '看板读取失败，请重新加载。';
    console.error(e);
  });

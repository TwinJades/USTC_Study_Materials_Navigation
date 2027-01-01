import { courseHref, filterCourses, safeExternalUrl } from './search.mjs';
import { courseRank, parseIntent, matchesResource, suggestCourses } from './query.mjs';
import { pinnedCodes, recentSearches } from './shelf.mjs';

export function node(tag, text, cls) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
export function action(text, handle) {
  const n = node('button', text);
  n.type = 'button';
  n.addEventListener('click', handle);
  return n;
}
export function anchor(text, href, cls) {
  const n = node('a', text, cls);
  n.href = href;
  return n;
}
export function detailHref(code, filters = {}) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) if (v && v !== 'all') params.set(k, v);
  return courseHref(code) + (params.size ? '&' + params : '');
}
export function copyButton(label, read) {
  const button = action(label, async () => {
    const value = read();
    try {
      await navigator.clipboard.writeText(value);
      button.textContent = '已复制';
      setTimeout(() => (button.textContent = label), 1600);
    } catch {
      window.prompt('请复制以下内容', value);
    }
  });
  return button;
}
export function sharing(course, resource) {
  const controls = node('div', null, 'tools');
  const href = new URL(detailHref(course.code, { rid: resource?.id }), location.href).href;
  const title = [course.code, course.name, resource?.title].filter(Boolean).join(' · ');
  const source = resource?.locations[0]?.page_url;
  const text = [title, href, source && '原站：' + source].filter(Boolean).join('\n');
  controls.append(
    copyButton('复制链接', () => href),
    copyButton('分享文本', () => text),
    copyButton('Markdown', () => '[' + title.replaceAll(']', '\\]') + '](' + href + ')'),
  );
  if (navigator.share)
    controls.append(
      action('系统分享', async () => {
        try {
          await navigator.share({ title, text: title, url: href });
        } catch (e) {
          if (e.name !== 'AbortError') window.prompt('请复制以下内容', text);
        }
      }),
    );
  return controls;
}
const submit = 'https://github.com/TwinJades/USTC_Study_Materials_Navigation/issues/new?';
export function feedback(course, resource, links) {
  const wrapper = node('details', null, 'response');
  wrapper.append(node('summary', resource ? '纠错与补充' : '推荐资料'));
  const name = course.code + ' ' + course.name;
  const group = node('div', null, 'tools');
  const issue = anchor('在 GitHub 填写', '');
  const kind = selector(
    '反馈类型',
    'reason',
    resource
      ? {
          失效: '链接失效',
          归属: '课号归属',
          时间: '年份或学期',
          教师: '教师或班级',
          答案: '缺少配套答案',
          补充: '推荐更好的来源',
          重复: '重复资料',
          描述: '描述有误',
          访问: '访问要求',
          署名: '署名或许可',
        }
      : { 推荐: '推荐原站入口' },
    false,
  );
  const urls = [
    ...new Set(
      resource?.locations
        .flatMap((l) => [l.page_url, l.download_page, l.download_url])
        .filter(Boolean),
    ),
  ];
  const address = selector(
    '对应入口',
    'target',
    Object.fromEntries(urls.map((u) => [u, u])),
    false,
  );
  const info = () =>
    [
      name,
      resource?.id,
      resource?.title,
      resource && new URL(detailHref(course.code, { rid: resource.id }), location.href).href,
      address.value,
      links?.[address.value]?.http_status && '最近巡检 HTTP ' + links[address.value].http_status,
    ]
      .filter(Boolean)
      .join('\n');
  function update() {
    issue.href =
      submit +
      new URLSearchParams(
        resource
          ? {
              template: 'report-problem.yml',
              title: '[问题] ' + name + ' · ' + kind.selectedOptions[0].text,
              problem: kind.selectedOptions[0].text,
              reproduction: info(),
            }
          : { template: 'suggest-source.yml', courses: name, title: '[资料来源] ' + name },
      );
  }
  group.append(kind.parentElement);
  if (urls.length) group.append(address.parentElement);
  group.append(
    issue,
    copyButton(
      '复制群反馈',
      () => kind.selectedOptions[0].text + '\n' + info() + '\n原始来源与说明：',
    ),
  );
  wrapper.append(
    group,
    node(
      'p',
      '也可到 QQ 群 1135099242 反馈。只提供公开链接，不上传资料原件、账号信息或凭据。涉及隐私请私下联系群管理。',
      'source-note',
    ),
  );
  group.addEventListener('change', update);
  update();
  return wrapper;
}
export function selector(label, key, choices, all = true) {
  const wrap = node('label', label + ' ');
  const field = node('select');
  field.name = key;
  wrap.append(field);
  if (all) field.add(new Option('不限', ''));
  for (const [value, text] of Object.entries(choices)) field.add(new Option(text, value));
  return field;
}
export const facets = {
  exam_kind: [
    '考核',
    { midterm: '期中', final: '期末', quiz: '小测', mixed: '混合', unknown: '未确认' },
  ],
  exam_form: [
    '形式',
    { original: '原题', recollection: '回忆版', practice: '模拟题', unknown: '未确认' },
  ],
  term: ['学期', { 春: '春季', 夏: '夏季', 秋: '秋季', 冬: '冬季' }],
  solution: ['解答', { yes: '明确含解答', no: '明确无解答', unknown: '解答待确认' }],
  access: [
    '访问',
    { public: '免登录', login: '需登录', campus: '校园网', paid: '付费', unknown: '未确认' },
  ],
  format: ['格式', { pdf: 'PDF', image: '图片', code: '代码仓库', zip: '压缩包' }],
  direct: ['入口', { 1: '文件直链' }],
  since: [
    '时间',
    { [new Date().getFullYear() - 2]: '近三年', [new Date().getFullYear() - 4]: '近五年' },
  ],
  answer_role: [
    '答案形式',
    { combined: '题解合一', solution: '独立解答', paper: '仅题面', pair: '有配套入口' },
  ],
  subtopic: [
    '标题主题',
    {
      讲义: '讲义',
      课件: '课件或 PPT',
      笔记: '笔记',
      复习: '复习提纲',
      公式: '公式表',
      开卷: '开卷资料',
      题库: '题库',
      实验: '实验',
      回忆: '回忆版',
      汇编: '汇编或合集',
      勘误: '勘误',
      补考: '补考',
    },
  ],
  verified: ['核验时间', { 30: '近 30 天', 90: '近 90 天', 365: '近一年' }],
  until: ['截止公历年'],
  source: ['来源'],
  teacher: ['教师或教学班'],
  text: ['资料关键词'],
  academic: ['学年，如 2024-2025'],
};
export function mountFields(box, initial, definitions = facets) {
  const fields = {};
  for (const [key, [label, choices]] of Object.entries(definitions)) {
    let field;
    if (choices) field = selector(label, key, choices);
    else {
      const wrap = node('label', label + ' ');
      field = node('input');
      field.type = 'search';
      field.name = key;
      field.maxLength = 120;
      wrap.append(field);
    }
    box.append(field.parentElement);
    fields[key] = field;
    const requested = initial.get(key === 'access' ? 'availability' : key) ?? '';
    if (
      choices &&
      ['since', 'year', 'academic'].includes(key) &&
      /^\d{4}(-\d{4})?$/.test(requested) &&
      !Object.hasOwn(choices, requested)
    )
      field.add(new Option(requested, requested));
    field.value = requested;
  }
  return fields;
}
export function criteria(fields) {
  return Object.fromEntries(
    Object.entries(fields)
      .filter(([, f]) => f.value.trim() && f.value !== 'all')
      .map(([key, f]) => [key, f.value.trim()]),
  );
}
const topics = { 课件: /课件|ppt|slides/iu, 复习: /复习|提纲|总结/u, 汇编: /汇编|合集|真题集/u };
export function testResource(r, f) {
  const coverage = r.coverage;
  const term =
    { spring: '春', summer: '夏', fall: '秋', winter: '冬' }[coverage.term] ?? coverage.term;
  const teacher = Array.isArray(coverage.teacher) ? coverage.teacher.join('、') : coverage.teacher;
  if (f.term && (r.disputed || term !== f.term)) return false;
  if (
    f.teacher &&
    ![teacher, coverage.class_label, coverage.class_name]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .includes(f.teacher.toLowerCase())
  )
    return false;
  if (f.subtopic && !(topics[f.subtopic]?.test(r.title) ?? r.title.includes(f.subtopic)))
    return false;
  const solutionState = {
    combined: 'combined',
    separate: 'pair',
    answers_only: 'solution',
    none: 'paper',
  }[coverage.solutions];
  if (f.answer_role && (coverage.answer_role ?? solutionState) !== f.answer_role) return false;
  if (f.verified && !(Date.parse(r.verified_at) >= Date.now() - Number(f.verified) * 86400000))
    return false;
  const { term: season, teacher: instructor, ...rest } = f;
  return (
    (!f.academic || coverage.academic_years?.includes(f.academic.replace('—', '-'))) &&
    matchesResource(r, rest)
  );
}
const match = courseRank;
export function semesterName(id) {
  const year = Number(id.slice(0, 4));
  return { 1: year + ' 秋', 2: year + 1 + ' 春', 3: year + 1 + ' 夏' }[id.at(-1)] ?? id;
}
function facetLabel(key, value) {
  return (
    facets[key]?.[1]?.[value] ??
    { exams: '试题', homework: '作业', study: '学习资料', books: '教材', projects: '大作业' }[
      value
    ] ??
    value
  );
}
export function discovery(form, catalog, readCourseVisits) {
  const byId = (id) => document.getElementById(id);
  const scope = form.elements.scope,
    sort = form.elements.sort,
    box = byId('selection'),
    hint = byId('course-hints');
  const fields = mountFields(byId('facets'), new URLSearchParams(location.search));
  const choices = Array.from(new Set(catalog.courses.flatMap((c) => c.terms ?? [])))
    .sort()
    .reverse();
  const semester = selector(
    '开课学期',
    'semester',
    Object.fromEntries(choices.map((t) => [t, semesterName(t)])),
  );
  if (choices.length) byId('facets').append(semester.parentElement);
  const controls = { ...fields, scope, sort, semester };
  let index, pending;
  function restore(params) {
    for (const [key, field] of Object.entries(controls))
      field.value = params.get(key === 'access' ? 'availability' : key) ?? '';
    byId('advanced').open = Object.keys(criteria(fields)).length > 0;
  }
  restore(new URLSearchParams(location.search));
  function serialize(params) {
    for (const [key, v] of Object.entries(criteria(controls)))
      params.set(key === 'access' ? 'availability' : key, v);
  }
  const share = copyButton('复制检索链接', () => {
    const u = new URL(location.href);
    const status = [...form.querySelectorAll('[name=status]:checked')];
    u.searchParams.set('status', status.length === 2 ? 'all' : (status[0]?.value ?? 'none'));
    return u.href;
  });
  share.id = 'share-filter';
  byId('share-filter').replaceWith(share);
  function load() {
    return (pending ??= fetch('data/site/resources.json')
      .then((res) => {
        if (!res.ok) throw Error('资料索引不可用');
        return res.json();
      })
      .then((rows) => {
        index = rows;
      })
      .finally(() => (pending = null)));
  }
  const archived = new Map();
  for (const c of catalog.courses)
    for (const code of c.replaces ?? []) {
      if (!archived.has(code)) archived.set(code, []);
      archived.get(code).push(c);
    }
  function update(filters) {
    const literal =
      filters.q &&
      catalog.courses.some(
        (c) => c.code.toLowerCase() === filters.q.toLowerCase() || c.name === filters.q,
      );
    const {
      terms,
      filters: detected,
      conflicts,
    } = literal ? { terms: [filters.q], filters: {}, conflicts: [] } : parseIntent(filters.q);
    const explicit = criteria(fields);
    if (terms.length === 1 && !literal && scope.value !== 'courses') {
      const parts = terms[0].split(/\s+/u);
      for (let i = parts.length - 1; i > 0; i--) {
        const prefix = parts.slice(0, i).join(' ');
        if (
          catalog.courses.some((c) => match(c, prefix) != null) &&
          !catalog.courses.some((c) => match(c, terms[0]) != null)
        ) {
          terms[0] = prefix;
          detected.text = parts.slice(i).join(' ');
          break;
        }
      }
    }
    for (const k of ['type', 'year']) if (filters[k] !== 'all') explicit[k] = filters[k];
    const conditions = { ...detected, ...explicit };
    const errors = [...conflicts];
    if (
      conditions.type &&
      conditions.exam_kind &&
      ((conditions.exam_kind === 'quiz' && conditions.type !== 'homework') ||
        (['midterm', 'final', 'mixed'].includes(conditions.exam_kind) &&
          conditions.type !== 'exams'))
    )
      errors.push('资料类型与考核类型冲突，请移除一项。');
    box.replaceChildren();
    function remove(k) {
      if (k in detected) {
        form.elements.q.value = terms.join('，');
        for (const [name, val] of Object.entries(detected))
          if (name !== k && !explicit[name]) {
            if (fields[name]) fields[name].value = val;
            else if (name === 'type' || name === 'year') form.elements[name].value = val;
          }
      }
      if (fields[k]) fields[k].value = '';
      else if (k === 'type' || k === 'year') form.elements[k].value = 'all';
      if (k === 'type') form.elements.year.value = 'all';
      form.dispatchEvent(new Event('change', { bubbles: true }));
    }
    for (const [key, v] of Object.entries(conditions)) {
      if (explicit[key] && detected[key] && String(v) !== String(detected[key]))
        errors.push('关键词与筛选条件不一致：' + facetLabel(key, v));
      box.append(action(facetLabel(key, v) + ' ×', () => remove(key)));
    }
    for (const key of ['kind', 'tag'])
      for (const control of form.querySelectorAll('input[name=' + key + ']:checked')) {
        if (control.value === 'all') continue;
        box.append(
          action(control.labels[0].textContent.trim() + ' ×', () => {
            if (key === 'kind') form.querySelector('[name=kind][value=all]').click();
            else control.click();
          }),
        );
      }
    const ranks = new Map();
    for (const term of terms) {
      const mapped = archived.get(term.toUpperCase());
      if (!mapped?.length) continue;
      const notice = node('details');
      notice.append(node('summary', '教务处替代课程池：' + term + ' 的相关课程（不合并资料）'));
      const links = node('div', null, 'tools');
      for (const c of mapped) links.append(anchor(c.code + ' ' + c.name, courseHref(c.code)));
      notice.append(links);
      box.append(notice);
    }
    let results = filterCourses(catalog.courses, { ...filters, q: '' });
    if (semester.value) {
      results = results.filter((c) => c.terms?.includes(semester.value));
      box.append(
        action(semesterName(semester.value) + ' ×', () => {
          semester.value = '';
          semester.dispatchEvent(new Event('change', { bubbles: true }));
        }),
      );
    }
    if (terms.length)
      for (const c of catalog.courses) {
        const valid = terms.map((t) => match(c, t)).filter((rank) => rank != null);
        if (valid.length) ranks.set(c, Math.min(...valid));
      }
    const textMode =
      scope.value === 'resources' ||
      (scope.value !== 'courses' && terms.length && ranks.size === 0);
    if (!textMode || ranks.size) results = results.filter((c) => !terms.length || ranks.has(c));
    else if (terms.length) conditions.text = [...terms, conditions.text].filter(Boolean).join(' ');
    const needRows = !!(
      textMode ||
      Object.keys(conditions).some((k) => !['type', 'year'].includes(k)) ||
      detected.type ||
      detected.year
    );
    if (needRows && !index && !errors.length && filters.status !== 'none')
      return { loading: load() };
    const hits = new Map();
    const typeSelect = form.elements.type;
    for (const opt of typeSelect.options) {
      if (opt.value === 'all') continue;
      const label = catalog.resource_types.find((t) => t.id === opt.value)?.label;
      if (!label) continue;
      const possible = filterCourses(catalog.courses, {
        ...filters,
        type: opt.value,
        year: 'all',
        q: '',
      }).filter((c) => !terms.length || ranks.has(c)).length;
      opt.textContent = label + ' · ' + possible;
      opt.disabled = possible === 0 && !textMode && opt.value !== filters.type;
    }
    if (errors.length) results = [];
    else if (needRows)
      results = results.filter((c) => {
        const found = (index?.[c.code] ?? []).filter((r) => testResource(r, conditions));
        if (found.length) hits.set(c.code, found);
        return found.length;
      });
    const visits = sort.value === 'visits' ? readCourseVisits() : {};
    const pinned = sort.value === 'saved' ? new Set(pinnedCodes()) : null;
    function score(c) {
      const inv = c.inventory ?? {};
      switch (sort.value) {
        case 'exam':
          return inv.by_type?.exams ?? 0;
        case 'visits':
          return visits[c.code] ?? 0;
        case 'saved':
          return Number(pinned.has(c.code));
        case 'latest':
          return Date.parse(inv.latest) || 0;
        case 'total':
        case 'solutions':
        case 'open':
          return inv[sort.value] ?? 0;
        default:
          return Number(!!c.has_resources);
      }
    }
    if (terms.length || sort.value)
      results.sort((a, b) => (ranks.get(a) ?? 0) - (ranks.get(b) ?? 0) || score(b) - score(a));
    hint.replaceChildren(
      ...(filters.q
        ? results
            .slice(0, 7)
            .map((c) => new Option(c.name + ' · ' + (c.inventory?.total ?? 0) + ' 条', c.code))
        : recentSearches().map((q) => new Option(q, q))),
    );
    const suggestions = byId('suggestions');
    suggestions.replaceChildren();
    if (!results.length) {
      if (errors.length) suggestions.append(node('p', errors.join('；')));
      if (terms.length)
        for (const c of suggestCourses(catalog.courses, terms[0]).slice(0, 4))
          suggestions.append(anchor(c.name + ' ' + c.code, courseHref(c.code)));
      if (Object.keys(conditions).length)
        suggestions.append(
          anchor(
            '放宽条件，只查课程',
            '?' + new URLSearchParams({ q: terms.join('，'), status: 'all' }),
          ),
        );
    }
    return { results, hits, conditions, terms, textMode, errors };
  }
  return { restore, serialize, update };
}
export function markText(element, term) {
  if (!term) return;
  const text = element.textContent;
  const i = text.toLowerCase().indexOf(term.toLowerCase());
  if (i >= 0)
    element.replaceChildren(
      text.slice(0, i),
      node('mark', text.slice(i, i + term.length)),
      text.slice(i + term.length),
    );
}
export function directResult(course, r, term, conditions) {
  const item = node('li', null, 'course-item');
  const href = detailHref(course.code, { rid: r.id });
  const link = anchor(r.title, href, 'course-link');
  markText(link, term);
  item.append(
    link,
    node(
      'span',
      course.name + ' · ' + course.code + ' · ' + r.source_names.join('、'),
      'source-note',
    ),
  );
  const { access, direct, format } = conditions;
  const allowed = r.locations.filter((l) =>
    matchesResource({ ...r, locations: [l] }, { access, direct, format }),
  );
  const loc = allowed.find((l) => l.access === 'public') ?? allowed[0];
  if (!loc) return item;
  const url = safeExternalUrl(loc.download_url ?? loc.download_page ?? loc.page_url);
  if (url) {
    const a = anchor(
      loc.access === 'login' ? '原帖 · 需登录 ↗' : loc.download_url ? '打开文件 ↗' : '前往原站 ↗',
      url,
      'link-button',
    );
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    item.append(a);
  }
  return item;
}

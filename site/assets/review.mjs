import { progressOf } from './shelf.mjs';
import { action, anchor, criteria, facets, mountFields, node, testResource } from './discovery.mjs';
import { formatAcademicYear } from './search.mjs';

function examDate(resource) {
  const { years, academic_years, term } = resource.coverage;
  return [
    (academic_years ?? []).map(formatAcademicYear).join('、') ||
      (years ?? []).join('、') ||
      '年份待确认',
    resource.disputed ? '待复核' : { spring: '春', summer: '夏', fall: '秋' }[term],
  ]
    .filter(Boolean)
    .join(' ');
}
function matrix(items, focusRow) {
  const groups = new Map();
  for (const item of items) {
    const r = item.resource;
    if (item.hidden || r.type !== 'exams') continue;
    const label = [examDate(r), String(r.coverage.teacher ?? ''), r.coverage.class_label]
      .filter(Boolean)
      .join(' · ');
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(r);
  }
  const table = node('table', null, 'exam-grid');
  table.createCaption().textContent = '已收录试卷 · 点标题定位原条目，空白不表示未举行考试';
  const columns = ['期中', '期末', '其他 / 汇编'];
  const row = table.createTHead().insertRow();
  for (const name of ['学期与教学班', ...columns]) {
    const th = node('th', name);
    th.scope = 'col';
    row.append(th);
  }
  const body = table.createTBody();
  for (const [label, exams] of groups) {
    const tr = body.insertRow();
    const heading = node('th', label);
    heading.scope = 'row';
    tr.append(heading);
    const cells = columns.map((s) => {
      const cell = tr.insertCell();
      cell.dataset.label = s;
      return cell;
    });
    for (const r of exams) {
      const col = { midterm: 0, final: 1 }[r.coverage.exam_kind] ?? 2;
      const entry = action(r.title, () => focusRow(r.id));
      const label = [
        r.coverage.has_solutions ? '含解答' : '',
        r.locations.some((l) => l.access === 'public') ? '免登录' : '请查看访问条件',
      ]
        .filter(Boolean)
        .join(' · ');
      entry.append(node('small', label));
      cells[col].append(entry);
    }
  }
  return groups.size ? table : node('p', '当前条件下没有已收录试卷。');
}
export function courseTools(course, labels, toolbar, sections, update) {
  const params = new URLSearchParams(location.search);
  const rows = [...sections.querySelectorAll('[data-resource-item]')];
  const years = new Set(),
    academics = new Set();
  for (const r of course.resources) {
    for (const y of r.coverage.years) years.add(y);
    for (const y of r.coverage.academic_years ?? []) academics.add(y);
  }
  const options = (list) => Object.fromEntries([...list].map((s) => [s, s]));
  const panel = node('search', null, 'course-search');
  const tools = node('div', null, 'tools');
  const extra = node('details');
  extra.append(node('summary', '更多条件与复习设置'));
  const more = node('div', null, 'tools');
  extra.append(more);
  const fields = mountFields(more, params, {
    type: ['分类', Object.fromEntries(labels.type)],
    year: ['公历年', { ...options(years), unknown: '无公历年' }],
    exam_kind: facets.exam_kind,
    text: ['页内查找'],
  });
  const { exam_kind, text, academic, ...rest } = facets;
  const advanced = mountFields(more, params, {
    ...rest,
    academic: ['学年', options(academics)],
    progress: ['进度', { todo: '未做', done: '已做', corrected: '已订正', redo: '需要重做' }],
  });
  Object.assign(fields, advanced);
  const hasConditions = Object.keys(criteria(fields)).length > 0 || params.has('access');
  extra.open = hasConditions && !params.has('rid');
  extra.querySelector('summary').textContent = '筛选资料与复习设置';
  const grid = node('div', null, 'matrix');
  grid.hidden = true;
  const find = (id) =>
    rows.find((item) => item.resource.id === id) ??
    rows.find((item) => item.resource.legacy_ids?.includes(id));
  const focusRow = (id) => {
    const item = find(id);
    if (!item || item.hidden) return false;
    for (const old of rows) old.classList.remove('located');
    item.classList.add('located');
    item.tabIndex = -1;
    item.focus({ preventScroll: true });
    item.scrollIntoView({ block: 'center' });
    return true;
  };
  const matrixToggle = action('试卷矩阵', () => {
    grid.hidden = !grid.hidden;
    matrixToggle.setAttribute('aria-pressed', String(!grid.hidden));
    draw();
  });
  matrixToggle.setAttribute('aria-pressed', 'false');
  const hide = action('遮住独立答案', () => {
    hide.setAttribute('aria-pressed', String(sections.classList.toggle('blind-practice')));
  });
  hide.setAttribute('aria-pressed', 'false');
  const jump = action('跳到最近试卷', () => {
    const row = rows.find((n) => !n.hidden && n.resource.type === 'exams');
    if (row) focusRow(row.resource.id);
  });
  const disclosure = action('展开全部详情', () => {
    const open = disclosure.textContent.startsWith('展开');
    for (const item of rows) if (!item.hidden) item.showDetails(open);
    disclosure.textContent = open ? '收起全部详情' : '展开全部详情';
  });
  const clear = () => {
    for (const field of Object.values(fields)) field.value = '';
  };
  if (params.get('access')) fields.access.value = params.get('access');
  const reset = action('显示全部', () => {
    clear();
    grid.hidden = true;
    matrixToggle.setAttribute('aria-pressed', 'false');
    update(true);
  });
  if (years.size || course.resources.some((r) => r.type === 'exams')) {
    tools.append(
      matrixToggle,
      action('考前复习', () => {
        reset.click();
        fields.type.value = 'exams';
        fields.since.value = String(new Date().getFullYear() - 2);
        extra.open = false;
        grid.hidden = false;
        matrixToggle.setAttribute('aria-pressed', 'true');
        change();
      }),
    );
    more.append(hide, jump);
  }
  tools.append(reset);
  more.append(disclosure, anchor('回到顶部', '#main'));
  const shareFilters = action('复制当前条件', async () => {
    const href = location.href;
    try {
      await navigator.clipboard.writeText(href);
      status.textContent = '当前筛选链接已复制';
    } catch {
      window.prompt('请复制检索链接', href);
    }
  });
  more.append(shareFilters);
  const status = node('p', null, 'source-note');
  status.setAttribute('role', 'status');
  panel.append(tools, extra, status, grid);
  toolbar.after(panel);
  let active = { access: params.has('rid') ? '' : (params.get('access') ?? '') };
  function refresh() {
    const prior = active.access;
    active = criteria(fields);
    if ((prior ?? '') !== (active.access ?? ''))
      for (const row of rows) if (row.resource.locations.length > 1) row.chooseEntry(active.access);
    return Object.keys(active).length > 0;
  }
  function draw() {
    if (!grid.hidden) grid.replaceChildren(matrix(rows, focusRow));
    jump.disabled = !rows.some((n) => !n.hidden && n.resource.type === 'exams');
  }
  function accepts(item) {
    const r = item.resource;
    return (
      (!active.progress || progressOf(r.id) === active.progress) &&
      testResource(
        { ...r, source_names: r.locations.map((l) => labels.sourceNames.get(l.source_id)) },
        active,
      )
    );
  }
  function change() {
    const u = new URL(location.href);
    u.search = new URLSearchParams({ code: course.code, ...criteria(fields) });
    u.hash = '';
    history.replaceState(null, '', u);
    update(false);
  }
  panel.addEventListener('change', change);
  panel.addEventListener('input', (e) => {
    if (!e.isComposing && e.target.type === 'search') change();
  });
  sections.addEventListener('change', () => {
    if (active.progress) update(false);
  });
  const rid = params.get('rid');
  if (rid) {
    clear();
    requestAnimationFrame(() => {
      if (!focusRow(rid))
        status.textContent = '未找到这条资料，可能已经合并或下架。仍可浏览本课其他资料。';
    });
  }
  return {
    accepts,
    draw,
    refresh,
    clear,
    reset() {
      clear();
      history.replaceState(null, '', '?' + new URLSearchParams({ code: course.code }));
    },
    targeted: params.size > 1 || !!location.hash,
  };
}

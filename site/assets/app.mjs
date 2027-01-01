/**
 * 课程资料导航页面脚本。
 * 首页与详情页共用：按 body[data-page] 分派，所有外部文本都用 textContent 写入。
 */
import {
  accessMarker,
  canonicalUrlKey,
  courseDataPath,
  courseHref,
  courseResources,
  courseSummary,
  codeFromSearch,
  DEFAULT_PAGE_SIZE,
  filterCourses,
  formatAcademicYear,
  groupResourcesByType,
  isStale,
  LINK_STATUS_SYMBOL,
  linkHealth,
  normalizeResourceType,
  paginate,
  parseFilters,
  pickQuickCourses,
  resourceAcademicYears,
  RESOURCE_TYPE_IDS,
  resourceFacts,
  resourceLinkPlan,
  resourceMarkers,
  resourceNotes,
  resourceYears,
  safeExternalUrl,
  schemaFromCatalog,
  serializeFilters,
  STATUS_FILTER_IDS,
  STATUS_IDS,
} from './search.mjs';
import { classifyHealth, HEALTH_EVIDENCE_LABELS } from './health-evidence.mjs';

import {
  action,
  anchor,
  copyButton,
  detailHref,
  discovery,
  feedback,
  markText,
  sharing,
  directResult,
  semesterName,
} from './discovery.mjs';
import {
  courseButton,
  resourceButton,
  progressControl,
  pinnedCodes,
  rememberSearch,
  historyEnabled,
} from './shelf.mjs';
import { courseTools } from './review.mjs';
const HEALTH_NOW = Date.now();
const STORAGE_KEY_INDEX_STATUS = 'ustc-course-nav.index.status';
const STORAGE_KEY_INDEX_SEARCH = 'ustc-course-nav.index.search';
const DEFAULT_INDEX_STATUS = 'with';
const PERSISTED_INDEX_STATUSES = ['all', 'with', 'without'];
const STORAGE_KEY_COURSE_ONLY_SOLUTION = 'ustc-course-nav.course.only-solution';
const STORAGE_KEY_COURSE_ONLY_OPEN = 'ustc-course-nav.course.only-open';
const STORAGE_KEY_COURSE_VISITS = 'ustc-course-nav.course.visits';
const MAX_STORED_VISITS = 200;

function readIndexStatus() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY_INDEX_STATUS);
    return PERSISTED_INDEX_STATUSES.includes(stored) ? stored : DEFAULT_INDEX_STATUS;
  } catch {
    return DEFAULT_INDEX_STATUS;
  }
}

function saveIndexStatus(status) {
  if (!PERSISTED_INDEX_STATUSES.includes(status)) return;
  try {
    localStorage.setItem(STORAGE_KEY_INDEX_STATUS, status);
  } catch {
    // 存储不可用时仅在当前页生效。
  }
}

function readSavedIndexSearch() {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY_INDEX_SEARCH);
    if (!raw || !raw.startsWith('?')) return '';
    const normalized = new URLSearchParams(raw.slice(1)).toString();
    return normalized ? `?${normalized}` : '';
  } catch {
    return '';
  }
}

function saveIndexSearch(search) {
  try {
    const raw = typeof search === 'string' && search.startsWith('?') ? search.slice(1) : '';
    const normalized = raw ? new URLSearchParams(raw).toString() : '';
    if (normalized) sessionStorage.setItem(STORAGE_KEY_INDEX_SEARCH, `?${normalized}`);
    else sessionStorage.removeItem(STORAGE_KEY_INDEX_SEARCH);
  } catch {
    // 存储不可用时仅在当前页生效。
  }
}

function applySavedIndexBackLinks() {
  const savedSearch = readSavedIndexSearch();
  if (!savedSearch) return;
  for (const link of document.querySelectorAll(
    '.breadcrumb a[href="./"], #not-found a[href="./"]',
  )) {
    link.href = `./${savedSearch}`;
  }
}

function resourceHasSolution(resource) {
  return (
    resource?.coverage?.has_solutions === true ||
    (resource?.locations ?? []).some((location) => location?.role === 'solution')
  );
}

function readBoolPref(key, fallback) {
  try {
    const stored = localStorage.getItem(key);
    if (stored === 'true') return true;
    if (stored === 'false') return false;
    return fallback;
  } catch {
    return fallback;
  }
}

function saveBoolPref(key, value) {
  try {
    localStorage.setItem(key, value ? 'true' : 'false');
  } catch {
    // 存储不可用时仅在当前页生效。
  }
}

function readCourseVisits() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_COURSE_VISITS);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const visits = {};
    for (const [code, count] of Object.entries(parsed)) {
      if (typeof code === 'string' && code && Number.isSafeInteger(count) && count > 0) {
        visits[code] = count;
      }
    }
    return visits;
  } catch {
    return {};
  }
}

function recordCourseVisit(code) {
  if (!historyEnabled()) return;
  if (typeof code !== 'string' || !code) return;
  try {
    const navType = performance.getEntriesByType?.('navigation')?.[0]?.type;
    if (navType === 'reload' || navType === 'back_forward') return;
  } catch {
    // 不支持 Navigation Timing 时按正常访问计数。
  }
  try {
    const visits = readCourseVisits();
    visits[code] = (visits[code] ?? 0) + 1;
    const entries = Object.entries(visits)
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_STORED_VISITS);
    localStorage.setItem(STORAGE_KEY_COURSE_VISITS, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // 存储不可用时静默跳过。
  }
}

function el(tagName, className, text) {
  const node = document.createElement(tagName);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setText(node, text) {
  if (node && node.textContent !== text) node.textContent = text;
}

async function loadPageData(path, { allowMissing = false } = {}) {
  const response = await fetch(path, {
    cache: 'no-cache',
    headers: { accept: 'application/json' },
  });
  if (allowMissing && response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`页面数据请求失败：${path} (HTTP ${response.status})`);
  }
  const data = await response.json();
  if (data?.schema_version !== 1 || !Array.isArray(data.resource_types)) {
    throw new Error(`页面数据结构有误：${path}`);
  }
  return data;
}

function labelMap(items) {
  const map = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    if (item && typeof item.id === 'string') map.set(item.id, item.label ?? item.id);
  }
  return map;
}

/** 资料分类名称：旧分类 id 归一到五类正式分类，避免同一类别出现两套名称。 */
function resourceTypeLabelMap(items) {
  const map = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const id = normalizeResourceType(item?.id);
    if (id && !map.has(id)) map.set(id, item.label ?? id);
  }
  return map;
}

/** 资料分类下拉与名称共用五类正式分类；旧 catalog 也不会出现旧分类选项。 */
function resourceTypeItems(items) {
  const labels = resourceTypeLabelMap(items);
  return RESOURCE_TYPE_IDS.filter((id) => labels.has(id)).map((id) => ({
    id,
    label: labels.get(id),
  }));
}

function formatDate(value) {
  if (!value) return '';
  const time = Date.parse(value);
  if (Number.isNaN(time)) return String(value);
  return new Date(time).toISOString().slice(0, 10);
}

function showLoadError(message) {
  const errorBox = document.getElementById('load-error');
  if (!errorBox) return;
  errorBox.textContent = message;
  errorBox.hidden = false;
  const status = document.getElementById('result-status');
  if (status) status.textContent = '加载失败';
}

/**
 * 分别渲染仓库与网站统计；有统计日期但缺少昨日记录时明确提示。
 */
function renderSiteStats(stats) {
  const container = document.getElementById('site-stats');
  if (!container) return;
  const keys = [
    'repo_views_yesterday',
    'repo_views_14d',
    'site_views_yesterday',
    'site_total_views',
    'collected_at',
  ];
  const selfHosted = document.querySelector('[data-self-hosted-stats]') !== null;

  for (const key of keys) {
    if (selfHosted && (key === 'site_views_yesterday' || key === 'site_total_views')) continue;
    const item = container.querySelector(`[data-stat-item="${key}"]`);
    const valueNode = container.querySelector(`[data-stat-value="${key}"]`);
    if (!item || !valueNode) continue;
    const raw = stats?.[key];
    const date =
      key === 'repo_views_yesterday'
        ? stats?.repo_views_date_utc
        : key === 'site_views_yesterday'
          ? stats?.site_views_date_utc
          : null;
    const dateNode = item.querySelector('[data-stat-date]');
    if (dateNode) dateNode.textContent = date ? ` · ${date}` : '';
    if (key === 'collected_at' && raw) valueNode.dateTime = raw;
    if (
      key === 'collected_at' &&
      raw &&
      !stats.collected_at_beijing &&
      Number.isFinite(Date.parse(raw))
    )
      stats.collected_at_beijing = new Intl.DateTimeFormat('sv-SE', {
        dateStyle: 'short',
        timeStyle: 'medium',
        timeZone: 'Asia/Shanghai',
      }).format(new Date(raw));
    const text =
      key === 'collected_at'
        ? stats?.collected_at_beijing
        : Number.isSafeInteger(raw) && raw >= 0
          ? raw.toLocaleString('zh-CN')
          : date
            ? '暂无数据'
            : null;
    valueNode.textContent = text ?? '';
    item.hidden = !text;
  }
  container.hidden = !container.querySelector('[data-stat-item]:not([hidden])');
}

/* ============================== 首页 ============================== */

function initIndex(catalog) {
  const form = document.getElementById('filters');
  const qInput = document.getElementById('q');
  const typeSelect = document.getElementById('type');
  const yearGroup = document.getElementById('year-group');
  const yearSelect = document.getElementById('year');
  const tagToggleGroup = document.getElementById('tag-toggle-group');
  const tagToggle = document.getElementById('tag-toggle');
  const tagDrawer = document.getElementById('tag-drawer');
  const tagOptions = document.getElementById('tag-options');
  const tagCount = document.getElementById('tag-count');
  const courseList = document.getElementById('course-list');
  const pagination = document.getElementById('pagination');
  const prevPage = document.getElementById('prev-page');
  const nextPage = document.getElementById('next-page');
  const pageStatus = document.getElementById('page-status');
  const resultStatus = document.getElementById('result-status');
  const noResults = document.getElementById('no-results');
  const noResultsText = document.getElementById('no-results-text');
  const showWithoutBtn = document.getElementById('show-without-courses');
  const clearSearchButton = document.getElementById('clear-search');
  const searchWrap = qInput?.closest('.search-input-wrap') ?? null;
  const pageHero = document.querySelector('.page-hero');
  const searchSection = document.querySelector('main search');
  const heroPulse = document.getElementById('hero-pulse');
  const heroPulseText = document.getElementById('hero-pulse-text');
  const heroBrowseAll = document.getElementById('hero-browse-all');
  const heroQuickLinks = document.getElementById('hero-quick-links');
  const resultsSection = document.querySelector('.results');
  const siteFooter = document.querySelector('.site-footer');
  const resultsHeading = document.getElementById('results-heading');

  const schema = schemaFromCatalog(catalog);
  const kindLabels = labelMap(catalog.kinds);
  const typeLabels = resourceTypeLabelMap(catalog.resource_types);
  const tagLabels = labelMap(catalog.tags);

  function resolveIndexFilters(params) {
    const filters = parseFilters(params, schema);
    const hasExplicitStatus = STATUS_FILTER_IDS.includes(params.get('status'));
    if (!hasExplicitStatus) {
      filters.status = readIndexStatus();
    }
    return { filters, hasExplicitStatus };
  }

  populateSelect(typeSelect, '全部类型', resourceTypeItems(catalog.resource_types));
  buildTagOptions();

  const explore = discovery(form, catalog, readCourseVisits);
  const initialParams = new URLSearchParams(location.search);
  const pageInput = document.getElementById('go-page');
  const filtersPanel = document.getElementById('directory-tools');
  const narrow = window.matchMedia('(max-width: 48rem)');
  filtersPanel.open =
    !narrow.matches || initialParams.has('open') || document.body.dataset.mode === 'detailed';
  narrow.addEventListener('change', (e) => {
    if (!e.matches) filtersPanel.open = true;
  });
  let page = Number(initialParams.get('page')) || 1;
  let generation = 0;
  const returnKey = 'ustc-course-nav.index.return';
  courseList.addEventListener('click', (e) => {
    const link = e.target.closest('a[href*="course.html?"]');
    if (!link) return;
    const params = new URLSearchParams(location.search);
    if (!params.size) params.set('open', '1');
    saveIndexSearch('?' + params);
    try {
      sessionStorage.setItem(
        returnKey,
        JSON.stringify({ url: '?' + params, scroll: scrollY, href: link.href }),
      );
    } catch {}
  });
  const { filters: initial, hasExplicitStatus: hasInitialExplicitStatus } =
    resolveIndexFilters(initialParams);
  let currentFilters = initial;
  applyControls(initial);
  updateYearOptions();
  yearSelect.value = initial.year;
  if (initialParams.has('access')) {
    const savedStatus = readIndexStatus();
    const url = new URL(location.href);
    url.search = serializeFilters(initial, undefined, {
      defaultStatus:
        !hasInitialExplicitStatus && savedStatus === DEFAULT_INDEX_STATUS
          ? DEFAULT_INDEX_STATUS
          : '',
    }).toString();
    history.replaceState(null, '', url);
  }
  saveIndexSearch(location.search);
  const hasInitialUrlFilters =
    hasInitialExplicitStatus || serializeFilters({ ...initial, status: 'all' }).toString() !== '';
  const isInitiallyDetailed = document.body.dataset.mode === 'detailed';
  document.body.dataset.hero =
    !hasInitialUrlFilters && !isInitiallyDetailed && !initialParams.size ? 'centered' : 'expanded';

  if (heroPulse && heroPulseText) {
    const { courses: courseTotal, with_resources: withTotal, resources: resTotal } = catalog.counts;
    heroPulseText.textContent = `涵盖 ${courseTotal.toLocaleString('zh-CN')} 门本科课 · ${withTotal.toLocaleString('zh-CN')} 门已收资料 · 共 ${resTotal.toLocaleString('zh-CN')} 条`;
    heroPulse.hidden = false;
  }

  function renderHeroQuickLinks() {
    if (!heroQuickLinks) return;
    const pins = pinnedCodes()
      .map((code) => catalog.courses.find((c) => c.code === code))
      .filter(Boolean)
      .slice(0, 6);
    const quickCourses = [
      ...new Set([
        ...pins,
        ...pickQuickCourses(catalog.courses, historyEnabled() ? readCourseVisits() : {}, 6),
      ]),
    ].slice(0, 6);
    if (quickCourses.length > 0) {
      const quickFrag = document.createDocumentFragment();
      quickFrag.append(el('span', 'hero-quick-label', '课程直达：'));
      for (const course of quickCourses) {
        const chip = el('a', 'hero-quick-chip');
        chip.href = courseHref(course.code);
        chip.append(el('span', 'hero-quick-code', course.code), el('span', null, course.name));
        quickFrag.append(chip);
      }
      heroQuickLinks.replaceChildren(quickFrag);
      heroQuickLinks.hidden = false;
    } else {
      heroQuickLinks.replaceChildren();
      heroQuickLinks.hidden = true;
    }
  }

  renderHeroQuickLinks();

  document.addEventListener('keydown', (event) => {
    if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
    const active = document.activeElement;
    if (
      active &&
      (active.tagName === 'INPUT' ||
        active.tagName === 'TEXTAREA' ||
        active.tagName === 'SELECT' ||
        active.isContentEditable)
    ) {
      return;
    }
    if (document.querySelector('dialog[open]')) return;
    event.preventDefault();
    expandHero();
    qInput.focus();
  });

  render(initial, { sync: false });

  let debounceTimer = 0;

  function expandHero({ animate = true } = {}) {
    if (document.body.dataset.hero !== 'centered') return;
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const heroBefore = pageHero?.getBoundingClientRect().top ?? 0;
    const searchBefore = searchSection?.getBoundingClientRect().top ?? 0;

    document.body.dataset.hero = 'expanded';
    render(currentFilters, { sync: false });
    if (!animate || reduceMotion) return;
    const timing = { duration: 360, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' };
    if (pageHero?.animate) {
      const dy = heroBefore - pageHero.getBoundingClientRect().top;
      if (Math.abs(dy) > 1) {
        pageHero.animate(
          [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
          timing,
        );
      }
    }
    if (searchSection?.animate) {
      const dy = searchBefore - searchSection.getBoundingClientRect().top;
      if (Math.abs(dy) > 1) {
        searchSection.animate(
          [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
          timing,
        );
      }
    }
    for (const node of [resultsSection, siteFooter]) {
      if (node?.animate) {
        node.animate(
          [
            { opacity: 0, transform: 'translateY(14px)' },
            { opacity: 1, transform: 'translateY(0)' },
          ],
          { duration: 320, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'backwards' },
        );
      }
    }
  }

  qInput.addEventListener('focus', () => expandHero());
  if (searchWrap) {
    searchWrap.addEventListener('pointerdown', () => expandHero());
    searchWrap.addEventListener('click', () => expandHero());
  }
  if (heroBrowseAll) {
    heroBrowseAll.addEventListener('click', () => {
      expandHero();
      const all = { ...currentFilters, status: 'all' };
      applyControls(all);
      page = 1;
      render(all, { sync: true, push: true });
      if (resultsHeading) resultsHeading.focus();
    });
  }
  window.addEventListener('ustc-mode-change', (event) => {
    if (event.detail?.mode === 'detailed') {
      expandHero();
      filtersPanel.open = true;
    }
  });

  if (tagToggle) {
    tagToggle.addEventListener('click', () => {
      const isOpen = tagDrawer?.dataset.open === 'true';
      setTagDrawerOpen(!isOpen);
    });
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (composing) return;
    expandHero();
    window.clearTimeout(debounceTimer);
    page = 1;
    const filters = readFilters();
    if (filters.q) rememberSearch(filters.q);
    if (narrow.matches) filtersPanel.open = false;
    render(filters, { sync: true, push: true });
    if (resultsHeading) resultsHeading.focus();
  });

  form.addEventListener('reset', () => {
    window.clearTimeout(debounceTimer);
    window.setTimeout(() => {
      yearSelect.value = 'all';
      setTagDrawerOpen(false);
      updateTagCount();
      updateYearOptions();
      saveIndexStatus(DEFAULT_INDEX_STATUS);
      page = 1;
      const filters = readFilters();
      render(filters, { sync: true });
    }, 0);
    qInput.focus();
  });

  form.addEventListener('change', (event) => {
    if (event.target === qInput) return;
    expandHero();
    if (event.target === yearSelect && typeSelect.value !== 'exams') return;
    window.clearTimeout(debounceTimer);
    if (event.target === typeSelect) yearSelect.value = 'all';
    updateYearOptions();
    updateTagCount();
    page = 1;
    const filters = readFilters();
    if (event.target?.name === 'status') {
      saveIndexStatus(filters.status);
    }
    render(filters, { sync: true });
  });

  let composing = false;
  qInput.addEventListener('compositionstart', () => {
    composing = true;
    clearTimeout(debounceTimer);
  });
  qInput.addEventListener('compositionend', () => {
    composing = false;
    qInput.dispatchEvent(new Event('input'));
  });
  qInput.addEventListener('input', (event) => {
    if (composing || event.isComposing) return;
    expandHero();
    syncSearchWrapState();
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => {
      page = 1;
      const filters = readFilters();
      render(filters, { sync: true });
    }, 250);
  });

  if (clearSearchButton) {
    clearSearchButton.addEventListener('click', () => {
      window.clearTimeout(debounceTimer);
      form.reset();
    });
  }

  if (showWithoutBtn) {
    showWithoutBtn.addEventListener('click', () => {
      const withoutInput = form.querySelector('input[name="status"][value="without"]');
      if (withoutInput) withoutInput.checked = true;
      page = 1;
      const filters = readFilters();
      saveIndexStatus(filters.status);
      render(filters, { sync: true });
      if (resultsHeading) resultsHeading.focus();
    });
  }

  window.addEventListener('popstate', () => {
    window.clearTimeout(debounceTimer);
    const params = new URLSearchParams(location.search);
    page = Number(params.get('page')) || 1;
    explore.restore(params);
    saveIndexSearch(location.search);
    const { filters, hasExplicitStatus } = resolveIndexFilters(
      new URLSearchParams(location.search),
    );
    if (hasExplicitStatus || serializeFilters({ ...filters, status: 'all' }).toString() !== '') {
      expandHero({ animate: false });
    }
    applyControls(filters);
    updateYearOptions();
    yearSelect.value = filters.year;
    render(filters, { sync: false });
  });

  window.addEventListener('pageshow', (event) => {
    if (event.persisted) renderHeroQuickLinks();
  });

  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key === STORAGE_KEY_COURSE_VISITS) {
      renderHeroQuickLinks();
    }
    if (event.key === null || event.key === STORAGE_KEY_INDEX_STATUS) {
      const params = new URLSearchParams(location.search);
      if (!STATUS_FILTER_IDS.includes(params.get('status'))) {
        const nextFilters = { ...(currentFilters ?? initial), status: readIndexStatus() };
        page = 1;
        applyControls(nextFilters);
        yearSelect.value = nextFilters.year;
        render(nextFilters, { sync: false });
      }
    }
  });

  if (prevPage) prevPage.addEventListener('click', () => changePage(-1));
  if (nextPage) nextPage.addEventListener('click', () => changePage(1));

  pageInput.addEventListener('change', () => changePage((pageInput.valueAsNumber || 1) - page));
  function changePage(delta) {
    page += delta;
    render(currentFilters ?? initial, { sync: true, push: true });
    resultsHeading.focus();
    resultsHeading.scrollIntoView({ block: 'start' });
  }

  function populateSelect(select, allLabel, items) {
    const all = el('option', null, allLabel);
    all.value = 'all';
    select.replaceChildren(all);
    for (const item of Array.isArray(items) ? items : []) {
      const option = el('option', null, item.label ?? item.id);
      option.value = item.id;
      select.append(option);
    }
  }

  function setTagDrawerOpen(open) {
    if (!tagDrawer || !tagToggle) return;
    const next = Boolean(open);
    tagDrawer.dataset.open = next ? 'true' : 'false';
    tagDrawer.inert = !next;
    tagToggle.setAttribute('aria-expanded', String(next));
  }

  function buildTagOptions() {
    const tags = Array.isArray(catalog.tags) ? catalog.tags : [];
    if (tags.length === 0) {
      if (tagToggleGroup) tagToggleGroup.hidden = true;
      if (tagDrawer) tagDrawer.hidden = true;
      return;
    }
    if (tagToggleGroup) tagToggleGroup.hidden = false;
    if (tagDrawer) tagDrawer.hidden = false;
    const fragment = document.createDocumentFragment();
    for (const tag of tags) {
      const label = el('label', 'tag-option');
      const input = el('input');
      input.type = 'checkbox';
      input.name = 'tag';
      input.value = tag.id;
      input.id = `tag-${tag.id}`;
      label.htmlFor = input.id;
      const textSpan = el('span', 'tag-option-label', tag.label ?? tag.id);
      label.append(input, textSpan);
      fragment.append(label);
    }
    tagOptions.replaceChildren(fragment);
    setTagDrawerOpen(false);
    updateTagCount();
  }

  /** 学科折叠标题上的已选数量；未选择时不显示。 */
  function updateTagCount() {
    if (!tagCount) return;
    const count = form.querySelectorAll('input[name="tag"]:checked').length;
    tagCount.textContent = count > 0 ? `已选 ${count} 项` : '';
    tagCount.hidden = count === 0;
  }

  function updateYearOptions() {
    if (typeSelect.value !== 'exams') {
      yearGroup.hidden = true;
      yearSelect.disabled = true;
      return;
    }
    yearGroup.hidden = false;
    yearSelect.disabled = false;
    const previous = yearSelect.value;
    const info = catalog.exam_years;
    const fragment = document.createDocumentFragment();
    const all = el('option', null, '全部年份');
    all.value = 'all';
    fragment.append(all);
    for (const year of info.years) {
      const option = el('option', null, `${year} 年`);
      option.value = String(year);
      fragment.append(option);
    }
    if (info.unknown) {
      const option = el('option', null, '年份待确认');
      option.value = 'unknown';
      fragment.append(option);
    }
    yearSelect.replaceChildren(fragment);
    yearSelect.value = [...yearSelect.options].some((option) => option.value === previous)
      ? previous
      : 'all';
  }

  function readFilters() {
    const data = new FormData(form);
    const params = new URLSearchParams();
    const query = qInput.value;
    if (query) params.set('q', query);
    const kind = data.get('kind');
    if (typeof kind === 'string') params.set('kind', kind);
    const type = data.get('type');
    if (typeof type === 'string') params.set('type', type);
    if (type === 'exams' && yearSelect.value !== 'all') params.set('year', yearSelect.value);
    const statuses = data
      .getAll('status')
      .filter((value) => typeof value === 'string' && STATUS_IDS.includes(value));
    if (statuses.length === 1) params.set('status', statuses[0]);
    if (statuses.length === 0) params.set('status', 'none');
    for (const tag of data.getAll('tag')) {
      if (typeof tag === 'string' && tag) params.append('tag', tag);
    }
    return parseFilters(params, schema);
  }

  function applyControls(filters) {
    qInput.value = filters.q;
    const kindInput = form.querySelector(`input[name="kind"][value="${filters.kind}"]`);
    if (kindInput) kindInput.checked = true;
    typeSelect.value = filters.type;
    for (const input of form.querySelectorAll('input[name="status"]')) {
      input.checked = filters.status === 'all' || filters.status === input.value;
    }
    for (const input of form.querySelectorAll('input[name="tag"]')) {
      input.checked = filters.tags.includes(input.value);
    }
    updateTagCount();
    if (filters.tags.length > 0) setTagDrawerOpen(true);
  }

  function syncSearchWrapState(active = false) {
    if (!searchWrap) return;
    if (active || qInput.value.length > 0) searchWrap.dataset.hasValue = 'true';
    else delete searchWrap.dataset.hasValue;
  }

  function render(filters, { sync = true, push = false } = {}) {
    currentFilters = filters;
    const request = ++generation;
    const model = explore.update(filters);
    const errorBox = document.getElementById('load-error');
    errorBox.hidden = true;
    if (model.loading) {
      resultStatus.textContent = '正在查找资料…';
      courseList.replaceChildren();
      pagination.hidden = true;
      noResults.hidden = true;
      model.loading.then(
        () => {
          if (request === generation) render(filters, { sync, push });
        },
        () => {
          if (request !== generation) return;
          resultStatus.textContent = '资料索引加载失败';
          errorBox.hidden = false;
          errorBox.replaceChildren(
            action('重新加载资料', () => render(filters, { sync, push })),
            anchor('返回课程检索', './'),
          );
        },
      );
      return;
    }
    const { results, hits, conditions, terms, textMode } = model;
    const rows = textMode ? results.flatMap((c) => hits.get(c.code).map((r) => [c, r])) : results;
    const paged = paginate(rows, page, DEFAULT_PAGE_SIZE);
    page = paged.page;
    pageInput.value = page;
    pageInput.max = paged.totalPages;
    const fragment = document.createDocumentFragment();
    for (const row of paged.items) {
      if (textMode) {
        fragment.append(directResult(...row, terms[0], conditions));
        continue;
      }
      const course = row;
      const item = renderCourseItem(course, { kindLabels, tagLabels, typeLabels }, conditions);
      const found = hits.get(course.code);
      if (found) item.append(el('span', 'badge with', '匹配 ' + found.length + ' 条'));
      for (const label of item.querySelectorAll('.course-name,.course-code'))
        markText(label, terms[0]);
      fragment.append(item);
    }
    if (!sync) {
      try {
        const state = JSON.parse(sessionStorage.getItem(returnKey));
        if (state?.url === location.search) {
          sessionStorage.removeItem(returnKey);
          requestAnimationFrame(() => {
            [...courseList.querySelectorAll('a')]
              .find((a) => a.href === state.href)
              ?.focus({ preventScroll: true });
            scrollTo(0, state.scroll);
          });
        }
      } catch {}
    }
    courseList.replaceChildren(fragment);

    if (pagination) {
      pagination.hidden = paged.total === 0 || paged.totalPages <= 1;
      prevPage.disabled = paged.page <= 1;
      nextPage.disabled = paged.page >= paged.totalPages;
      setText(pageStatus, `第 ${paged.page} / ${paged.totalPages} 页，共 ${paged.total} 门`);
    }

    const total = catalog.counts.courses;
    const allWithTotal = catalog.counts.with_resources;
    const withCount = results.filter((course) => course.has_resources).length;
    const hiddenWithoutMatches =
      filters.status === 'with'
        ? filterCourses(catalog.courses, { ...filters, status: 'without' }).length
        : 0;
    const hasOtherFilters = Boolean(
      filters.q || filters.kind !== 'all' || filters.tags.length > 0 || filters.type !== 'all',
    );
    const active = hasOtherFilters || filters.status !== readIndexStatus();
    syncSearchWrapState(active);

    let statusText;
    if (filters.status === 'none') {
      statusText = '未显示课程';
    } else if (results.length === 0) {
      if (total === 0) statusText = '课程目录为空';
      else if (hiddenWithoutMatches > 0) statusText = '没有符合条件的已收录课程';
      else statusText = '没有符合条件的课程';
    } else if (!hasOtherFilters && filters.status === 'with') {
      statusText = `已显示 ${results.length} 门已收录课程，另有 ${total - withCount} 门暂未收录`;
    } else if (filters.status === 'with') {
      statusText =
        hiddenWithoutMatches > 0
          ? `找到 ${results.length} 门已收录课程（另有 ${hiddenWithoutMatches} 门匹配课程暂未收录）`
          : `找到 ${results.length} 门已收录课程`;
    } else if (filters.status === 'without') {
      statusText = `找到 ${results.length} 门暂未收录课程`;
    } else if (hasOtherFilters) {
      statusText = `找到 ${results.length} 门课程，其中 ${withCount} 门已收资料`;
    } else {
      statusText = `共 ${total} 门课程，${allWithTotal} 门已收资料，${total - allWithTotal} 门暂未收录`;
    }
    setText(resultsHeading, textMode ? '资料列表' : '课程列表');
    if (textMode && rows.length) {
      statusText = '找到 ' + rows.length + ' 条资料，来自 ' + results.length + ' 门课程';
      pageStatus.textContent =
        '第 ' + page + ' / ' + paged.totalPages + ' 页，共 ' + rows.length + ' 条';
    } else if (hits.size) statusText = '找到 ' + results.length + ' 门匹配课程';
    setText(resultStatus, statusText);

    const empty = results.length === 0;
    noResults.hidden = !empty;
    if (showWithoutBtn) {
      showWithoutBtn.hidden = !(empty && hiddenWithoutMatches > 0);
    }
    if (empty) {
      if (filters.status === 'none') {
        setText(noResultsText, '请至少勾选「已收录」或「暂未收录」中的一项。');
      } else if (hiddenWithoutMatches > 0) {
        setText(
          noResultsText,
          `有匹配课程尚未收录资料（共 ${hiddenWithoutMatches} 门），当前筛选仅显示已收录课程。`,
        );
      } else if (hasOtherFilters || filters.status !== 'all') {
        setText(
          noResultsText,
          `没有找到符合条件的课程（${describeFilters(filters, { kindLabels, tagLabels, typeLabels })}），试试放宽条件。`,
        );
      } else {
        setText(noResultsText, '课程目录暂时为空，请稍后刷新重试。');
      }
    }

    if (sync) {
      const savedStatus = readIndexStatus();
      const params = serializeFilters(filters, undefined, {
        defaultStatus: savedStatus === DEFAULT_INDEX_STATUS ? DEFAULT_INDEX_STATUS : '',
      });
      explore.serialize(params);
      if (page > 1) params.set('page', page);
      const url = new URL(location.href);
      url.search = params.toString();
      if (push) history.pushState(null, '', url);
      else history.replaceState(null, '', url);
      saveIndexSearch(url.search);
    }
  }
}

function describeFilters(filters, labels) {
  const parts = [];
  if (filters.q) parts.push(`关键词「${filters.q}」`);
  if (filters.kind !== 'all')
    parts.push(`类别「${labels.kindLabels.get(filters.kind) ?? filters.kind}」`);
  if (filters.tags.length > 0) {
    parts.push(`学科「${filters.tags.map((tag) => labels.tagLabels.get(tag) ?? tag).join('、')}」`);
  }
  if (filters.type !== 'all') {
    const typeLabel = labels.typeLabels.get(filters.type) ?? filters.type;
    parts.push(
      filters.year === 'all'
        ? `资料类型「${typeLabel}」`
        : `资料类型「${typeLabel}」、年份「${filters.year === 'unknown' ? '待确认' : `${filters.year} 年`}」`,
    );
  }
  if (filters.status === 'with') parts.push('仅已收录');
  if (filters.status === 'without') parts.push('仅暂未收录');
  if (filters.status === 'none') parts.push('未勾选资料情况');
  return parts.join('、');
}

function renderCourseItem(course, labels, conditions) {
  const summary = courseSummary(course, labels.typeLabels);
  const hasRes = summary.total > 0;
  const item = el('li', `course-item ${hasRes ? 'has-resources' : 'no-resources'}`);

  const top = el('div', 'course-top');
  const link = el('a', 'course-link');
  link.href = detailHref(course.code, conditions);
  link.append(el('span', 'course-code', course.code), el('span', 'course-name', course.name));
  const status = el('span', `badge ${hasRes ? 'with' : 'without'}`);
  status.textContent = hasRes ? '已收录' : '暂未收录';
  top.append(link, status, courseButton(course));
  item.append(top);

  const kindText = labels.kindLabels.get(course.kind);
  const tagNames = (course.tags ?? [])
    .map((tag) => labels.tagLabels.get(tag) ?? tag)
    .filter(Boolean);
  if (course.kind || tagNames.length > 0) {
    const submeta = el('div', 'course-submeta');
    if (course.kind) {
      const kindBadge = el('span', 'badge kind', kindText ?? course.kind);
      kindBadge.dataset.kind = course.kind;
      submeta.append(kindBadge);
    }
    if (tagNames.length > 0) {
      submeta.append(el('span', 'meta-taxonomy', tagNames.join(' / ')));
    }
    item.append(submeta);
  }

  const hasYears = summary.examYears.length > 0 || summary.hasUnknownExamYear;
  if (hasRes || hasYears) {
    const inventory = el('div', 'course-inventory');
    if (hasRes) {
      const typesRow = el('div', 'inventory-types');
      typesRow.append(el('span', 'inventory-total', `资料 ${summary.total} 条`));
      for (const entry of summary.types) {
        const chip = anchor('', detailHref(course.code, { type: entry.type }), 'inventory-type');
        chip.append(
          document.createTextNode(`${entry.label} `),
          el('strong', null, String(entry.count)),
        );
        typesRow.append(chip);
      }
      if (course.inventory.open)
        typesRow.append(
          anchor(
            '免登录 ' + course.inventory.open,
            detailHref(course.code, { access: 'public' }),
            'inventory-type',
          ),
        );
      if (course.inventory.solutions)
        typesRow.append(
          anchor(
            '含解答 ' + course.inventory.solutions,
            detailHref(course.code, { type: 'exams', solution: 'yes' }),
            'inventory-type',
          ),
        );
      inventory.append(typesRow);
    }
    if (hasYears) {
      const yearsRow = el('div', 'course-years-row');
      yearsRow.append(el('span', 'years-prefix', '试题年份'));
      const years = el('span', 'years-list');
      for (const year of summary.examYears)
        years.append(anchor(String(year), detailHref(course.code, { type: 'exams', year })), ' ');
      for (const academic of course.inventory.academic ?? [])
        years.append(
          anchor(
            formatAcademicYear(academic),
            detailHref(course.code, { type: 'exams', academic }),
          ),
          ' ',
        );
      if (course.inventory.undated) years.append('待确认');
      if (summary.examYears.length > 6) {
        const more = el('details');
        more.append(
          el(
            'summary',
            null,
            summary.examYears.at(-1) +
              '—' +
              summary.examYears[0] +
              ' · ' +
              summary.examYears.length +
              ' 个公历年',
          ),
          years,
        );
        yearsRow.append(more);
      } else yearsRow.append(years);
      inventory.append(yearsRow);
    }
    item.append(inventory);
  }

  return item;
}

/* ============================== 课程详情 ============================== */

function initCoursePage(catalog, code) {
  const title = document.getElementById('course-title');
  const meta = document.getElementById('course-meta');
  const status = document.getElementById('course-status');
  const toolbar = document.getElementById('course-toolbar');
  const sectionNav = document.getElementById('section-nav');
  const quickFilters = document.getElementById('course-quick-filters');
  const content = document.getElementById('course-content');
  const sections = document.getElementById('resource-sections');
  const notFound = document.getElementById('not-found');

  const course = catalog?.course;

  if (!course) {
    if (notFound) notFound.hidden = false;
    if (content) content.hidden = true;
    if (toolbar) toolbar.hidden = true;
    if (sectionNav) sectionNav.hidden = true;
    if (quickFilters) quickFilters.hidden = true;
    if (title) title.textContent = '未找到该课程';
    if (meta) meta.textContent = code ? `课程代码：${code}` : '未指定课程代码';
    if (status) {
      status.textContent = '';
      status.hidden = true;
    }
    document.title = '未找到该课程 · 也西书架';
    return;
  }

  document.title = `${course.code} ${course.name} · 也西书架`;
  recordCourseVisit(course.code);
  if (title) {
    title.replaceChildren(
      el('span', 'course-title-code', course.code),
      document.createTextNode(' '),
      el('span', 'course-title-name', course.name),
    );
  }
  if (notFound) notFound.hidden = true;
  if (content) content.hidden = false;

  const labels = {
    kind: labelMap(catalog.kinds),
    tag: labelMap(catalog.tags),
    type: resourceTypeLabelMap(catalog.resource_types),
    examKind: labelMap(catalog.exam_kinds),
    examForm: labelMap(catalog.exam_forms),
    access: labelMap(catalog.access),
    links: catalog.links,
    sourceNames: new Map(Object.entries(catalog.sources)),
  };

  if (meta) {
    meta.replaceChildren();
    let hasMeta = false;
    const kindText = labels.kind.get(course.kind);
    if (kindText) {
      const kindPill = el('span', 'meta-pill kind-pill', kindText);
      if (course.kind) kindPill.dataset.kind = course.kind;
      meta.append(kindPill);
      hasMeta = true;
    }
    const tags = (course.tags ?? []).map((tag) => labels.tag.get(tag) ?? tag).filter(Boolean);
    if (tags.length > 0) {
      if (hasMeta) meta.append(spanSep());
      tags.forEach((tag, idx) => {
        if (idx > 0) meta.append(document.createTextNode(' '));
        meta.append(el('span', 'meta-pill tag-pill', tag));
      });
    }
  }

  labels.course = course;
  const courseActions = el('div', 'tools');
  const share = el('details', 'response');
  const controls = sharing(course);
  controls.prepend(copyButton('复制课号', () => course.code));
  if (course.has_resources)
    controls.append(anchor('订阅', 'feeds/course-' + encodeURIComponent(course.code) + '.atom'));
  share.append(el('summary', null, '分享与订阅'), controls);
  courseActions.append(courseButton(course), share, feedback(course));
  document.querySelector('.page-top-bar').append(courseActions);
  const historyInfo = course.history;
  if (historyInfo?.terms?.length)
    meta.append(
      el('span', 'source-note', '开课记录：' + historyInfo.terms.map(semesterName).join('、')),
    );
  if (historyInfo?.related?.length) {
    const related = el('details', 'response');
    related.append(el('summary', null, '相关课程与替代关系 · ' + historyInfo.related.length));
    const list = el('ul');
    for (const row of historyInfo.related) {
      const li = el('li');
      const label =
        {
          replaces: '本课可替代',
          replaced_by: '本课可由以下课程替代',
          interchangeable: '替代池双向记录',
          candidate_predecessor: '同名历史课号（关系待核实）',
          candidate_successor: '同名后续课号（关系待核实）',
        }[row.relation] ?? row.relation;
      li.append(
        label + '：',
        row.listed
          ? anchor(row.code + ' ' + row.name, courseHref(row.code))
          : row.code + ' ' + (row.name ?? ''),
      );
      if (safeExternalUrl(row.evidence_url))
        li.append(' · ', anchor('教务处依据', row.evidence_url));
      list.append(li);
    }
    related.append(
      el('p', 'source-note', '替代关系不代表试卷通用，适用范围以具体培养方案为准。'),
      list,
    );
    meta.append(related);
  }
  const resources = courseResources(course);
  const groups = groupResourcesByType(resources, labels.type).filter(
    (group) => group.resources.length > 0,
  );
  const summary = groups.length > 0 ? courseSummary(course, labels.type) : null;
  const examYearParts = [];
  if (summary) {
    const yearText = summary.examYears.map((year) => `${year} 年`).join('、');
    if (yearText)
      examYearParts.push(
        summary.examYears.length > 4
          ? '试题覆盖 ' + summary.examYears.length + ' 个公历年'
          : '试题年份：' + yearText,
      );
    const exams = resources.filter((r) => r.type === 'exams');
    const academic = [...new Set(exams.flatMap(resourceAcademicYears))];
    if (academic.length)
      examYearParts.push(
        academic.length > 2
          ? '另有 ' + academic.length + ' 个学年标注'
          : academic.map(formatAcademicYear).join('、'),
      );
    if (exams.some((r) => !resourceYears(r).length && !resourceAcademicYears(r).length)) {
      examYearParts.push(yearText ? '部分试题年份待确认' : '试题年份待确认');
    }
  }

  function updateCourseStatus(visibleTotal) {
    if (!status) return;
    if (!summary) {
      // 完全无资料时只展示一个空态，不再逐个类别重复「暂无」。
      status.textContent = '';
      status.hidden = true;
      return;
    }
    status.hidden = false;
    const isFiltered =
      filterState.onlySolution || filterState.onlyOpen || visibleTotal !== summary.total;
    const lead = isFiltered
      ? `当前显示 ${visibleTotal} / 共 ${summary.total} 条资料`
      : `共 ${summary.total} 条资料`;
    status.textContent = [lead, ...examYearParts].join(' · ');
  }

  const showSectionNav = groups.length > 1;
  if (sectionNav) {
    if (showSectionNav) {
      const navFrag = document.createDocumentFragment();
      for (const group of groups) {
        const anchor = el('a', 'section-nav-link');
        anchor.href = `#section-${group.type}`;
        anchor.dataset.sectionType = group.type;
        anchor.append(
          document.createTextNode(group.label ?? group.type),
          document.createTextNode(' '),
          el('span', 'section-nav-count', String(group.resources.length)),
        );
        navFrag.append(anchor);
      }
      sectionNav.replaceChildren(navFrag);
      sectionNav.hidden = false;
    } else {
      sectionNav.replaceChildren();
      sectionNav.hidden = true;
    }
  }

  const isOpenResource = (resource) =>
    (resource?.locations ?? []).some(
      (location) => location?.access === 'public' && location.role !== 'solution',
    );
  const hasSol = resources.some(resourceHasSolution);
  const hasNoSol = resources.some((resource) => !resourceHasSolution(resource));
  const hasOpen = resources.some(isOpenResource);
  const hasClosed = resources.some((resource) => !isOpenResource(resource));
  const showSolFilter = hasSol && hasNoSol;
  const showOpenFilter = hasOpen && hasClosed;
  let review;
  const targeted = new URLSearchParams(location.search).size > 1 || !!location.hash;
  const filterState = {
    onlySolution:
      showSolFilter && !targeted && readBoolPref(STORAGE_KEY_COURSE_ONLY_SOLUTION, false),
    onlyOpen: showOpenFilter && !targeted && readBoolPref(STORAGE_KEY_COURSE_ONLY_OPEN, false),
  };

  function syncQuickFilters() {
    if (!sections) return;
    review?.refresh();
    let totalVisible = 0;
    let visibleSectionsCount = 0;
    const visibleByType = new Map();
    for (const sec of sections.querySelectorAll('.resource-type')) {
      let visibleInSec = 0;
      const visibleByYear = new Map();
      for (const item of sec.querySelectorAll('[data-resource-item]')) {
        const solOk = !filterState.onlySolution || item.dataset.hasSolution === 'true';
        const openOk = !filterState.onlyOpen || item.dataset.isOpen === 'true';
        const show = solOk && openOk && (!review || review.accepts(item));
        item.hidden = !show;
        if (show) {
          visibleInSec += 1;
          totalVisible += 1;
          const bucket = item.dataset.yearBucket;
          if (bucket !== undefined) visibleByYear.set(bucket, (visibleByYear.get(bucket) ?? 0) + 1);
        }
      }
      for (const divider of sec.querySelectorAll('.year-divider')) {
        const countInBucket = visibleByYear.get(divider.dataset.yearGroup) ?? 0;
        divider.hidden = countInBucket === 0;
        const dividerCount = divider.querySelector('.year-divider-count');
        if (dividerCount) dividerCount.textContent = `${countInBucket} 条`;
      }
      const typeCount = sec.querySelector('.type-count');
      if (typeCount) typeCount.textContent = `${visibleInSec} 条`;
      sec.hidden = visibleInSec === 0;
      if (visibleInSec > 0) visibleSectionsCount += 1;
      if (sec.dataset.type) visibleByType.set(sec.dataset.type, visibleInSec);
    }
    if (sectionNav && showSectionNav) {
      for (const anchor of sectionNav.querySelectorAll('.section-nav-link')) {
        const type = anchor.dataset.sectionType;
        const count = type ? (visibleByType.get(type) ?? 0) : 0;
        anchor.hidden = count === 0;
        const navCount = anchor.querySelector('.section-nav-count');
        if (navCount) navCount.textContent = String(count);
      }
      sectionNav.hidden = visibleSectionsCount === 0;
    }
    updateCourseStatus(totalVisible);
    review?.draw();
    const filterEmpty = document.getElementById('course-filter-empty');
    if (filterEmpty) {
      filterEmpty.hidden = totalVisible > 0 || groups.length === 0;
    }
  }

  let solBtn = null;
  let openBtn = null;
  if (quickFilters) {
    quickFilters.replaceChildren();
    if (showSolFilter || showOpenFilter) {
      if (showSolFilter) {
        solBtn = el('button', 'quick-filter-pill', '仅看含解答');
        solBtn.type = 'button';
        solBtn.dataset.filterKind = 'only-solution';
        solBtn.setAttribute('aria-pressed', String(filterState.onlySolution));
        solBtn.addEventListener('click', () => {
          filterState.onlySolution = !filterState.onlySolution;
          saveBoolPref(STORAGE_KEY_COURSE_ONLY_SOLUTION, filterState.onlySolution);
          solBtn.setAttribute('aria-pressed', String(filterState.onlySolution));
          syncQuickFilters();
        });
        quickFilters.append(solBtn);
      }
      if (showOpenFilter) {
        openBtn = el('button', 'quick-filter-pill', '仅看免登录');
        openBtn.type = 'button';
        openBtn.dataset.filterKind = 'only-open';
        openBtn.setAttribute('aria-pressed', String(filterState.onlyOpen));
        openBtn.addEventListener('click', () => {
          filterState.onlyOpen = !filterState.onlyOpen;
          saveBoolPref(STORAGE_KEY_COURSE_ONLY_OPEN, filterState.onlyOpen);
          openBtn.setAttribute('aria-pressed', String(filterState.onlyOpen));
          syncQuickFilters();
        });
        quickFilters.append(openBtn);
      }
      quickFilters.hidden = false;
    } else {
      quickFilters.hidden = true;
    }
  }

  if (toolbar) {
    toolbar.hidden = !(showSectionNav || showSolFilter || showOpenFilter);
  }

  window.addEventListener('storage', (event) => {
    let changed = false;
    if (targeted) return;
    if ((event.key === null || event.key === STORAGE_KEY_COURSE_ONLY_SOLUTION) && showSolFilter) {
      const next = readBoolPref(STORAGE_KEY_COURSE_ONLY_SOLUTION, false);
      if (next !== filterState.onlySolution) {
        filterState.onlySolution = next;
        if (solBtn) solBtn.setAttribute('aria-pressed', String(next));
        changed = true;
      }
    }
    if ((event.key === null || event.key === STORAGE_KEY_COURSE_ONLY_OPEN) && showOpenFilter) {
      const next = readBoolPref(STORAGE_KEY_COURSE_ONLY_OPEN, false);
      if (next !== filterState.onlyOpen) {
        filterState.onlyOpen = next;
        if (openBtn) openBtn.setAttribute('aria-pressed', String(next));
        changed = true;
      }
    }
    if (changed) syncQuickFilters();
  });

  if (!sections) return;
  if (groups.length === 0) {
    updateCourseStatus(0);
    sections.replaceChildren(renderEmptyState());
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const group of groups) fragment.append(renderTypeSection(group, labels));
  const emptyFilter = el('section', 'empty-state');
  emptyFilter.id = 'course-filter-empty';
  emptyFilter.hidden = true;
  emptyFilter.append(el('p', null, '没有同时满足当前快捷过滤条件的资料。'));
  const resetQuick = el('button', 'secondary', '显示全部资料');
  resetQuick.type = 'button';
  resetQuick.addEventListener('click', () => {
    review?.reset();
    filterState.onlySolution = false;
    filterState.onlyOpen = false;
    if (showSolFilter) saveBoolPref(STORAGE_KEY_COURSE_ONLY_SOLUTION, false);
    if (showOpenFilter) saveBoolPref(STORAGE_KEY_COURSE_ONLY_OPEN, false);
    for (const btn of quickFilters?.querySelectorAll('button') ?? []) {
      btn.setAttribute('aria-pressed', 'false');
    }
    syncQuickFilters();
  });
  emptyFilter.append(resetQuick);
  fragment.append(emptyFilter);
  sections.replaceChildren(fragment);
  review = courseTools(course, labels, toolbar, sections, (reset) => {
    if (reset) resetQuick.click();
    else syncQuickFilters();
  });
  window.addEventListener('ustc-mode-change', (event) => {
    for (const item of sections.querySelectorAll('[data-resource-item]'))
      item.showDetails(event.detail?.mode === 'detailed');
  });
  syncQuickFilters();
  const target = document.getElementById(window.location.hash.slice(1));
  if (target && sections.contains(target) && !target.hidden) target.scrollIntoView();
}

function spanSep() {
  const sep = el('span', 'sep', '·');
  sep.setAttribute('aria-hidden', 'true');
  return sep;
}

function renderTypeSection(group, labels) {
  const section = el('section', 'resource-type');
  section.id = `section-${group.type}`;
  section.dataset.type = group.type;
  const heading = el('h2', 'resource-type-heading');
  heading.append(document.createTextNode(group.label ?? group.type));
  const count = el('span', 'type-count', `${group.resources.length} 条`);
  heading.append(document.createTextNode(' '), count);
  section.append(heading);

  const list = el('ul', 'resource-list');
  list.setAttribute('role', 'list');
  let buckets;
  if (group.type === 'exams') {
    buckets = new Map();
    for (const resource of group.resources) {
      const key = String(resourceYears(resource)[0] ?? resourceAcademicYears(resource)[0] ?? '');
      const bucket = buckets.get(key);
      if (bucket) bucket.push(resource);
      else buckets.set(key, [resource]);
    }
  }
  if (buckets?.size > 1) {
    // 公历年与学年都按起始年份从新到旧，空键（日期未知）排最后。
    for (const bucket of [...buckets.keys()].sort().reverse()) {
      const resources = buckets.get(bucket);
      const divider = el('li', 'year-divider');
      divider.setAttribute('role', 'presentation');
      divider.dataset.yearGroup = bucket;
      divider.append(
        el('span', 'year-divider-label', formatAcademicYear(bucket) || bucket || '年份待确认'),
        el('span', 'year-divider-count', `${resources.length} 条`),
      );
      list.append(divider);
      for (const resource of resources) {
        const item = renderResource(resource, labels);
        item.dataset.yearBucket = bucket;
        list.append(item);
      }
    }
  } else {
    for (const resource of group.resources) list.append(renderResource(resource, labels));
  }
  section.append(list);
  return section;
}

function renderEmptyState() {
  const section = el('section', 'empty-state');
  section.append(el('h2', null, '暂未收录资料'));
  section.append(el('p', null, '这门课目前还没有收录到公开资料，欢迎通过 GitHub 仓库推荐来源。'));
  return section;
}

function renderResource(resource, labels) {
  const type = normalizeResourceType(resource.type);
  const article = el('article', 'resource');

  const head = el('div', 'resource-head');
  const titleWrap = el('div', 'resource-title-wrap');
  titleWrap.append(el('h3', 'resource-title', resource.title || '未命名资料'));

  const facts = resourceFacts(resource, { examKind: labels.examKind, examForm: labels.examForm });
  const solutions = (resource.locations ?? []).filter((location) => location.role === 'solution');
  const versionOf = (l) => resource.versions?.find((v) => v.id === l.file_id);
  const locations = solutions.length
    ? resource.locations.filter((l) => l.role !== 'solution')
    : resource.locations;
  const failed = (url) => classifyHealth(linkHealth(labels.links, url)) === 'missing';
  const plan = resourceLinkPlan({ ...resource, locations }, labels.links);
  const unavailable = locations.some((l) =>
    [l.download_url, l.page_url, l.download_page].some(failed),
  );
  const initialParams = new URLSearchParams(location.search);
  const requested = initialParams.has('rid') ? null : initialParams.get('access');
  function chooseCompact(access) {
    const usable = locations
      .map((l) => ({
        ...l,
        download_url: failed(l.download_url) ? null : l.download_url,
        page_url: failed(l.page_url) ? null : l.page_url,
        download_page: failed(l.download_page) ? null : l.download_page,
      }))
      .filter((l) => l.page_url || l.download_url || l.download_page);
    const preferred = usable.filter((l) => l.access === (access || 'public'));
    const candidates = preferred.length ? preferred : usable;
    const joint =
      resource.versions &&
      candidates.find((location) => {
        const file = versionOf(location);
        return (
          location.access === 'public' &&
          file?.role === 'combined' &&
          file.role_source === 'review' &&
          file.completeness !== 'partial'
        );
      });
    const selected = resourceLinkPlan({
      ...resource,
      locations: joint ? [joint] : candidates,
    }).compact;
    if (joint && selected)
      selected.entry.label = joint.download_url ? '打开题解合一版' : '题解合一 · 文件页';
    if (selected?.location.access === 'login' && selected.location.source_id === 'icourse-club')
      selected.entry.label = '查看原帖 · 需登录';
    return selected;
  }
  plan.compact = chooseCompact(requested);
  if (unavailable) titleWrap.append(el('span', 'health-missing', '部分入口已失效，请查看详情'));
  if (resource.disputed) titleWrap.append(el('span', 'health-missing', '来源标注有冲突，待复核'));
  if (resource.coverage.note?.includes('考试时誊抄稿'))
    titleWrap.append(el('span', 'source-note', '考试时誊抄 · 非扫描原卷'));
  const term = resource.disputed
    ? null
    : { spring: '春季', summer: '夏季', fall: '秋季' }[resource.coverage.term];
  const specificity = [
    String(resource.coverage.teacher ?? ''),
    term,
    resource.coverage.class_label,
    resource.coverage.paper,
  ].filter(Boolean);
  if (specificity.length) titleWrap.append(el('span', 'source-note', specificity.join(' · ')));
  const markers = [...resourceMarkers(resource, { examForm: labels.examForm })];
  const roleLabel =
    { paper: '题面', solution: '独立解答', combined: '题解合一' }[resource.coverage.answer_role] ??
    { combined: '题解合一', separate: '独立配套解答', answers_only: '仅解答' }[
      resource.coverage.solutions
    ];
  if (roleLabel) markers.unshift(roleLabel);
  const access = plan.compact
    ? accessMarker(plan.compact.location?.access, { access: labels.access })
    : '';
  if (access) markers.push(access);

  if (facts.length > 0 || markers.length > 0) {
    const badgeRow = el('div', 'resource-badges mode-compact');
    for (const fact of facts) {
      const factBadge = el('span', 'badge fact-badge', fact);
      if (fact === '含解答') factBadge.dataset.fact = 'solution-yes';
      else if (fact === '无解答') factBadge.dataset.fact = 'solution-no';
      badgeRow.append(factBadge);
    }
    for (const marker of markers) {
      const markerBadge = el('span', 'badge kind', marker);
      if (access && marker === access) markerBadge.dataset.marker = 'access';
      badgeRow.append(markerBadge);
    }
    titleWrap.append(badgeRow);
  }
  const solutionLinks = [];
  const seenKeys = new Set(plan.keys);
  for (const { page_url, download_page, download_url } of solutions) {
    const url = safeExternalUrl(download_url ?? download_page ?? page_url);
    const key = canonicalUrlKey(url);
    if (!key || seenKeys.has(key) || failed(url)) continue;
    seenKeys.add(key);
    solutionLinks.push(url);
  }
  if (resource.exercise_source) {
    titleWrap.append(
      el('p', 'resource-notes exercise-references', `出处：${resource.exercise_source}`),
    );
  }
  head.append(titleWrap);
  head.append(
    renderCompactLinks(plan, labels, {
      exerciseTitle: solutionLinks.length > 0 && !resource.versions ? resource.title : '',
      solutionLinks,
    }),
  );
  article.append(head);
  for (const rel of resource.relations ?? []) {
    if (rel.type !== 'part_of' || rel.from.resource_id !== resource.id) continue;
    const target = labels.course.resources.find((r) => r.id === rel.to.resource_id);
    const url = safeExternalUrl(target?.locations.find((l) => l.download_url)?.download_url);
    const page = parseInt(rel.locator?.pages, 10);
    if (url && page > 0)
      article.append(
        externalLink(url + '#page=' + page, '另见汇编第 ' + rel.locator.pages + ' 页'),
      );
  }
  if (resource.coverage.contents?.length) {
    const contents = el('details', 'volume');
    contents.append(
      el('summary', null, '卷内目录 · ' + resource.coverage.contents.length + ' 个定位'),
    );
    const rows = el('ol');
    const url = safeExternalUrl(resource.coverage.review_url);
    for (const { title, page } of resource.coverage.contents) {
      const row = el('li');
      const link = anchor('第 ' + page + ' 页 · ' + title, url + '#page=' + page);
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      row.append(link);
      rows.append(row);
    }
    contents.append(
      el('p', 'source-note', '页码从 PDF 首页起算；若原站直接下载，请在阅读器中跳至标注页。'),
      rows,
    );
    article.append(contents);
  }

  const details = el('div', 'resource-detail');
  function populate(detail) {
    const authorParts = [];
    if (Array.isArray(resource.authors) && resource.authors.length > 0) {
      authorParts.push(`署名：${resource.authors.join('、')}`);
    }
    if (resource.verified_at) authorParts.push(`整理于 ${formatDate(resource.verified_at)}`);
    if (authorParts.length > 0) detail.append(el('p', 'resource-meta', authorParts.join(' · ')));

    if (resource.coverage.related_id) {
      const other = labels.course.resources.find((r) => r.id === resource.coverage.related_id);
      if (other)
        detail.append(
          anchor('配套资料：' + other.title, detailHref(labels.course.code, { rid: other.id })),
        );
    }
    const coverage = renderCoverage(resource, type, labels);
    if (coverage) detail.append(coverage);

    const notes = resourceNotes(resource);
    if (notes.coverage) detail.append(el('p', 'resource-notes', `说明：${notes.coverage}`));
    if (notes.extra) detail.append(el('p', 'resource-notes', `备注：${notes.extra}`));

    const evidence = safeExternalUrl(resource.coverage?.evidence_url);
    if (evidence) {
      const key = canonicalUrlKey(evidence);
      if (!key || !plan.keys.has(key)) {
        const p = el('p', 'resource-notes');
        p.append(document.createTextNode('参考出处：'), externalLink(evidence, '查看出处页'));
        detail.append(p);
      }
    }

    const detailSolutions = solutions
      .map((location) => {
        const url = safeExternalUrl(
          location.download_url ?? location.download_page ?? location.page_url,
        );
        if (!url) return null;
        return { location, entries: [{ url, label: '配套解答' }] };
      })
      .filter(Boolean);

    if (plan.details.length === 0 && detailSolutions.length === 0) {
      detail.append(el('p', 'empty-type', '暂无可用链接'));
    } else {
      const list = el('ul', 'locations');
      list.setAttribute('role', 'list');
      plan.details.forEach((entry, index) => {
        const location = renderLocation(entry, labels, index);
        const version = versionOf(entry.location);
        if (version?.name) {
          const purpose = {
            solution: '独立解答',
            combined: '题解合一',
            paper: '题面',
            submission: '学生作答',
          }[version.role];
          location.prepend(
            el(
              'p',
              'source-note',
              [version.role_source === 'review' ? purpose : null, version.name]
                .filter(Boolean)
                .join(' · '),
            ),
          );
        }
        list.append(location);
      });
      for (const entry of detailSolutions) {
        list.append(renderLocation(entry, labels, 0));
      }
      detail.append(list);
    }

    for (const e of resource.evidence ?? [])
      if (e.observed && !resource.coverage.note.includes(e.observed))
        detail.append(
          el('p', 'resource-notes', [e.locator, e.observed].filter(Boolean).join('：')),
        );
    if (resource.coverage.sample) {
      const s = resource.coverage.sample;
      const summary = el(
        'p',
        'file-snapshot',
        '原件取样（' + s.checked_at + '，' + s.bytes.toLocaleString() + ' 字节） · SHA-256：',
      );
      summary.append(el('code', null, s.sha256));
      detail.append(summary);
    }
    const reviewUrl = safeExternalUrl(resource.coverage.review_url);
    if (reviewUrl && !plan.keys.has(canonicalUrlKey(reviewUrl)) && reviewUrl !== evidence)
      detail.append(externalLink(reviewUrl, '核验来源'));
    detail.append(
      sharing(labels.course, resource),
      feedback(labels.course, resource, labels.links),
    );
  }
  const item = el('li');
  item.id = 'resource-' + resource.id;
  item.resource = resource;
  const tools = el('div', 'tools resource-tools');
  const toggle = action(
    locations.length > 1 ? '全部入口与详情 (' + locations.length + ')' : '详情与反馈',
    () => item.showDetails(details.hidden),
  );
  details.id = 'details-' + resource.id;
  toggle.setAttribute('aria-controls', details.id);
  item.showDetails = (open) => {
    details.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    article.classList.toggle('individual-open', open);
    head.querySelector('.compact-links')?.classList.toggle('mode-compact', open);
    toggle.textContent = open
      ? '收起详情'
      : locations.length > 1
        ? '全部入口与详情 (' + locations.length + ')'
        : '详情与反馈';
  };
  tools.append(
    toggle,
    resourceButton(labels.course, resource),
    copyButton(
      '复制链接',
      () => new URL(detailHref(labels.course.code, { rid: resource.id }), location.href).href,
    ),
  );
  if (type === 'exams') tools.append(progressControl(resource));
  article.append(tools, details);
  populate(details);
  item.showDetails(document.body.dataset.mode === 'detailed');
  for (const link of head.querySelectorAll('a')) {
    if (!link.hasAttribute('aria-label'))
      link.setAttribute('aria-label', resource.title + '：' + link.textContent);
    if (solutionLinks.includes(link.href)) link.dataset.answer = 'true';
  }
  item.chooseEntry = (access) => {
    const compactLinks = head.querySelector('.compact-links');
    const primary = { compact: chooseCompact(access) };
    const nextLinks = renderCompactLinks(primary, labels, {
      exerciseTitle: solutionLinks.length && !resource.versions ? resource.title : '',
      solutionLinks,
    });
    nextLinks.classList.toggle('mode-compact', !details.hidden);
    for (const a of nextLinks.querySelectorAll('a'))
      a.setAttribute('aria-label', resource.title + '：' + a.textContent);
    compactLinks?.replaceWith(nextLinks);
    const badge = titleWrap.querySelector('[data-marker=access]');
    const caption = accessMarker(primary.compact?.location.access, { access: labels.access });
    if (badge) {
      badge.hidden = !caption;
      badge.textContent = caption;
    } else if (caption) {
      const b = el('span', 'badge kind', caption);
      b.dataset.marker = 'access';
      titleWrap.append(b);
    }
  };
  item.dataset.resourceItem = 'true';
  item.dataset.hasSolution = String(resourceHasSolution(resource));
  item.dataset.isOpen = String(
    (resource?.locations ?? []).some(
      (location) => location?.access === 'public' && location.role !== 'solution',
    ),
  );
  item.append(article);
  return item;
}

/** 简洁行：原始出处与最直接的资料入口。 */
function renderCompactLinks(plan, labels, { exerciseTitle = '', solutionLinks = [] } = {}) {
  const line = el('div', 'location-links compact-links mode-compact');
  if (!plan.compact && solutionLinks.length === 0) {
    line.append(el('span', 'source-note', '暂无可用链接'));
    return line;
  }
  if (plan.compact) {
    const compact = plan.compact;
    if (compact.original) {
      const { location, entry } = compact.original;
      const group = el('div', 'compact-link-group');
      group.append(
        el('span', 'source-note', `来源：${sourceNames(labels.sourceNames, location.source_id)}`),
        externalLink(entry.url, entry.label),
      );
      line.append(group);
    }
    const mainGroup = el('div', 'compact-link-group');
    if (!compact.original || compact.original.location.source_id !== compact.location.source_id) {
      const label = compact.original ? '另见' : '来源';
      mainGroup.append(
        el(
          'span',
          'source-note',
          `${label}：${sourceNames(labels.sourceNames, compact.location.source_id)}`,
        ),
      );
    }
    const actions = el('div', 'compact-link-actions');
    const link = externalLink(compact.entry.url, exerciseTitle ? '题目' : compact.entry.label);
    if (exerciseTitle) {
      link.setAttribute('aria-label', `${exerciseTitle}：题目（新标签页打开）`);
    }
    actions.append(link);
    for (const url of solutionLinks) {
      const solLink = externalLink(url, '配套解答');
      if (exerciseTitle) {
        solLink.setAttribute('aria-label', `${exerciseTitle}：配套解答（新标签页打开）`);
      }
      actions.append(solLink);
    }
    mainGroup.append(actions);
    line.append(mainGroup);
  } else if (solutionLinks.length > 0) {
    const actions = el('div', 'compact-link-actions');
    for (const url of solutionLinks) {
      const solLink = externalLink(url, '配套解答');
      if (exerciseTitle) {
        solLink.setAttribute('aria-label', `${exerciseTitle}：配套解答（新标签页打开）`);
      }
      actions.append(solLink);
    }
    line.append(actions);
  }
  return line;
}

/** 详细模式：只展示数据里确实存在的年份、学年和试题信息，不补造公历年。 */
function renderCoverage(resource, type, labels) {
  const coverage = resource.coverage ?? {};
  const rows = [];
  for (const [k, label] of Object.entries({
    teacher: '任课教师',
    class_label: '教学班',
    pages: '位置',
    source_kind: '来源性质',
  }))
    if (String(coverage[k] ?? '')) rows.push([label, String(coverage[k])]);
  const years = resourceYears(resource);
  const academicYears = resourceAcademicYears(resource);
  if (years.length > 0) rows.push(['年份', years.map((year) => `${year} 年`).join('、')]);
  if (academicYears.length > 0) {
    rows.push(['学年', academicYears.map((value) => formatAcademicYear(value)).join('、')]);
  }
  const examLike = type === 'exams' || coverage.exam_kind === 'quiz';
  if (examLike) {
    rows.push([
      '卷别',
      coverage.exam_kind
        ? (labels.examKind.get(coverage.exam_kind) ?? coverage.exam_kind)
        : '待确认',
    ]);
    rows.push([
      '形式',
      coverage.exam_form
        ? (labels.examForm.get(coverage.exam_form) ?? coverage.exam_form)
        : '待确认',
    ]);
    rows.push([
      '解答',
      coverage.has_solutions === true
        ? '含解答'
        : coverage.has_solutions === false
          ? '无解答'
          : '待确认',
    ]);
  }
  if (rows.length === 0) return null;
  const list = el('dl', 'coverage');
  for (const [term, value] of rows) {
    const item = el('div', 'coverage-item');
    item.append(el('dt', null, term), el('dd', null, value));
    list.append(item);
  }
  return list;
}

function renderLocation({ location, entries }, labels, index) {
  const wrapper = el('li', 'location');
  const links = el('div', 'location-links');
  if (entries.length > 0) {
    for (const entry of entries) {
      const pair = el('div', 'location-entry-pair');
      pair.append(externalLink(entry.url, entry.label), renderHealth(entry, labels));
      links.append(pair);
    }
  } else {
    links.append(el('span', 'source-note', '同上方链接'));
  }
  wrapper.append(links);

  const metaParts = [`来源：${sourceNames(labels.sourceNames, location.source_id)}`];
  if (location.role === 'solution') metaParts.unshift('配套解答');
  if (index > 0) metaParts.unshift('入口 ' + (index + 1));
  metaParts.push(`访问：${labels.access.get(location.access) ?? location.access ?? '待确认'}`);
  if (location.license_note) metaParts.push(`许可：${location.license_note}`);
  if (location.attribution) metaParts.push(`署名：${location.attribution}`);
  wrapper.append(el('p', 'location-meta', metaParts.join('；')));
  if (location.file_snapshot) {
    const { sha256, bytes, checked_at } = location.file_snapshot;
    const snapshot = el('p', 'location-meta file-snapshot');
    snapshot.append(
      `文件校验（${formatDate(checked_at)}，${bytes.toLocaleString('zh-CN')} 字节） · SHA-256：`,
      el('code', null, sha256),
    );
    wrapper.append(snapshot);
  }
  if (location.attachment_snapshots?.length) {
    const snapshots = el('div', 'location-meta file-snapshot attachment-snapshots');
    snapshots.append(
      el('p', null, `原帖附件（${location.attachment_snapshots.length} 个，需登录原帖获取）`),
    );
    const list = el('ul');
    for (const { sha256, bytes, checked_at } of location.attachment_snapshots) {
      const item = el('li');
      item.append(
        `${formatDate(checked_at)}，${bytes.toLocaleString('zh-CN')} 字节 · SHA-256：`,
        el('code', null, sha256),
      );
      list.append(item);
    }
    snapshots.append(list);
    wrapper.append(snapshots);
  }
  return wrapper;
}

function sourceNames(map, id) {
  if (!id) return '未知来源';
  return map.get(id) ?? id;
}

function externalLink(url, text) {
  const isPrimary = text === '打开文件' || text === '文件页面' || text === '题目';
  const link = el('a', `link-button ${isPrimary ? 'primary-link' : 'secondary-link'}`, text);
  if (text === '配套解答') link.dataset.answer = 'true';
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer nofollow';
  const arrow = el('span', 'link-arrow', ' ↗');
  arrow.setAttribute('aria-hidden', 'true');
  link.append(arrow, el('span', 'visually-hidden', '（新标签页打开）'));
  return link;
}

const HEALTH_REASON_TEXT = {
  private_host: '非公开地址',
  dns_error: '域名无法解析',
  timeout: '连接超时',
  error_page: '原站返回错误页',
  rate_limited: '原站限制访问',
  server_error: '原站暂时异常',
};

const READER_HEALTH_LABELS = {
  unchecked: '尚未检查',
  preflight: '暂未自动检测',
  no_response: '暂时无响应',
  auth: '需登录或认证',
  missing: '页面已失效',
  responded: '站点有响应',
};

/** 自动检查仅反映最近一次网络探测结果。 */
function renderHealth(entry, labels) {
  const health = linkHealth(labels.links, entry.url);
  const evidence = classifyHealth(health);
  const status =
    evidence === 'missing'
      ? 'missing'
      : evidence === 'responded' && health.status === 'reachable'
        ? 'reachable'
        : evidence === 'unchecked'
          ? 'unchecked'
          : 'unknown';
  const node = el('span', `health health-${status}`);
  const symbol = el('span', 'health-symbol', LINK_STATUS_SYMBOL[status]);
  symbol.setAttribute('aria-hidden', 'true');
  const label =
    evidence === 'responded' && health.status === 'reachable'
      ? '访问正常'
      : evidence === 'preflight' && health.http_status
        ? '跳转目标暂未自动检测'
        : READER_HEALTH_LABELS[evidence];
  node.append(symbol, document.createTextNode(`链接状态：${label}`));

  const checkedAt = health.checked_at;
  if (checkedAt) node.append(document.createTextNode(` · ${formatDate(checkedAt)}`));
  if (health.http_status) node.append(document.createTextNode(` · HTTP ${health.http_status}`));
  const reason = HEALTH_REASON_TEXT[health.reason];
  if (reason) node.append(document.createTextNode(`（${reason}）`));
  if (isStale(checkedAt, HEALTH_NOW)) {
    node.append(document.createTextNode(' '), el('span', 'health-stale', '检查已超 7 天'));
  }
  return node;
}

/* ============================== 启动 ============================== */

async function main() {
  const page = document.body.dataset.page;
  if (page === 'course') {
    applySavedIndexBackLinks();
    const code = codeFromSearch(location.search).trim();
    const catalog = code
      ? await loadPageData(courseDataPath(code, true), { allowMissing: true })
      : null;
    if (catalog && !Array.isArray(catalog.course?.resources)) {
      throw new Error('课程详情数据结构有误。');
    }
    renderSiteStats(catalog?.stats);
    initCoursePage(catalog, code);
    return;
  }
  if (page === 'index' && document.body.dataset.mode !== 'detailed' && !location.search) {
    document.body.dataset.hero = 'centered';
  }
  const catalog = await loadPageData('data/site/index.json');
  if (!Array.isArray(catalog.courses)) throw new Error('课程目录数据结构有误。');
  renderSiteStats(catalog?.stats);
  initIndex(catalog);
}

main().catch((error) => {
  console.error(error);
  if (document.body.dataset.hero === 'centered') document.body.dataset.hero = 'expanded';
  showLoadError(
    `${document.body.dataset.page === 'course' ? '课程详情' : '课程目录'}加载失败，请刷新页面重试；如仍打不开，可先查看来源与致谢。`,
  );
  document.getElementById('load-error')?.append(
    ' ',
    action('重试', () => location.reload()),
    ' ',
    anchor(
      '切换到镜像站',
      'https://yexibookshelf.stoneyu.cn/' +
        (document.body.dataset.page === 'course' ? 'course.html' : '') +
        location.search,
    ),
  );
  const noResults = document.getElementById('no-results');
  if (noResults) noResults.hidden = true;
  const content = document.getElementById('course-content');
  if (content) content.hidden = true;
});

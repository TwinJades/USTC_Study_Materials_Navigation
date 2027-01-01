#!/usr/bin/env node
/**
 * 离线构建：先验证数据，再生成
 *   data/with-resources/<code>.json、data/without-resources/<code>.json
 *   docs/sources-and-search.md 与 docs/archive/（来源、检索记录与致谢的总目录与分片）
 *   data/agent/（课程名索引、计数、内容哈希与逐课资料；同时发布到 dist/data/agent/）
 *   dist/（站点、首页索引、单课详情、sources.html 与按需检索档案 dist/data/archive/）
 *
 * 只增删自有目录内的产物；不联网、不抓取资料、不执行来源项目代码。
 */
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { withCourseHistory } from './lib/course-history.mjs';
import historySources from '../data/course-history-sources.json' with { type: 'json' };
import { discoveryFiles } from './lib/discovery.mjs';
import { publishingFiles } from './lib/publishing.mjs';
import { insightsFiles } from './lib/insights.mjs';
import { fileURLToPath } from 'node:url';

import {
  ACCESS_LABELS,
  ACCESS_LEVELS,
  COURSE_KIND_LABELS,
  COURSE_KINDS,
  computeResearchCoverage,
  EXAM_FORM_LABELS,
  EXAM_FORMS,
  EXAM_KIND_LABELS,
  EXAM_KINDS,
  formatAcademicYearLabel,
  generatePartitionFiles,
  LINK_STATUS_LABELS,
  LINK_STATUSES,
  loadRepository,
  normalizePageKind,
  RESOURCE_TYPE_LABELS,
  RESOURCE_TYPES,
  ROOT,
  SOURCE_KIND_LABELS,
  validateRepository,
} from './lib/data.mjs';
import {
  healthCountsText,
  healthScopeText,
  monitoringLinkMap,
  normalizedHttpUrl,
  summarizeLinkCoverage,
} from './lib/link-coverage.mjs';
import { archiveFiles, buildArchive, renderDocs, renderSourcesHtml } from './lib/archive-pages.mjs';
import { buildPageData } from './lib/page-data.mjs';
import { sortResources } from '../site/assets/search.mjs';

// 外链证据分类由站点、构建与校验共用同一套纯函数。
import { HEALTH_EVIDENCE_LABELS, classifyHealth } from '../site/assets/health-evidence.mjs';

const SITE_DIR = path.join(ROOT, 'site');
const DIST_DIR = path.join(ROOT, 'dist');
const DOCS_RELATIVE = 'docs/sources-and-search.md';
const DIST_LICENSE_RELATIVE = 'dist/data/LICENSE.txt';
const OWNED_OUTPUT_DIRS = Object.freeze([
  'data/with-resources',
  'data/without-resources',
  'data/agent',
  'docs/archive',
  'dist',
]);

/* ------------------------------ 小工具 ------------------------------ */

function toPosix(relativePath) {
  return relativePath.split(path.sep).join('/');
}

function absolute(relativePath) {
  return path.join(ROOT, ...relativePath.split('/'));
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function enumItems(values, labels) {
  const list = Array.isArray(values) ? values : [];
  return list.map((value) => {
    const id = typeof value === 'string' ? value : value?.id;
    const label = typeof value === 'object' && value?.label ? value.label : (labels?.[id] ?? id);
    return { id, label };
  });
}

function formatBeijingTime(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    return String(value ?? '');
  }
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    dateStyle: 'short',
    timeStyle: 'medium',
  }).format(new Date(value));
}

function issueLine(issue) {
  const location = [issue?.file, issue?.path].filter(Boolean).join(' ');
  return `${location ? `${location}: ` : ''}${issue?.message ?? String(issue)}`;
}

function serializeJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

async function writeJson(filePath, value) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, serializeJson(value), 'utf8');
}

async function writeText(filePath, value) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, value, 'utf8');
}

async function listSiteFiles(dir = SITE_DIR, prefix = '') {
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...(await listSiteFiles(path.join(dir, entry.name), relative)));
    } else if (entry.isFile()) {
      files.push(relative);
    }
  }
  return files;
}

async function listFilesUnder(absDir, relDir) {
  let entries;
  try {
    entries = await readdir(absDir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const files = [];
  for (const entry of entries) {
    const rel = `${relDir}/${entry.name}`;
    const abs = path.join(absDir, entry.name);
    if (entry.isDirectory()) files.push(...(await listFilesUnder(abs, rel)));
    else if (entry.isFile()) files.push(rel);
  }
  return files;
}

/** 删除自有目录内本次未生成的文件；目录缺失视为空。返回被删的仓库相对路径。 */
export async function cleanOwnedOutputs(root, generatedFiles) {
  const keep = new Set(generatedFiles);
  const stale = [];
  for (const relDir of OWNED_OUTPUT_DIRS) {
    const absDir = path.join(root, ...relDir.split('/'));
    for (const rel of await listFilesUnder(absDir, relDir)) {
      if (!keep.has(rel)) stale.push(rel);
    }
  }
  stale.sort();
  for (const rel of stale) await rm(path.join(root, ...rel.split('/')), { force: true });
  return stale;
}

/* ------------------------------ 数据整理 ------------------------------ */

function projectResource(resource) {
  return {
    id: resource.id,
    type: resource.type,
    title: resource.title,
    authors: [...(resource.authors ?? [])],
    notes: resource.notes ?? '',
    ...(resource.exercise_source ? { exercise_source: resource.exercise_source } : {}),
    ...(resource.versions
      ? {
          versions: resource.versions,
          legacy_ids: resource.legacy_ids,
          relations: resource.relations,
          disputed: resource.review.state === 'escalated',
        }
      : {}),
    coverage: {
      ...(resource.versions ? resource.coverage : {}),
      years: [...(resource.coverage?.years ?? [])],
      academic_years: [...(resource.coverage?.academic_years ?? [])],
      ...(resource.coverage?.offering_year != null
        ? { offering_year: resource.coverage.offering_year }
        : {}),
      exam_kind: resource.coverage?.exam_kind ?? null,
      exam_form: resource.coverage?.exam_form ?? null,
      has_solutions: resource.coverage?.has_solutions ?? null,
      evidence_url: resource.coverage?.evidence_url ?? null,
      note: resource.coverage?.note ?? '',
    },
    locations: (resource.locations ?? []).map((location) => ({
      ...(location.file_id ? { file_id: location.file_id } : {}),
      source_id: location.source_id,
      page_url: location.page_url,
      download_page: location.download_page ?? null,
      download_url: location.download_url ?? null,
      access: location.access,
      license_note: location.license_note ?? null,
      attribution: location.attribution ?? null,
      page_kind: location.page_kind ?? null,
      ...(location.role ? { role: location.role } : {}),
      ...(location.file_snapshot ? { file_snapshot: location.file_snapshot } : {}),
      ...(location.attachment_snapshots
        ? {
            attachment_snapshots: location.attachment_snapshots.map(
              ({ sha256, bytes, checked_at }) => ({
                sha256,
                bytes,
                checked_at,
              }),
            ),
          }
        : {}),
    })),
    verified_at: resource.verified_at,
  };
}

/* 外链覆盖与证据分类见 scripts/lib/link-coverage.mjs（构建、来源页与校验共用）。 */

function buildCatalog(dataset) {
  const metadata = dataset.courseMetadata ?? {};
  const resourcesByCode = new Map();
  for (const resource of dataset.resources) {
    for (const code of resource.course_codes ?? []) {
      if (!resourcesByCode.has(code)) resourcesByCode.set(code, []);
      resourcesByCode.get(code).push(resource);
    }
  }

  const courses = dataset.courses.map((course) => {
    const meta = metadata[course.code];
    if (!meta) {
      throw new Error(`课程 ${course.code} 缺少 data/course-metadata.json 条目`);
    }
    const ownResources = sortResources(resourcesByCode.get(course.code) ?? []).map(projectResource);
    return {
      code: course.code,
      name: course.name,
      kind: meta.kind,
      tags: [...meta.tags],
      has_resources: ownResources.length > 0,
      resources: ownResources,
    };
  });
  courses.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));

  const tagCounts = new Map();
  for (const course of courses) {
    for (const tag of course.tags) {
      tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    }
  }
  const tags = dataset.tags
    .filter((tag) => tagCounts.has(tag.id))
    .map((tag) => ({ id: tag.id, label: tag.label, course_count: tagCounts.get(tag.id) }));

  const usedSourceIds = new Set();
  const usedUrls = new Set();
  for (const resource of dataset.resources) {
    for (const location of resource.locations ?? []) {
      if (location.source_id) usedSourceIds.add(location.source_id);
      for (const url of [location.page_url, location.download_page, location.download_url]) {
        if (url) usedUrls.add(url);
      }
    }
  }
  const sources = dataset.sources
    .filter((source) => usedSourceIds.has(source.id))
    .map((source) => {
      if (source.url) usedUrls.add(source.url);
      return {
        id: source.id,
        name: source.name,
        url: source.url,
        maintainer: source.maintainer,
        kind: source.kind,
        notes: source.notes,
      };
    });

  const monitoringLinks = monitoringLinkMap(dataset);
  const linkEntries = new Map();
  for (const url of usedUrls) {
    const entry = monitoringLinks.get(url) ?? monitoringLinks.get(normalizedHttpUrl(url));
    if (!entry) continue;
    const projected = {
      url: entry.url,
      status: entry.status,
      // 证据分类：区分响应、预检拦截、无响应、需认证、确认缺失与未检查。
      evidence: classifyHealth(entry),
      http_status: entry.http_status ?? null,
      reason: entry.reason ?? null,
      checked_at: entry.checked_at ?? null,
      final_url: entry.final_url ?? null,
    };
    linkEntries.set(url, projected);
    const normalized = normalizedHttpUrl(url);
    if (normalized && normalized !== url) linkEntries.set(normalized, projected);
  }
  const links = {};
  for (const url of [...linkEntries.keys()].sort()) {
    links[url] = linkEntries.get(url);
  }

  const withResources = courses.filter((course) => course.has_resources).length;
  const rawStats = dataset.traffic ?? {};
  const stats = Object.fromEntries(
    ['repo_views_yesterday', 'repo_views_14d', 'site_views_yesterday', 'site_total_views'].map(
      (key) => {
        const value = rawStats[key];
        return [key, Number.isSafeInteger(value) && value >= 0 ? value : null];
      },
    ),
  );
  for (const [key, field] of [
    ['repo_views_yesterday', 'repo_views_date_utc'],
    ['site_views_yesterday', 'site_views_date_utc'],
  ]) {
    stats[field] = /^\d{4}-\d{2}-\d{2}$/u.test(rawStats[field] ?? '') ? rawStats[field] : null;
    if (!stats[field]) stats[key] = null;
  }
  const collected = rawStats.collected_at;
  stats.collected_at =
    typeof collected === 'string' && Number.isFinite(Date.parse(collected)) ? collected : null;
  stats.collected_at_beijing = stats.collected_at ? formatBeijingTime(collected) : null;

  return {
    schema_version: 1,
    checked_at: dataset.monitoring?.checked_at ?? null,
    counts: {
      courses: courses.length,
      with_resources: withResources,
      without_resources: courses.length - withResources,
      resources: dataset.resources.length,
    },
    stats,
    kinds: enumItems(COURSE_KINDS, COURSE_KIND_LABELS),
    resource_types: enumItems(RESOURCE_TYPES, RESOURCE_TYPE_LABELS),
    exam_kinds: enumItems(EXAM_KINDS, EXAM_KIND_LABELS),
    exam_forms: enumItems(EXAM_FORMS, EXAM_FORM_LABELS),
    access: enumItems(ACCESS_LEVELS, ACCESS_LABELS),
    link_statuses: enumItems(LINK_STATUSES, LINK_STATUS_LABELS),
    health_evidence: enumItems(Object.keys(HEALTH_EVIDENCE_LABELS), HEALTH_EVIDENCE_LABELS),
    tags,
    sources,
    links,
    courses,
  };
}

/* ------------------------------ 报告模型 ------------------------------ */

function sourceNameMap(dataset) {
  return new Map(dataset.sources.map((source) => [source.id, source.name]));
}

function resourceSourceNames(resource, names) {
  const result = [];
  for (const location of resource.locations ?? []) {
    const name = names.get(location.source_id) ?? location.source_id ?? '来源未登记';
    if (!result.includes(name)) result.push(name);
  }
  return result.length > 0 ? result.join('、') : '来源未登记';
}

function resourceYearText(resource) {
  const years = (resource.coverage?.years ?? []).filter((year) => Number.isInteger(year));
  if (years.length > 0) return years.map((year) => `${year} 年`).join('、');
  // 只有学年的资料只显示学年，不折算成公历年。
  return (resource.coverage?.academic_years ?? [])
    .map(formatAcademicYearLabel)
    .filter(Boolean)
    .join('、');
}

function isDirectPdf(downloadUrl) {
  const normalized = normalizedHttpUrl(downloadUrl);
  if (!normalized) return false;
  const url = new URL(normalized);
  return `${url.pathname}${url.search}`.toLowerCase().includes('.pdf');
}

function resourceUrlText(resource) {
  const location = (resource.locations ?? [])[0];
  if (!location) return '';
  // 优先具体文件，等价 URL 只显示一次；目录不能冒充文件。
  const url = location.download_url ?? location.page_url;
  const kind = normalizePageKind(location.page_kind);
  const suffix = kind === 'directory' ? '（资料目录）' : kind === 'file' ? '（文件页）' : '';
  return url ? ` ${url}${suffix}` : '';
}

function resourceLine(resource, names) {
  const sources = resourceSourceNames(resource, names);
  const urlText = resourceUrlText(resource);
  const isQuiz = resource.type === 'homework' && resource.coverage?.exam_kind === 'quiz';
  if (resource.type === 'exams' || isQuiz) {
    const yearText = resourceYearText(resource) || '年份待确认';
    const attrs = [];
    const examKind = resource.coverage?.exam_kind;
    if (examKind && examKind !== 'unknown' && EXAM_KIND_LABELS[examKind]) {
      attrs.push(EXAM_KIND_LABELS[examKind]);
    }
    const examForm = resource.coverage?.exam_form;
    if (examForm && examForm !== 'unknown' && EXAM_FORM_LABELS[examForm]) {
      attrs.push(EXAM_FORM_LABELS[examForm]);
    }
    if (resource.coverage?.has_solutions === true) attrs.push('含解答');
    else if (resource.coverage?.has_solutions === false) attrs.push('无解答');
    const detailText = attrs.length > 0 ? `（${attrs.join('、')}）` : '';
    return `${yearText}${detailText}：${resource.title} —— ${sources}${urlText}`;
  }
  const verified = resource.verified_at ? `；整理于 ${resource.verified_at}` : '';
  const yearPrefix = resourceYearText(resource);
  const label = yearPrefix ? `${yearPrefix}：${resource.title}` : resource.title;
  if (resource.type === 'books') {
    const direct = (resource.locations ?? []).some(
      (location) => location.access === 'public' && isDirectPdf(location.download_url),
    );
    const fullText = direct ? '；公开 PDF' : '';
    return `${label} —— ${sources}${fullText}${verified}${urlText}`;
  }
  return `${label} —— ${sources}${verified}${urlText}`;
}

function buildReport(dataset, catalog, partitions) {
  const courseByCode = new Map(dataset.courses.map((course) => [course.code, course]));
  const names = sourceNameMap(dataset);
  const tagLabels = new Map(dataset.tags.map((tag) => [tag.id, tag.label]));
  const log = dataset.researchLog ?? [];

  const coverage = [];
  for (const course of catalog.courses) {
    if (course.resources.length === 0) continue;
    const byType = new Map();
    for (const resource of course.resources) {
      if (!byType.has(resource.type)) byType.set(resource.type, []);
      byType.get(resource.type).push(resource);
    }
    const groups = RESOURCE_TYPES.filter((type) => byType.has(type)).map((type) => ({
      type,
      label: RESOURCE_TYPE_LABELS[type] ?? type,
      lines: byType.get(type).map((resource) => resourceLine(resource, names)),
    }));
    coverage.push({
      code: course.code,
      name: course.name,
      kind: COURSE_KIND_LABELS[course.kind] ?? course.kind,
      tags: course.tags.map((tag) => tagLabels.get(tag) ?? tag),
      lines: groups,
    });
  }

  const courseLogs = new Map();
  const generalLogs = [];
  const unmappedLogs = [];
  const blocked = [];

  for (const entry of log) {
    const codes = (entry.course_codes ?? []).filter(Boolean);
    const isExcluded = ['blocked', 'tool', 'stub', 'candidate', 'duplicate'].includes(
      entry.outcome,
    );
    if (isExcluded) {
      blocked.push({ ...entry, codes });
    }
    if (codes.length === 0) {
      generalLogs.push(entry);
      continue;
    }
    const knownCodes = codes.filter((code) => courseByCode.has(code));
    if (knownCodes.length === 0) {
      unmappedLogs.push(entry);
      continue;
    }
    for (const code of knownCodes) {
      if (!courseLogs.has(code)) courseLogs.set(code, []);
      courseLogs.get(code).push(entry);
    }
  }

  for (const entries of courseLogs.values()) {
    entries.sort(compareLogEntries);
  }
  generalLogs.sort(compareLogEntries);
  unmappedLogs.sort(compareLogEntries);
  blocked.sort((a, b) => {
    const codeA = a.codes[0] ?? '';
    const codeB = b.codes[0] ?? '';
    return codeA.localeCompare(codeB) || compareLogEntries(a, b);
  });

  const incomplete = computeResearchCoverage(dataset).missing.map((course) => course.code);

  const health = summarizeLinkCoverage(dataset);

  const sourceUsage = new Map();
  for (const resource of dataset.resources) {
    for (const location of resource.locations ?? []) {
      sourceUsage.set(location.source_id, (sourceUsage.get(location.source_id) ?? 0) + 1);
    }
  }

  return {
    dataset,
    catalog,
    partitions,
    coverage,
    sources: dataset.sources.map((source) => ({
      ...source,
      usage: sourceUsage.get(source.id) ?? 0,
    })),
    generalLogs,
    courseLogs: [...courseLogs.entries()]
      .map(([code, entries]) => ({
        code,
        name: courseByCode.get(code)?.name ?? '',
        entries,
      }))
      .sort((a, b) => a.code.localeCompare(b.code)),
    unmappedLogs,
    blocked,
    incomplete,
    health,
    checkedAt: dataset.monitoring?.checked_at ?? null,
    withResources: catalog.counts.with_resources,
    withoutResources: catalog.counts.without_resources,
    resources: dataset.resources.length,
    courseCount: dataset.courses.length,
    sourceCount: dataset.sources.length,
    usedSourceCount: catalog.sources.length,
    logCount: log.length,
    latestVerifiedAt: latestVerifiedAt(dataset),
  };
}

/** 资料最近核验日期：取全部资料 verified_at 的最大值（ISO 日期串，缺失为 null）。 */
function latestVerifiedAt(dataset) {
  let latest = null;
  for (const resource of dataset.resources) {
    const value = resource.verified_at;
    if (typeof value !== 'string' || !value) continue;
    if (latest === null || value > latest) latest = value;
  }
  return latest;
}

function compareLogEntries(a, b) {
  const dateA = String(a?.date ?? '');
  const dateB = String(b?.date ?? '');
  if (dateA !== dateB) return dateB.localeCompare(dateA);
  return String(a?.id ?? '').localeCompare(String(b?.id ?? ''));
}

/* ------------------------------ 构建流程 ------------------------------ */

function fail(message) {
  console.error(`构建失败：${message}`);
  process.exitCode = 1;
}

/**
 * 构建级规则：工具、空壳来源只能出现在检索记录中，不能被正式资料引用。
 * 数据验证已检查来源存在性；这里阻止把工具/空壳充作学习资料。
 */
function findBuildRuleErrors(dataset) {
  const sourceById = new Map(dataset.sources.map((source) => [source.id, source]));
  const messages = [];
  for (const resource of dataset.resources) {
    for (const location of resource.locations ?? []) {
      const source = sourceById.get(location.source_id);
      if (!source) continue;
      if (source.kind === 'tool' || source.kind === 'stub') {
        messages.push(
          `资料 ${resource.id} 的 location 引用了${SOURCE_KIND_LABELS[source.kind] ?? source.kind}来源「${source.id}」；工具 / 占位页只能记入检索记录，不能作为正式资料引用。`,
        );
      }
    }
  }
  return messages;
}

function buildCourseCountsIndex(catalog) {
  return {
    schema_version: 1,
    counts: Object.fromEntries(
      catalog.courses
        .filter((course) => course.has_resources && course.resources.length > 0)
        .map((course) => [course.code, course.resources.length]),
    ),
  };
}

function buildAgentFiles(catalog) {
  const sourceNames = new Map(catalog.sources.map(({ id, name }) => [id, name]));
  const hashes = Object.create(null);
  const courseFiles = catalog.courses.map((course) => {
    const sources = Object.create(null);
    for (const { locations } of course.resources) {
      for (const { source_id } of locations) sources[source_id] = sourceNames.get(source_id);
    }
    const content = serializeJson({
      schema_version: 1,
      ...course,
      sources,
    });
    hashes[course.code] = createHash('sha256').update(content).digest('hex');
    return [`data/agent/courses/${encodeURIComponent(course.code)}.json`, content];
  });
  return [
    [
      'data/agent/index.json',
      serializeJson({
        schema_version: 1,
        courses: catalog.courses.map(({ code, name, has_resources }) => ({
          code,
          name,
          has_resources,
        })),
      }),
    ],
    ['data/agent/course-counts.json', serializeJson(buildCourseCountsIndex(catalog))],
    ['data/agent/course-hashes.json', serializeJson({ schema_version: 1, hashes })],
    ...courseFiles,
  ];
}

async function main() {
  const dataset = await loadRepository(ROOT);
  try {
    dataset.traffic = JSON.parse(await readFile(absolute('data/traffic.local.json'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const selfHosted = process.env.YEXI_SELF_HOSTED === '1';
  if (selfHosted && dataset.traffic) {
    delete dataset.traffic.site_views_yesterday;
    delete dataset.traffic.site_views_date_utc;
    delete dataset.traffic.site_total_views;
  }
  const counter = selfHosted ? null : process.env.GOATCOUNTER_SITE;
  if (counter && !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(counter)) {
    throw new Error('GOATCOUNTER_SITE 必须是 GoatCounter 子域名，不能填写完整 URL');
  }
  const addCounter = (html, page) =>
    counter
      ? html
          .replace(
            '</head>',
            `  <script async src="https://gc.zgo.at/count.js" data-goatcounter="https://${counter}.goatcounter.com/count" data-goatcounter-settings='${escapeHtml(JSON.stringify({ path: page, referrer: '', title: '也西书架 · 中科大本科课程资料导航' }))}' referrerpolicy="no-referrer"></script>\n  </head>`,
          )
          .replace(
            '</footer>',
            '<p class="wrap source-note">网站浏览量由 <a href="https://www.goatcounter.com/help/privacy" rel="noreferrer">GoatCounter</a> 统计。</p>\n    </footer>',
          )
      : html;
  const addSelfHostedCounter = (html) =>
    html
      .replace(
        '</head>',
        '  <script type="module" src="assets/visit-stats.mjs" data-self-hosted-stats></script>\n  </head>',
      )
      .replace(
        '</footer>',
        '<p class="wrap source-note">网站浏览量由本站统计，不保存 IP、搜索词或课程号。</p>\n    </footer>',
      );

  const validation = validateRepository(dataset);
  const errors = validation.errors ?? [];
  const warnings = validation.warnings ?? [];
  if (errors.length > 0) {
    console.error(`数据验证失败，共 ${errors.length} 条错误：`);
    for (const issue of errors.slice(0, 50)) console.error(`  - ${issueLine(issue)}`);
    if (errors.length > 50) console.error(`  …另有 ${errors.length - 50} 条错误。`);
    fail('请先修复数据，再重新构建。未写入任何生成文件。');
    return;
  }
  if (warnings.length > 0) {
    console.warn(`数据验证通过，但有 ${warnings.length} 条警告：`);
    for (const issue of warnings.slice(0, 20)) console.warn(`  - ${issueLine(issue)}`);
    if (warnings.length > 20) console.warn(`  …另有 ${warnings.length - 20} 条警告。`);
  }

  if (dataset.courses.length === 0) {
    fail('课程主清单为空，拒绝生成站点。');
    return;
  }

  const ruleErrors = findBuildRuleErrors(dataset);
  if (ruleErrors.length > 0) {
    console.error(`构建规则检查失败，共 ${ruleErrors.length} 条：`);
    for (const message of ruleErrors.slice(0, 20)) console.error(`  - ${message}`);
    if (ruleErrors.length > 20) console.error(`  …另有 ${ruleErrors.length - 20} 条。`);
    fail('工具/空壳来源不能作为正式资料；未写入任何生成文件。');
    return;
  }

  const partitions = generatePartitionFiles(dataset);
  const codes = partitions.entries.map((entry) => entry.code);
  if (codes.length !== dataset.courses.length || new Set(codes).size !== codes.length) {
    fail('分区结果与课程主清单不一致（数量或代码重复）。');
    return;
  }

  const catalog = buildCatalog(dataset);
  let pageCatalog = catalog;
  if (process.argv.includes('--preview-materials')) {
    const { migrate, loadReview, reconcileLedger } = await import('./lib/migration.mjs');
    const { readEvidence, withEvidence } = await import('./lib/evidence.mjs');
    const resources = withEvidence(dataset.resources, await readEvidence(ROOT));
    const result = migrate({ ...dataset, resources, review: loadReview(ROOT) });
    const ledger = reconcileLedger(dataset.resources, result);
    if (!ledger.ok) throw Error(`重整对账失败：${JSON.stringify(ledger.problems.slice(0, 5))}`);
    pageCatalog = buildCatalog({ ...dataset, resources: result.resources });
  }
  const history = await readFile(absolute('data/course-history.jsonl'), 'utf8');
  const pageData = buildPageData({
    ...pageCatalog,
    courses: withCourseHistory(
      pageCatalog.courses,
      history.trim().split(/\r?\n/).map(JSON.parse),
      historySources,
    ),
  });
  const report = buildReport(dataset, catalog, partitions);
  const groups = buildArchive(report);
  const docs = renderDocs(report, groups);
  const sourcesHtml = renderSourcesHtml(report, groups);
  const extraFiles = new Map([
    ...archiveFiles(groups),
    ...discoveryFiles(pageCatalog),
    ...publishingFiles(pageCatalog),
    ...insightsFiles(catalog, report),
  ]);

  const agentFiles = buildAgentFiles(catalog);

  const siteFiles = await listSiteFiles();
  const generated = [
    ...partitions.files.map((file) => toPosix(file.path)),
    ...extraFiles.keys(),
    ...agentFiles.flatMap(([file]) => [file, `dist/${file}`]),
    DOCS_RELATIVE,
    DIST_LICENSE_RELATIVE,
    'dist/data/site/index.json',
    ...Array.from(pageData.courseFiles.keys(), (file) => `dist/${file}`),
    ...(!selfHosted ? ['dist/data/repo-traffic.json'] : []),
    'dist/sources.html',
    'dist/.nojekyll',
    ...siteFiles.map((file) => `dist/${file}`),
  ].sort();

  const stale = await cleanOwnedOutputs(ROOT, generated);

  for (const file of partitions.files) {
    await writeJson(absolute(toPosix(file.path)), file.data);
  }
  for (const [file, content] of agentFiles) {
    await writeText(absolute(file), content);
    const target = absolute(`dist/${file}`);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(absolute(file), target);
  }

  await writeText(absolute(DOCS_RELATIVE), docs);
  for (const [file, contents] of extraFiles) {
    await writeText(absolute(file), contents);
  }

  const indexText = `${JSON.stringify(pageData.index)}\n`;
  const shellHash = createHash('sha256')
    .update(indexText)
    .update(extraFiles.get('dist/data/site/resources.json'));
  for (const relativePath of siteFiles) {
    if (relativePath === 'sw.js') continue;
    const target = path.join(DIST_DIR, ...relativePath.split('/'));
    await mkdir(path.dirname(target), { recursive: true });
    const source = path.join(SITE_DIR, ...relativePath.split('/'));
    if ((counter || selfHosted) && ['index.html', 'course.html'].includes(relativePath)) {
      const page = relativePath === 'index.html' ? '/' : `/${relativePath}`;
      const html = await readFile(source, 'utf8');
      await writeText(target, selfHosted ? addSelfHostedCounter(html) : addCounter(html, page));
    } else await copyFile(source, target);
    shellHash.update(await readFile(target));
  }
  const worker = await readFile(absolute('site/sw.js'), 'utf8');
  await writeText(
    absolute('dist/sw.js'),
    worker.replace('__SHELL_VERSION__', shellHash.update(worker).digest('hex').slice(0, 16)),
  );
  await writeText(absolute('dist/data/site/index.json'), indexText);
  await mkdir(absolute('dist/data/site/courses'), { recursive: true });
  for (const [file, course] of pageData.courseFiles) {
    await writeFile(
      absolute(`dist/${file}`),
      `${JSON.stringify(pageData.courseData(course))}\n`,
      'utf8',
    );
  }
  await copyFile(absolute('LICENSE'), absolute(DIST_LICENSE_RELATIVE));
  if (!selfHosted) {
    const { repo_views_yesterday, repo_views_date_utc, repo_views_14d, collected_at } =
      catalog.stats;
    await writeJson(path.join(DIST_DIR, 'data', 'repo-traffic.json'), {
      repo_views_yesterday,
      repo_views_date_utc,
      repo_views_14d,
      collected_at,
    });
  }
  await writeText(
    path.join(DIST_DIR, 'sources.html'),
    selfHosted ? addSelfHostedCounter(sourcesHtml) : addCounter(sourcesHtml, '/sources.html'),
  );
  await writeFile(path.join(DIST_DIR, '.nojekyll'), '', 'utf8');

  console.log('构建完成：');
  console.log(
    `  课程 ${catalog.counts.courses} 门（已收录 ${catalog.counts.with_resources}，暂未收录 ${catalog.counts.without_resources}）`,
  );
  console.log(
    `  资料 ${catalog.counts.resources} 条；实际引用来源 ${catalog.sources.length} 个；标签 ${catalog.tags.length} 个`,
  );
  console.log(
    `  检索记录 ${report.logCount} 条${report.incomplete.length > 0 ? `；待补检索 ${report.incomplete.length} 门` : '；三条检索路径均已记录'}`,
  );
  console.log(
    `  分区文件 ${partitions.files.length} 个；站点文件 ${siteFiles.length} 个；已生成首页索引及 ${pageData.courseFiles.size} 份单课详情；附加文件 ${extraFiles.size} 个`,
  );
  if (report.checkedAt) {
    console.log(
      `  外链巡检：${report.checkedAt}；${healthScopeText(report.health)}；${healthCountsText(report.health)}`,
    );
  } else {
    console.log(`  外链巡检：未载入快照（共 ${report.health.universe} 条外链）`);
  }
  if (report.health.preflightOnly) {
    console.log('  环境提示：请求均止于 DNS / 私网地址预检，未发出外部请求。');
  }
  console.log(`  清理过期自有产物 ${stale.length} 个`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    console.error(error);
    fail(error?.message ?? '未知错误');
  });
}

export {
  buildAgentFiles,
  buildCatalog,
  buildCourseCountsIndex,
  buildReport,
  renderDocs,
  renderSourcesHtml,
};

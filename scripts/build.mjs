#!/usr/bin/env node
/**
 * 离线构建：先验证数据，再生成
 *   data/with-resources/<code>.json、data/without-resources/<code>.json
 *   docs/sources-and-search.md（来源、检索记录与致谢）
 *   data/agent/（课程名索引、计数与内容哈希、逐课资料；同时发布到 dist/data/agent/）
 *   dist/（站点、首页索引、单课详情与 sources.html）
 *
 * 只增删自有目录内的产物；不联网、不抓取资料、不执行来源项目代码。
 */
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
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
  RESEARCH_OUTCOME_LABELS,
  RESOURCE_TYPE_LABELS,
  RESOURCE_TYPES,
  ROOT,
  SOURCE_KIND_LABELS,
  validateRepository,
} from './lib/data.mjs';
import {
  HEALTH_METHOD_NOTE,
  healthCountsText,
  healthEvidenceNotes,
  healthScopeText,
  monitoringLinkMap,
  normalizedHttpUrl,
  summarizeLinkCoverage,
} from './lib/link-coverage.mjs';
import { buildPageData } from './lib/page-data.mjs';
import { safeExternalUrl, sortResources } from '../site/assets/search.mjs';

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
  'dist',
]);
// data.mjs 只导出 RESEARCH_CHANNELS（ID）；渠道中文名仅用于本文件的可读报告。
const CHANNEL_LABELS = {
  github: 'GitHub',
  icourse: '评课社区',
  web: '公开网页',
  catalog: '官方开课目录',
};

/* ------------------------------ 小工具 ------------------------------ */

function toPosix(relativePath) {
  return relativePath.split(path.sep).join('/');
}

function absolute(relativePath) {
  return path.join(ROOT, ...relativePath.split('/'));
}

function oneLine(value) {
  return String(value ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function md(value) {
  return oneLine(value).replace(/\|/g, '\\|');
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
  };
}

function compareLogEntries(a, b) {
  const dateA = String(a?.date ?? '');
  const dateB = String(b?.date ?? '');
  if (dateA !== dateB) return dateB.localeCompare(dateA);
  return String(a?.id ?? '').localeCompare(String(b?.id ?? ''));
}

function logEntryLines(entry) {
  const lines = [];
  const channel = CHANNEL_LABELS[entry.channel] ?? entry.channel ?? '渠道未记录';
  const outcome = RESEARCH_OUTCOME_LABELS[entry.outcome] ?? entry.outcome ?? '结果未记录';
  const url = entry.url ? `<${entry.url}>` : '（未记录 URL）';
  lines.push(`- ${md(entry.date ?? '日期未记录')} · ${md(channel)} · ${md(outcome)} · ${md(url)}`);
  if (entry.query) lines.push(`  - 查询：${md(entry.query)}`);
  if (entry.checked_scope) lines.push(`  - 检查范围：${md(entry.checked_scope)}`);
  if (entry.notes) lines.push(`  - 说明：${md(entry.notes)}`);
  if (Array.isArray(entry.source_ids) && entry.source_ids.length > 0) {
    lines.push(`  - 来源 ID：${md(entry.source_ids.join('、'))}`);
  }
  if (Array.isArray(entry.course_codes) && entry.course_codes.length > 0) {
    lines.push(`  - 课程代码：${md(entry.course_codes.join('、'))}`);
  }
  return lines;
}

/* ------------------------------ Markdown ------------------------------ */

function renderDocs(report) {
  const lines = [];
  lines.push('# 来源、检索记录与致谢', '');
  lines.push(
    '> 本文件由 `npm run build` 生成，勿直接编辑。',
    '> 本报告不适用代码的 MIT 许可；详见[许可范围与数据合作](../LICENSE)。',
    '',
  );

  lines.push('## 概览', '');
  lines.push(
    `- 课程：${report.courseCount} 门（已收录 ${report.withResources} 门，暂未收录 ${report.withoutResources} 门）。`,
  );
  lines.push(`- 资料：${report.resources} 条（分类与年份覆盖见下节）。`);
  lines.push(
    `- 来源：共 ${report.sourceCount} 个，其中 ${report.usedSourceCount} 个关联正式资料。`,
  );
  lines.push(`- 检索记录：${report.logCount} 条，覆盖 ${report.courseLogs.length} 门课程。`);
  if (report.incomplete.length === 0) {
    lines.push('- 检索覆盖：所有课程均已记录 GitHub、评课社区与公开网页三条检索路径的结果。');
  } else {
    lines.push(`- 待补检索：${report.incomplete.length} 门课程尚缺三路径检索记录。`);
    const sample = report.incomplete.slice(0, 20).join('、');
    lines.push(
      `  - 待补课程：${sample}${report.incomplete.length > 20 ? ` 等 ${report.incomplete.length} 门` : ''}。`,
    );
  }
  if (report.checkedAt) {
    lines.push(`- 外链巡检：最近检查于 ${report.checkedAt}（详见「外链可用性巡检」）。`);
  } else {
    lines.push('- 外链巡检：本次离线构建未载入巡检快照。');
  }
  lines.push('');

  lines.push('## 已收录课程与资料清单', '');
  lines.push(
    '以下列出已收录资料的课程（暂未收录清单见 `data/without-resources/`）。年份按原件标注，仅明确到学年的记为「YYYY—YYYY 学年」；教材与参考书均链接权利方公开发布的完整 PDF。',
    '',
  );
  if (report.coverage.length === 0) {
    lines.push('（暂未收录课程资料。）', '');
  }
  for (const course of report.coverage) {
    lines.push(`### ${course.code} ${course.name}`, '');
    const meta = [course.kind, ...course.tags].filter(Boolean).join(' · ');
    if (meta) lines.push(`${meta}`, '');
    for (const group of course.lines) {
      lines.push(`- **${group.label}**`);
      for (const line of group.lines) lines.push(`  - ${md(line)}`);
    }
    lines.push('');
  }

  lines.push('## 资料来源与致谢', '');
  lines.push(
    '以下列出本站收录的公开来源，所有资料均跳转至原始页面，版权与授权以原站为准；评课社区部分附件需登录后在原帖获取。',
    '',
  );
  for (const source of report.sources) {
    lines.push(`### ${source.name}`, '');
    lines.push(`- 类型：${SOURCE_KIND_LABELS[source.kind] ?? source.kind}`);
    lines.push(`- 地址：${source.url ? `<${source.url}>` : '（未登记）'}`);
    if (source.maintainer) lines.push(`- 维护者：${md(source.maintainer)}`);
    if (source.github) {
      lines.push(
        `- GitHub：${md(source.github.owner)}/${md(source.github.repo)}（分支 ${md(source.github.branch)}）`,
      );
    }
    if (source.notes) lines.push(`- 说明：${md(source.notes)}`);
    lines.push(`- 关联资料入口：${source.usage} 处`);
    lines.push('');
  }

  lines.push('## 检索记录', '');
  lines.push('记录整理过程中核查过的来源与检索结果，供后续查缺与复核参考。', '');

  if (report.generalLogs.length > 0) {
    lines.push('### 通用来源检索', '');
    for (const entry of report.generalLogs) {
      lines.push(...logEntryLines(entry));
    }
    lines.push('');
  }

  for (const course of report.courseLogs) {
    lines.push(`### ${course.code} ${course.name}`, '');
    for (const entry of course.entries) {
      lines.push(...logEntryLines(entry));
    }
    lines.push('');
  }

  if (report.unmappedLogs.length > 0) {
    lines.push('### 未关联课程的记录', '');
    for (const entry of report.unmappedLogs) {
      lines.push(...logEntryLines(entry));
    }
    lines.push('');
  }

  lines.push('## 待复核与未收录记录', '');
  if (report.blocked.length === 0) {
    lines.push('（暂无记录。）');
  } else {
    for (const entry of report.blocked) {
      const channel = CHANNEL_LABELS[entry.channel] ?? entry.channel ?? '渠道未记录';
      const outcome = RESEARCH_OUTCOME_LABELS[entry.outcome] ?? entry.outcome;
      const scope = entry.codes.length > 0 ? `课程 ${entry.codes.join('、')}` : '通用来源';
      const url = entry.url ? `<${entry.url}>` : '（未记录 URL）';
      const note = entry.notes ? `：${md(entry.notes)}` : '';
      lines.push(`- ${md(scope)} · ${md(channel)} · ${md(outcome)} · ${md(url)}${note}`);
    }
  }
  lines.push('');

  lines.push('## 外链可用性巡检', '');
  if (report.checkedAt) {
    lines.push(`- 最近检查：${report.checkedAt}`);
    lines.push(`- 巡检范围：${healthScopeText(report.health)}。`);
    lines.push(`- 巡检结果：${healthCountsText(report.health)}。`);
    for (const note of healthEvidenceNotes(report.health)) lines.push(`- ${note}`);
    lines.push(`- 说明：${HEALTH_METHOD_NOTE}`);
  } else {
    lines.push('- 本次离线构建未包含巡检快照，定时巡检结果随站点发布更新。');
  }
  lines.push('');

  return `${lines.join('\n').trimEnd()}\n`;
}

/* ------------------------------ sources.html ------------------------------ */

function htmlLink(url, label) {
  const safe = safeExternalUrl(url);
  if (!safe) return escapeHtml(label ?? url ?? '');
  return `<a href="${escapeHtml(safe)}" rel="noopener noreferrer nofollow">${escapeHtml(label ?? safe)}</a>`;
}

function renderHtmlLogEntry(entry) {
  const channel = CHANNEL_LABELS[entry.channel] ?? entry.channel ?? '渠道未记录';
  const outcome = RESEARCH_OUTCOME_LABELS[entry.outcome] ?? entry.outcome ?? '结果未记录';
  const parts = [
    `<li class="log-entry"><p class="meta-line"><span>${escapeHtml(entry.date ?? '日期未记录')}</span><span>${escapeHtml(channel)}</span><span>${escapeHtml(outcome)}</span>${entry.url ? `<span>${htmlLink(entry.url, entry.url)}</span>` : ''}</p>`,
  ];
  const details = [];
  if (entry.query) details.push(`<li>查询：${escapeHtml(oneLine(entry.query))}</li>`);
  if (entry.checked_scope)
    details.push(`<li>检查范围：${escapeHtml(oneLine(entry.checked_scope))}</li>`);
  if (entry.notes) details.push(`<li>说明：${escapeHtml(oneLine(entry.notes))}</li>`);
  if (Array.isArray(entry.source_ids) && entry.source_ids.length > 0) {
    details.push(`<li>来源 ID：${escapeHtml(entry.source_ids.join('、'))}</li>`);
  }
  if (details.length > 0) parts.push(`<ul>${details.join('')}</ul>`);
  parts.push('</li>');
  return parts.join('');
}

function renderSourcesHtml(report) {
  const stats = report.catalog?.stats ?? {};
  const statLabels = {
    repo_views_yesterday: '仓库昨日浏览（UTC）',
    repo_views_14d: '仓库浏览（近 14 天）',
    site_views_yesterday: '网站昨日浏览（UTC）',
    site_total_views: '网站累计浏览',
  };
  const hasStats =
    Object.keys(statLabels).some((key) => stats[key] != null) ||
    stats.repo_views_date_utc ||
    stats.site_views_date_utc ||
    stats.collected_at;

  const parts = [];
  parts.push(`<!doctype html>
<html lang="zh-CN" data-theme="light">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
    <meta name="color-scheme" content="light dark">
    <meta name="description" content="也西书架收录的公开资料来源、检索记录与致谢。">
    <title>来源、检索记录与致谢 · 也西书架</title>
    <link rel="icon" type="image/png" href="assets/logo.png">
    <script>try{var t=localStorage.getItem('ustc-course-nav.theme');document.documentElement.dataset.theme=t==='dark'||t==='system'?t:'light';}catch{document.documentElement.dataset.theme='light';}</script>
    <link rel="stylesheet" href="assets/style.css">
    <script type="module" src="assets/mode.mjs"></script>
    <script type="module" src="assets/announcements.mjs"></script>
  </head>
  <body data-page="sources">
    <a class="skip-link" href="#main">跳到主要内容</a>
    <header class="site-header">
      <div class="wrap header-inner">
        <p class="brand">
          <a href="./">
            <img class="brand-logo" src="assets/logo.png" alt="" width="28" height="28">
            <svg class="brand-slash" viewBox="0 0 16 22" fill="none" stroke="currentColor" stroke-width="1.35" aria-hidden="true">
              <path d="M13 2L3 20"></path>
            </svg>
            <span class="brand-text">也西书架</span>
          </a>
        </p>
        <nav class="site-nav" aria-label="主导航">
          <div class="nav-icon-group">
            <button type="button" class="icon-circle-btn announcement-toggle" aria-label="公告栏" title="公告栏" aria-haspopup="dialog" aria-expanded="false" aria-controls="announcements" hidden>
              <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M6.5 2.75V6.25M13.5 2.75V6.25"></path>
                <rect x="2.75" y="6.25" width="14.5" height="10.75" rx="2"></rect>
                <path d="M6 10.25h8M6 13.5h5.25"></path>
              </svg>
            </button>
            <button type="button" class="icon-circle-btn mode-icon-btn" data-mode-toggle aria-pressed="false" aria-label="切换简洁或详细模式" hidden>
              <svg class="icon-mode-compact" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="4" y="2.5" width="12" height="15" rx="2"></rect>
                <path d="M7.5 7.5h5M7.5 11.5h3.5"></path>
              </svg>
              <svg class="icon-mode-detailed" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="4" y="2.5" width="12" height="15" rx="2"></rect>
                <path d="M7 6.5h6M7 9.5h6M7 12.5h6M7 15h4"></path>
              </svg>
            </button>
            <button type="button" class="icon-circle-btn theme-icon-btn" data-theme-toggle aria-label="切换外观主题" hidden>
              <svg class="icon-theme-light" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="10" cy="10" r="3.5"></circle>
                <path d="M10 2.5v1.5M10 16v1.5M2.5 10H4M16 10h1.5M4.7 4.7l1.05 1.05M14.25 14.25l1.05 1.05M15.3 4.7l-1.05 1.05M5.75 14.25l-1.05 1.05"></path>
              </svg>
              <svg class="icon-theme-dark" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M16.2 12.6A6.8 6.8 0 0 1 7.4 3.8a7 7 0 1 0 8.8 8.8Z"></path>
              </svg>
              <svg class="icon-theme-system" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="2.75" y="3.5" width="14.5" height="9.75" rx="1.6"></rect>
                <path d="M7.5 16.5h5M10 13.25v3.25"></path>
              </svg>
            </button>
          </div>
          <a href="./">课程目录</a>
          <a href="sources.html" aria-current="page">来源与致谢</a>
        </nav>
      </div>
    </header>
    <main id="main" class="wrap" tabindex="-1">
      <div class="page-top-bar">
        <p class="breadcrumb"><a href="./">← 返回课程目录</a></p>
      </div>
      <header class="page-hero">
        <div class="hero-main">
          <h1>来源、检索记录与致谢</h1>
          <p class="intro">感谢历届中科大师生与社区维护者公开分享课程资料。本页列出本站收录的全部公开来源，点击即可前往原站。</p>
          <p class="intro">转载或集成本站受保护的索引与报告前，请查看<a href="data/LICENSE.txt">数据许可与合作方式</a>。</p>
        </div>
      </header>
`);

  parts.push(`      <section class="sources-section" aria-labelledby="overview-heading">
        <h2 id="overview-heading">概览</h2>
        <div class="overview-cards">
          <div class="stat-card">
            <span class="stat-label">本科课程</span>
            <strong class="stat-number">${report.courseCount} <small>门</small></strong>
            <span class="stat-sub">已收录 ${report.withResources} 门 · 暂未收录 ${report.withoutResources} 门</span>
          </div>
          <div class="stat-card">
            <span class="stat-label">收录资料</span>
            <strong class="stat-number">${report.resources} <small>条</small></strong>
            <span class="stat-sub">覆盖 ${report.coverage.length} 门课程</span>
          </div>
          <div class="stat-card">
            <span class="stat-label">资料来源</span>
            <strong class="stat-number">${report.sourceCount} <small>个</small></strong>
            <span class="stat-sub">关联正式资料 ${report.usedSourceCount} 个</span>
          </div>
          <div class="stat-card">
            <span class="stat-label">检索记录</span>
            <strong class="stat-number">${report.logCount} <small>条</small></strong>
            <span class="stat-sub">覆盖 ${report.courseLogs.length} 门课程</span>
          </div>
        </div>
        ${report.incomplete.length > 0 ? `<p class="mode-detail">尚有 ${report.incomplete.length} 门课程待补齐三条检索路径记录。</p>` : ''}
      </section>
`);

  parts.push(
    '      <section class="sources-section" aria-labelledby="sources-heading">\n        <h2 id="sources-heading">资料来源</h2>\n        <ul class="source-list" role="list">',
  );
  for (const source of report.sources) {
    const meta = [
      `<span>类型：${escapeHtml(SOURCE_KIND_LABELS[source.kind] ?? source.kind ?? '未登记')}</span>`,
      source.maintainer ? `<span>维护者：${escapeHtml(source.maintainer)}</span>` : '',
      `<span>引用 ${source.usage} 处</span>`,
    ]
      .filter(Boolean)
      .join('');
    const github = source.github
      ? `<p class="meta-line mode-detail">GitHub：${escapeHtml(source.github.owner)}/${escapeHtml(source.github.repo)}（分支 ${escapeHtml(source.github.branch)}）</p>`
      : '';
    parts.push(`          <li class="source-entry">
            <h3>${escapeHtml(source.name)}</h3>
            <p class="meta-line">${meta}</p>
            <p class="meta-line">${source.url ? htmlLink(source.url, source.url) : '（暂无地址）'}</p>
            ${github}
            ${source.notes ? `<p class="source-note mode-detail">${escapeHtml(oneLine(source.notes))}</p>` : ''}
          </li>`);
  }
  parts.push('        </ul>\n      </section>\n');

  parts.push(`      <section class="sources-section" aria-labelledby="coverage-heading">
        <h2 id="coverage-heading">已收录课程一览</h2>
        <p class="mode-compact">共 ${report.coverage.length} 门课程已收录资料，切换至详细模式可展开逐条明细。</p>
        <p class="mode-detail">试题按原件年份或学年列出，同年不同卷次各自保留。</p>
`);
  if (report.coverage.length === 0) {
    parts.push('        <p>暂未收录课程资料。</p>\n');
  } else {
    parts.push('        <div class="coverage-grid mode-detail">');
    for (const course of report.coverage) {
      const meta = [course.kind, ...course.tags].filter(Boolean).join(' · ');
      parts.push(
        `          <article class="coverage-card"><h3>${escapeHtml(course.code)} ${escapeHtml(course.name)}</h3>`,
      );
      if (meta) parts.push(`          <p class="meta-line">${escapeHtml(meta)}</p>`);
      parts.push('          <ul>');
      for (const group of course.lines) {
        parts.push(`            <li><strong>${escapeHtml(group.label)}</strong><ul>`);
        for (const line of group.lines) parts.push(`              <li>${escapeHtml(line)}</li>`);
        parts.push('            </ul></li>');
      }
      parts.push('          </ul></article>');
    }
    parts.push('        </div>\n');
  }
  parts.push('      </section>\n');

  parts.push(`      <section class="sources-section mode-detail" aria-labelledby="logs-heading">
        <h2 id="logs-heading">检索记录</h2>
        <p>整理过程中核查过的公开来源与检索记录，供后续查缺与复核参考。</p>
`);
  if (report.generalLogs.length > 0) {
    parts.push('        <h3>通用来源检索</h3>\n        <ul class="log-list" role="list">');
    for (const entry of report.generalLogs) parts.push(`          ${renderHtmlLogEntry(entry)}`);
    parts.push('        </ul>');
  }
  for (const course of report.courseLogs) {
    parts.push(`        <details class="log-details">
          <summary>${escapeHtml(course.code)} ${escapeHtml(course.name)}（${course.entries.length} 条）</summary>
          <ul class="log-list" role="list">`);
    for (const entry of course.entries) parts.push(`            ${renderHtmlLogEntry(entry)}`);
    parts.push('          </ul>\n        </details>');
  }
  if (report.unmappedLogs.length > 0) {
    parts.push('        <h3>未关联课程的记录</h3>\n        <ul class="log-list" role="list">');
    for (const entry of report.unmappedLogs) parts.push(`          ${renderHtmlLogEntry(entry)}`);
    parts.push('        </ul>');
  }
  parts.push('      </section>\n');

  parts.push(
    '      <section class="sources-section mode-detail" aria-labelledby="blocked-heading">\n        <h2 id="blocked-heading">待复核与未收录记录</h2>',
  );
  if (report.blocked.length === 0) {
    parts.push('        <p>暂无记录。</p>');
  } else {
    parts.push('        <ul class="blocked-list">');
    for (const entry of report.blocked) {
      const channel = CHANNEL_LABELS[entry.channel] ?? entry.channel ?? '渠道未记录';
      const outcome = RESEARCH_OUTCOME_LABELS[entry.outcome] ?? entry.outcome;
      const scope = entry.codes.length > 0 ? `课程 ${entry.codes.join('、')}` : '通用来源';
      const link = entry.url ? htmlLink(entry.url, entry.url) : '（未记录 URL）';
      const note = entry.notes ? `：${escapeHtml(oneLine(entry.notes))}` : '';
      parts.push(
        `          <li>${escapeHtml(scope)} · ${escapeHtml(channel)} · ${escapeHtml(outcome)} · ${link}${note}</li>`,
      );
    }
    parts.push('        </ul>');
  }
  parts.push('      </section>\n');

  if (report.checkedAt) {
    const notes = healthEvidenceNotes(report.health);
    parts.push(`      <section class="sources-section" aria-labelledby="health-heading">
        <h2 id="health-heading">外链可用性巡检</h2>
        <div class="health-card">
          <p>最近巡检（北京时间）：${escapeHtml(formatBeijingTime(report.checkedAt))}，${escapeHtml(healthScopeText(report.health))}。</p>
          <p>巡检结果：${escapeHtml(healthCountsText(report.health))}。</p>
          ${notes.map((note) => `<p>${escapeHtml(note)}</p>`).join('\n          ')}
          <p class="mode-detail">${escapeHtml(HEALTH_METHOD_NOTE)}各条链接的巡检状态可在对应课程详情页的详细模式查看。</p>
        </div>
      </section>
`);
  }

  parts.push(`    </main>
    <footer class="site-footer">
      <div class="wrap footer-inner">
        <div class="footer-notes">
          <p>资料均直达原站，版权归原作者所有。</p>
          <p>如果这个项目对你有帮助，欢迎到<a href="https://github.com/TwinJades/USTC_Study_Materials_Navigation">我的仓库</a>点一颗 Star 支持，谢谢！</p>
        </div>
        <dl id="site-stats" class="site-stats" aria-label="访问统计"${hasStats ? '' : ' hidden'}>
          ${Object.entries(statLabels)
            .map(([key, label]) => {
              const value = stats[key];
              const date =
                key === 'repo_views_yesterday'
                  ? stats.repo_views_date_utc
                  : key === 'site_views_yesterday'
                    ? stats.site_views_date_utc
                    : null;
              const visible = value != null || date;
              return `<div class="stat-pill" data-stat-item="${key}"${visible ? '' : ' hidden'}>
            <dt>${label}${date ? ` · ${escapeHtml(date)}` : ''}</dt>
            <dd data-stat-value="${key}">${value?.toLocaleString('zh-CN') ?? (visible ? '暂无数据' : '')}</dd>
          </div>`;
            })
            .join('\n          ')}
          ${
            stats.collected_at
              ? `<div class="stat-pill" data-stat-item="collected_at">
            <dt>统计更新（北京时间）</dt>
            <dd><time datetime="${escapeHtml(stats.collected_at)}" data-stat-value="collected_at">${escapeHtml(stats.collected_at_beijing)}</time></dd>
          </div>`
              : ''
          }
        </dl>
      </div>
    </footer>
  </body>
</html>
`);
  return parts.join('\n');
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
  const courseFiles = catalog.courses.map((course) => {
    const sources = Object.fromEntries(
      course.resources.flatMap(({ locations }) =>
        locations.map(({ source_id }) => [source_id, sourceNames.get(source_id)]),
      ),
    );
    const content = serializeJson({
      schema_version: 1,
      ...course,
      sources,
    });
    return {
      code: course.code,
      file: `data/agent/courses/${encodeURIComponent(course.code)}.json`,
      content,
      sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
    };
  });
  const courseHashes = {
    schema_version: 1,
    hashes: Object.fromEntries(courseFiles.map(({ code, sha256 }) => [code, sha256])),
  };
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
    ['data/agent/course-hashes.json', serializeJson(courseHashes)],
    ...courseFiles.map(({ file, content }) => [file, content]),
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
  const pageData = buildPageData(pageCatalog);
  const report = buildReport(dataset, catalog, partitions);
  const docs = renderDocs(report);
  const sourcesHtml = renderSourcesHtml(report);

  const agentFiles = buildAgentFiles(catalog);

  const siteFiles = await listSiteFiles();
  const generated = [
    ...partitions.files.map((file) => toPosix(file.path)),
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

  for (const relativePath of siteFiles) {
    const target = path.join(DIST_DIR, ...relativePath.split('/'));
    await mkdir(path.dirname(target), { recursive: true });
    const source = path.join(SITE_DIR, ...relativePath.split('/'));
    if ((counter || selfHosted) && relativePath.endsWith('.html')) {
      const page = relativePath === 'index.html' ? '/' : `/${relativePath}`;
      const html = await readFile(source, 'utf8');
      await writeText(target, selfHosted ? addSelfHostedCounter(html) : addCounter(html, page));
    } else await copyFile(source, target);
  }
  await writeText(absolute('dist/data/site/index.json'), `${JSON.stringify(pageData.index)}\n`);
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
    `  分区文件 ${partitions.files.length} 个；站点文件 ${siteFiles.length} 个；已生成首页索引及 ${pageData.courseFiles.size} 份单课详情`,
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

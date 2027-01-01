/**
 * 旧资料重整（#24）：把旧条目与旧入口投影为「按套的条目 + 稳定文件 + 稳定入口」。
 *
 * migrate(dataset) 是纯函数：不读写文件、不联网、不取当前时间，同一输入必得同一输出。
 * 它只做三件事：
 *   1. 脚本提取：把旧记录里已经写明的文字（标题、说明、文件名、既有角色与取样摘要）提取成候选字段，
 *      每个候选都带 basis（字段与命中的原文）；提取到互相矛盾的结论时不取舍，改为升审。
 *   2. 应用手工证据：data/review/relations.json 里的每条记录都带证据，migrate 只照做，不替证据下结论。
 *   3. 对账：为每个旧条目、每个旧入口各写一条处置事件，并列出待复核问题。
 * 正文是否读过、结论是否定案，都由手工证据记录；脚本从不生成正文摘录或复核结论。
 */

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { createPaths } from './data.mjs';

export const MIGRATION_SCHEMA_VERSION = 1;
export const REVIEW_SCHEMA_VERSION = 1;

export const TERM_IDS = Object.freeze(['fall', 'spring', 'summer']);
export const ENTRY_KINDS = Object.freeze(['set', 'collection', 'directory', 'material']);
export const FILE_ROLES = Object.freeze([
  'paper',
  'solution',
  'combined',
  'submission',
  'material',
  'attachment',
]);
export const SOLUTION_KINDS = Object.freeze([
  'combined',
  'separate',
  'answers_only',
  'none',
  'unknown',
]);
export const OPEN_KINDS = Object.freeze(['file', 'file_page', 'directory', 'post', 'page']);
export const RELATION_TYPES = Object.freeze([
  'solution_for',
  'combined_for',
  'part_of',
  'explains',
  'errata_for',
  'other_version_of',
  'same_bytes_as',
  'different_set',
]);
export const REVIEW_KINDS = Object.freeze([
  'fact',
  'group',
  'split',
  'relation',
  'conflict',
  'decision',
]);
export const EVIDENCE_LEVELS = Object.freeze(['entry', 'body']);
export const ISSUE_SEVERITIES = Object.freeze(['escalate', 'review', 'note']);
export const LEDGER_ACTIONS = Object.freeze(['kept', 'merged', 'split', 'deduped']);

const ACTOR = Object.freeze({
  kind: 'script',
  name: 'scripts/lib/migration.mjs',
  version: MIGRATION_SCHEMA_VERSION,
});

const SEASON_TERM = Object.freeze({ 春: 'spring', 秋: 'fall', 夏: 'summer' });
const SEMESTER_TERM = Object.freeze({ 一: 'fall', 二: 'spring', 1: 'fall', 2: 'spring' });
const FILE_TERM = Object.freeze({ Sp: 'spring', Fa: 'fall', Su: 'summer' });
const COLLECTION_PATTERN = /汇编|合集|题库|历年|多年|合订|压缩包|真题集|试卷集|成套|多份/;
const SOLUTION_PATTERN =
  /答案|解答|题解|解析|solution|(?:^|[\s_\-.])sol(?:[\s_\-.]|$)|(?:^|[\s_\-.])ans(?:[\s_\-.]|$)/i;
const PAPER_PATTERN =
  /试卷|试题|题卷|期末|期中|小测|作业|exam|final|midterm|quiz|(?:^|[\s_\-.])hw\d/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
// 目录单元格里表示班级、学院或考试性质的词，不是教师姓名。
const NON_PERSON_LABELS = new Set([
  '核院',
  '老师',
  '教师',
  '助教',
  '样卷',
  '期中',
  '期末',
  '补考',
  '重修',
  '少年班',
  '创新班',
  '强基',
  '拔尖',
  '无答案',
]);
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/* ------------------------------------------------------------------ */
/* 小工具                                                               */
/* ------------------------------------------------------------------ */

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function text(value) {
  return typeof value === 'string' ? value.normalize('NFKC') : '';
}

function digest(...parts) {
  return createHash('sha256').update(parts.join('\u0000')).digest('hex');
}

function stableId(prefix, ...parts) {
  return `${prefix}-${digest(...parts).slice(0, 12)}`;
}

function unique(values) {
  return [...new Set(values)];
}

function sortedNumbers(values) {
  return [...new Set(values)].sort((a, b) => a - b);
}

/** 解析「条目#入口序号」形式的引用；没有序号时 index 为 null。 */
export function parseRef(ref) {
  if (typeof ref !== 'string') return null;
  const hash = ref.lastIndexOf('#');
  if (hash < 0) return { resource_id: ref, index: null };
  const tail = ref.slice(hash + 1);
  if (!/^\d+$/.test(tail)) return { resource_id: ref, index: null };
  return { resource_id: ref.slice(0, hash), index: Number(tail) };
}

function refOf(resourceId, index) {
  return index === null || index === undefined ? resourceId : `${resourceId}#${index}`;
}

function decodePath(url) {
  if (typeof url !== 'string' || !url) return '';
  try {
    return decodeURIComponent(new URL(url).pathname);
  } catch {
    return url;
  }
}

function basenameOf(url) {
  const pathname = decodePath(url);
  const name = pathname.split('/').filter(Boolean).pop();
  return name ?? '';
}

function formatOf(name) {
  const match = /\.([A-Za-z0-9]{1,8})$/.exec(name);
  return match ? match[1].toLowerCase() : null;
}

function isSnapshot(value) {
  return (
    isObject(value) &&
    typeof value.sha256 === 'string' &&
    SHA256_PATTERN.test(value.sha256) &&
    Number.isInteger(value.bytes) &&
    value.bytes > 0 &&
    typeof value.checked_at === 'string' &&
    ISO_DATE_PATTERN.test(value.checked_at)
  );
}

function isDirectoryLocation(location) {
  if (location.page_kind === 'directory') return true;
  if (location.download_url) return false;
  return typeof location.page_url === 'string' && /\/tree\//.test(location.page_url);
}

/** 点开入口会到哪里：直达文件、文件页、目录、原帖或普通页面。 */
export function opensOf(location) {
  if (location.download_url) return 'file';
  if (isDirectoryLocation(location)) return 'directory';
  if (location.access === 'login') return 'post';
  if (location.download_page || location.page_kind === 'file') return 'file_page';
  return 'page';
}

function locationKey(location) {
  return [
    text(location.source_id),
    text(location.page_url),
    text(location.download_page),
    text(location.download_url),
  ].join('\u0001');
}

function locationUrl(location) {
  return location.download_url ?? location.download_page ?? location.page_url ?? null;
}

/* ------------------------------------------------------------------ */
/* 脚本提取：只读旧记录里已经写明的文字                                  */
/* ------------------------------------------------------------------ */

function resourceTexts(resource) {
  const texts = [
    { field: 'title', value: text(resource.title) },
    { field: 'notes', value: text(resource.notes) },
    { field: 'coverage.note', value: text(resource.coverage?.note) },
  ];
  for (const location of asArray(resource.locations)) {
    for (const field of ['download_url', 'page_url']) {
      const name = basenameOf(location[field]);
      if (name) texts.push({ field: `locations.${field}`, value: name });
    }
  }
  return texts.filter((item) => item.value);
}

/**
 * 学期只从三类明确写明的文字里取：标题、上游文件名、以及旧说明里
 * 「卷面/首页学期：…」「行年份：…」这两种结构化短语。说明里的其他学年文字
 * 可能是在讲别的学期或别的课程，不作为本条目的学期依据。
 */
function extractTermSignals(resource) {
  const signals = [];
  const seen = new Set();
  const years = asArray(resource.coverage?.years).filter(Number.isInteger);
  const push = (term, year, academicYear, field, match) => {
    if (!TERM_IDS.includes(term)) return;
    const key = `${term}|${year ?? ''}|${academicYear ?? ''}|${field}|${match}`;
    if (seen.has(key)) return;
    seen.add(key);
    signals.push({ term, year, academic_year: academicYear, basis: { field, match } });
  };
  const scan = (value, field) => {
    for (const match of value.matchAll(
      /(\d{4})\s*[-—–~至到]\s*(\d{4})\s*学年\s*第\s*([一二1-2])\s*学期/g,
    )) {
      const term = SEMESTER_TERM[match[3]];
      const endYear = Number(match[2]);
      push(
        term,
        term === 'spring' ? endYear : endYear - 1,
        `${match[1]}-${match[2]}`,
        field,
        match[0],
      );
    }
    for (const match of value.matchAll(
      /(\d{4})\s*[-—–~至到]\s*(\d{4})\s*学年\s*(春|秋|夏)(?:季)?(?:学期)?/g,
    )) {
      const term = SEASON_TERM[match[3]];
      const endYear = Number(match[2]);
      push(
        term,
        term === 'spring' ? endYear : endYear - 1,
        `${match[1]}-${match[2]}`,
        field,
        match[0],
      );
    }
    for (const match of value.matchAll(/(?<!\d)(\d{4})\s*年?\s*(春|秋|夏)(?:季)?(?:学期)?/g)) {
      push(SEASON_TERM[match[2]], Number(match[1]), null, field, match[0]);
    }
    for (const match of value.matchAll(/(?<!\d)(\d{2})\s*(春|秋|夏)(?=[核院A-Z（(、，,\s]|$)/g)) {
      const year = 2000 + Number(match[1]);
      if (!years.includes(year)) continue;
      push(SEASON_TERM[match[2]], year, null, field, match[0]);
    }
    for (const match of value.matchAll(/(?<!\d)(\d{2})(Sp|Fa|Su)(?=[A-Z])/g)) {
      push(FILE_TERM[match[2]], 2000 + Number(match[1]), null, field, match[0]);
    }
    for (const match of value.matchAll(/第\s*([一二1-2])\s*学期/g)) {
      push(SEMESTER_TERM[match[1]], null, null, field, match[0]);
    }
  };
  scan(text(resource.title), 'title');
  for (const location of asArray(resource.locations)) {
    for (const field of ['download_url', 'page_url']) {
      const name = basenameOf(location[field]);
      if (name) scan(name, `locations.${field}`);
    }
  }
  for (const [field, raw] of [
    ['notes', resource.notes],
    ['coverage.note', resource.coverage?.note],
  ]) {
    const value = text(raw);
    for (const match of value.matchAll(
      /(?:卷面(?:\/首页)?|首页|卷头)学期[：:]\s*([^；;。\n]{4,40})/g,
    )) {
      scan(match[1], `${field}「卷面学期」`);
    }
    // 「2023 秋-2024 春」是整行的学年范围，不能只取前半段断定考试在秋季。
    for (const match of value.matchAll(
      /行年份[：:]\s*(\d{4}\s*(?:春|秋|夏))(?=\s*(?:[;；。\n]|$))/g,
    )) {
      scan(match[1], `${field}「行年份」`);
    }
  }
  return signals;
}

function splitNames(value) {
  return value
    .split(/[、/，,和及与]/)
    .map((name) => name.trim())
    .filter((name) => /^[一-龥]{2,4}$/.test(name));
}

function extractTeacherSignals(resource) {
  const signals = [];
  const title = text(resource.title);
  for (const match of title.matchAll(/[（(]([^（）()]{2,16}?)班(?:[，,][^（）()]*)?[）)]/g)) {
    const names = splitNames(match[1]);
    if (names.length)
      signals.push({ names, class_label: null, basis: { field: 'title', match: match[0] } });
  }
  for (const item of resourceTexts(resource).filter((entry) => entry.field !== 'title')) {
    for (const match of item.value.matchAll(
      /单元格[：:]\s*([^；;。\n]{2,20}?)\s*[（(]([A-Z])[）)]/g,
    )) {
      const raw = match[1].trim();
      const stripped = raw
        .replace(/^\d{2,4}\s*(?:春|秋|夏)\s*(?:期中|期末)?/, '')
        .replace(/(?:期中|期末)$/, '')
        .trim();
      const basis = { field: item.field, match: match[0] };
      if (/^(?:未知老师|未知|未知教师)$/.test(stripped)) {
        signals.push({ names: [], class_label: match[2], unknown: true, basis });
      } else if (/^[一-龥]{2,4}$/.test(stripped) && !NON_PERSON_LABELS.has(stripped)) {
        signals.push({ names: [stripped], class_label: match[2], basis });
      } else if (stripped) {
        signals.push({ names: [], class_label: match[2], ambiguous: stripped, basis });
      }
    }
  }
  return signals;
}

function candidateEntryKind(resource) {
  const title = text(resource.title);
  const notes = text(resource.notes);
  const locations = asArray(resource.locations);
  if (locations.length && locations.every(isDirectoryLocation)) return 'directory';
  if (COLLECTION_PATTERN.test(title)) return 'collection';
  if (resource.type === 'exams' || resource.type === 'homework') {
    const years = asArray(resource.coverage?.years);
    if (years.length > 1 || resource.coverage?.exam_kind === 'mixed') return 'collection';
    return 'set';
  }
  if (COLLECTION_PATTERN.test(notes) && /压缩包|合集|汇编|题库/.test(notes)) return 'collection';
  return 'material';
}

function attachmentRole(locationFact, resource, location, attachments) {
  if (locationFact.file?.role === 'unknown')
    return { role: null, source: 'review-unknown', basis: null };
  if (locationFact.file?.role) {
    return { role: locationFact.file.role, source: 'review', basis: null };
  }
  if (attachments.length) return { role: 'attachment', source: 'script', basis: null };
  const candidate = candidateRole(resource, location);
  return { role: candidate.role, source: candidate.source, basis: candidate.basis };
}

function candidateRole(resource, location) {
  if (location.role === 'solution')
    return { role: 'solution', source: 'location.role', basis: null };
  if (resource.type !== 'exams' && resource.type !== 'homework') {
    return { role: 'material', source: 'script', basis: null };
  }
  if (resource.coverage?.answer_role && resource.locations.length === 1)
    return {
      role: resource.coverage.answer_role,
      source: 'review',
      basis: resource.coverage.review_url,
    };
  const name = basenameOf(location.download_url ?? location.page_url) ?? '';
  const basis = { field: 'filename', match: name.slice(0, 120) };
  // An answer flag alone says nothing about which file contains the answers.
  if (SOLUTION_PATTERN.test(name)) return { role: null, source: 'script', basis };
  if (PAPER_PATTERN.test(name)) return { role: 'paper', source: 'script', basis };
  // 旧记录写明本条不含答案时，这份文件就是题面；
  // 写明含答案时不代表每份文件都是合一版，不据此推断任何文件的用途。
  if (resource.coverage?.has_solutions === false)
    return {
      role: 'paper',
      source: 'script',
      basis: { field: 'coverage.has_solutions', match: 'false' },
    };
  return { role: null, source: 'script', basis };
}

/** 证据里的教师可能是字符串（可含顿号分隔的多位教师），也可能是数组。 */
function teacherNames(value) {
  const names = typeof value === 'string' ? [value] : asArray(value);
  return names
    .filter((name) => typeof name === 'string')
    .flatMap((name) =>
      name
        .split(/[、，,/]/)
        .map((part) => part.trim())
        .filter(Boolean),
    );
}

/**
 * 同一份题面常同时有文件页入口与直链入口，两条入口各建一条文件记录。
 * 按入口关系（同名且共用页面地址）归并成一份题面，再用可配对的取样摘要选定目标；
 * 归并后仍有歧义就不配对，不随便取第一份。
 */
function pairingPaper(papers, entryById) {
  const clusters = [];
  for (const file of papers) {
    const pages = new Set(
      file.entry_ids
        .map((id) => entryById.get(id)?.page_url)
        .filter((url) => typeof url === 'string' && url),
    );
    let cluster = null;
    for (const candidate of clusters) {
      if (!file.name || !candidate.name || file.name !== candidate.name) continue;
      if ([...pages].some((url) => candidate.pages.has(url))) {
        cluster = candidate;
        break;
      }
    }
    if (!cluster) {
      cluster = { name: file.name, pages: new Set(), files: [] };
      clusters.push(cluster);
    }
    for (const url of pages) cluster.pages.add(url);
    cluster.files.push(file);
  }
  if (clusters.length !== 1) return null;
  const files = clusters[0].files;
  if (files.length === 1) return files[0];
  const sampled = files.filter((file) => file.sha256);
  if (unique(sampled.map((file) => file.sha256)).length !== 1) return null;
  return sampled[0];
}

/* ------------------------------------------------------------------ */
/* 手工证据                                                             */
/* ------------------------------------------------------------------ */

function validateEvidence(record) {
  if (!Array.isArray(record.evidence) || record.evidence.length === 0)
    return 'evidence 必须是非空数组';
  for (const item of record.evidence) {
    if (!isObject(item)) return 'evidence 必须是对象数组';
    if (!EVIDENCE_LEVELS.includes(item.level))
      return `evidence.level 必须是 ${EVIDENCE_LEVELS.join(' / ')}`;
    if (typeof item.url !== 'string' || !/^https?:\/\//.test(item.url))
      return 'evidence.url 必须是 http(s) 地址';
    if (typeof item.observed !== 'string' || !item.observed.trim())
      return 'evidence.observed 必须写明实际看到的内容';
  }
  return null;
}

function validateRecord(record) {
  if (!isObject(record)) return '记录必须是对象';
  if (typeof record.id !== 'string' || !record.id.trim()) return '缺少 id';
  if (!REVIEW_KINDS.includes(record.kind)) return `未知 kind：${String(record.kind)}`;
  if (!ISO_DATE_PATTERN.test(record.checked_at ?? '')) return 'checked_at 必须是 YYYY-MM-DD';
  if (!Number.isInteger(record.round) || record.round < 1 || record.round > 3)
    return 'round 必须是 1 / 2 / 3';
  if (
    !isObject(record.actor) ||
    typeof record.actor.name !== 'string' ||
    !record.actor.name.trim()
  ) {
    return 'actor.name 必须写明实际执行核查的程序或模型';
  }
  const evidenceError = validateEvidence(record);
  if (evidenceError) return evidenceError;
  switch (record.kind) {
    case 'fact':
      return parseRef(record.ref) ? null : 'fact.ref 必须是「条目」或「条目#入口序号」';
    case 'group':
      if (typeof record.primary !== 'string') return 'group.primary 必须是旧条目 ID';
      if (!Array.isArray(record.members) || record.members.length === 0)
        return 'group.members 必须是非空数组';
      return null;
    case 'split':
      if (typeof record.resource_id !== 'string') return 'split.resource_id 必须是旧条目 ID';
      if (!Array.isArray(record.parts) || record.parts.length === 0)
        return 'split.parts 必须是非空数组';
      for (const part of record.parts) {
        if (typeof part.id !== 'string' || !part.id) return 'split.parts[].id 缺失';
        if (!Array.isArray(part.locations) || part.locations.length === 0)
          return `split.parts[${part.id}].locations 必须是非空数组`;
      }
      return null;
    case 'relation':
      if (!RELATION_TYPES.includes(record.type))
        return `relation.type 未知：${String(record.type)}`;
      if (!parseRef(record.from) || !parseRef(record.to))
        return 'relation.from / relation.to 必须是引用';
      return null;
    case 'conflict':
      if (!Array.isArray(record.refs) || record.refs.length === 0)
        return 'conflict.refs 必须是非空数组';
      if (typeof record.topic !== 'string' || !record.topic.trim()) return 'conflict.topic 缺失';
      if (!Array.isArray(record.positions) || record.positions.length < 2)
        return 'conflict.positions 至少两条';
      return null;
    case 'decision':
      if (!Array.isArray(record.resolves) || record.resolves.length === 0)
        return 'decision.resolves 必须是非空数组';
      return null;
    default:
      return '未知记录';
  }
}

function mergeFact(target, patch) {
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (key === 'teacher') target.teacher = unique([...asArray(target.teacher), ...asArray(value)]);
    else if (key === 'set' || key === 'file' || key === 'entry') {
      target[key] = { ...(target[key] ?? {}), ...value };
    } else target[key] = value;
  }
}

function emptyFact() {
  return { set: {}, file: {}, entry: {} };
}

/* ------------------------------------------------------------------ */
/* 主函数                                                               */
/* ------------------------------------------------------------------ */

export function migrate(dataset) {
  const legacy = asArray(dataset?.resources);
  const records = asArray(dataset?.review?.records);
  const issues = [];
  const addIssue = (issue) => {
    const id = stableId('iss', issue.code, (issue.refs ?? []).join('|'), issue.message);
    issues.push({ id, severity: 'review', next: 'review', evidence_refs: [], ...issue, id });
    return id;
  };

  /* 1. 旧清单 */
  const legacyById = new Map();
  for (const resource of legacy) {
    if (!isObject(resource) || typeof resource.id !== 'string') {
      addIssue({ code: 'legacy-invalid', refs: [], message: '旧条目缺少字符串 id，未纳入对账' });
      continue;
    }
    if (legacyById.has(resource.id)) {
      addIssue({
        code: 'duplicate-legacy-id',
        refs: [resource.id],
        message: `旧条目 ID 重复：「${resource.id}」`,
      });
      continue;
    }
    legacyById.set(resource.id, resource);
  }

  /* 2. 手工证据：校验、去重（相同 ID 不同内容报冲突，不覆盖） */
  const reviewById = new Map();
  const review = [];
  for (const record of records) {
    const error = validateRecord(record);
    if (error) {
      addIssue({
        code: 'review-invalid',
        refs: [String(record?.id ?? '')],
        message: `手工证据记录无效：${error}`,
      });
      continue;
    }
    if (
      record.bindings &&
      Object.entries(record.bindings).some(([ref, url]) => {
        const target = parseRef(ref);
        const location = legacyById.get(target?.resource_id)?.locations?.[target?.index];
        return !location || locationUrl(location) !== url;
      })
    ) {
      addIssue({
        code: 'review-source-changed',
        severity: 'escalate',
        next: 'second_review',
        refs: [record.id],
        message: `旧入口已变化，暂停使用核验记录「${record.id}」`,
      });
      continue;
    }
    const previous = reviewById.get(record.id);
    if (previous) {
      if (JSON.stringify(previous) !== JSON.stringify(record)) {
        addIssue({
          code: 'review-id-conflict',
          refs: [record.id],
          severity: 'escalate',
          next: 'second_review',
          message: `手工证据 ID「${record.id}」对应不同内容，保留先到的一条并升审`,
        });
      }
      continue;
    }
    reviewById.set(record.id, record);
    review.push(record);
  }

  const declaredPartIds = new Set(
    review
      .filter((item) => item.kind === 'split')
      .flatMap((item) => asArray(item.parts).map((part) => part?.id))
      .filter((id) => typeof id === 'string'),
  );
  const exists = (ref) => {
    const parsed = parseRef(ref);
    if (!parsed) return false;
    if (declaredPartIds.has(parsed.resource_id)) {
      return parsed.index === null || (Number.isInteger(parsed.index) && parsed.index >= 0);
    }
    if (parsed.index === null) return legacyById.has(parsed.resource_id);
    const resource = legacyById.get(parsed.resource_id);
    return Boolean(resource) && parsed.index < asArray(resource.locations).length;
  };
  for (const record of review) {
    const refs = [];
    if (record.kind === 'fact') refs.push(record.ref);
    if (record.kind === 'group') refs.push(record.primary, ...record.members);
    if (record.kind === 'split') refs.push(record.resource_id);
    if (record.kind === 'relation') refs.push(record.from, record.to);
    if (record.kind === 'conflict') refs.push(...record.refs);
    for (const ref of refs) {
      if (!exists(ref)) {
        addIssue({
          code: 'review-dangling-ref',
          refs: [record.id, String(ref)],
          message: `手工证据「${record.id}」引用了不存在的旧条目或入口：${String(ref)}`,
        });
      }
    }
  }

  /* 3. 分组（同一套）与拆分 */
  const groupOf = new Map();
  for (const record of review.filter((item) => item.kind === 'group')) {
    const members = [record.primary, ...record.members];
    const uniqueMembers = unique(members);
    const missing = uniqueMembers.filter((id) => !legacyById.has(id));
    const types = unique(uniqueMembers.map((id) => legacyById.get(id)?.type).filter(Boolean));
    if (missing.length || types.length > 1) {
      addIssue({
        code: 'group-rejected',
        refs: [record.id, ...uniqueMembers],
        severity: 'escalate',
        next: 'second_review',
        message: missing.length
          ? `group「${record.id}」含不存在的旧条目：${missing.join('、')}`
          : `group「${record.id}」成员类型不一致（${types.join(' / ')}），不合并`,
      });
      continue;
    }
    for (const id of uniqueMembers) groupOf.set(id, record);
  }
  const splitOf = new Map();
  for (const record of review.filter((item) => item.kind === 'split')) {
    const resource = legacyById.get(record.resource_id);
    if (!resource) continue;
    const indexes = record.parts.flatMap((part) => part.locations);
    const expected = asArray(resource.locations).map((_, index) => index);
    const complete =
      indexes.length === expected.length &&
      new Set(indexes).size === indexes.length &&
      indexes.every((index) => Number.isInteger(index) && index >= 0 && index < expected.length);
    if (!complete) {
      addIssue({
        code: 'split-rejected',
        refs: [record.id, record.resource_id],
        severity: 'escalate',
        next: 'second_review',
        message: `split「${record.id}」未恰好覆盖 ${record.resource_id} 的全部 ${expected.length} 个入口，不拆分`,
      });
      continue;
    }
    splitOf.set(record.resource_id, record);
  }

  /* 4. 定案（decision）关闭的冲突 */
  const resolvedConflicts = new Map();
  const adoptedFacts = [];
  for (const record of review.filter((item) => item.kind === 'decision')) {
    for (const id of record.resolves) {
      const target = reviewById.get(id);
      if (target?.kind === 'conflict') {
        if (!resolvedConflicts.has(id)) resolvedConflicts.set(id, []);
        resolvedConflicts.get(id).push(record.id);
      } else {
        addIssue({
          code: 'decision-dangling',
          refs: [record.id, String(id)],
          message: `decision「${record.id}」指向的冲突记录不存在：${String(id)}`,
        });
      }
    }
    if (record.adopt && record.resolves.every((id) => reviewById.get(id)?.kind === 'conflict'))
      adoptedFacts.push({ record, fact: record.adopt });
  }

  /* 5. 事实表：ref → fact */
  const facts = new Map();
  const factSources = new Map();
  const applyFact = (ref, patch, recordId) => {
    const key = String(ref);
    const fact = facts.get(key) ?? emptyFact();
    mergeFact(fact, patch);
    facts.set(key, fact);
    const sources = factSources.get(key) ?? [];
    sources.push(recordId);
    factSources.set(key, sources);
  };
  for (const record of review.filter((item) => item.kind === 'fact')) {
    const { ref, ...patch } = record;
    applyFact(ref, patch, record.id);
  }
  for (const { record, fact } of adoptedFacts) {
    if (!fact.ref) continue;
    const { ref, ...patch } = fact;
    applyFact(ref, patch, record.id);
  }

  /* 6. 脚本提取（每个旧条目一次） */
  const signalsByLegacy = new Map();
  for (const [id, resource] of legacyById) {
    signalsByLegacy.set(id, {
      term: extractTermSignals(resource),
      teacher: extractTeacherSignals(resource),
      kind: candidateEntryKind(resource),
    });
  }

  /* 7. 生成最终条目 */
  const entriesByKey = new Map();
  const entryById = new Map();
  const entries = [];
  const filesByKey = new Map();
  const files = [];
  const resources = [];
  const ledger = [];
  const legacyResourceEvents = new Map();
  const legacyLocationEvents = new Map();
  const resourceById = new Map();
  const fileByLegacyRef = new Map();
  const unitOfLegacy = new Map();

  const registerEntry = (location, legacyId, index) => {
    const key = locationKey(location);
    let entry = entriesByKey.get(key);
    const ref = { resource_id: legacyId, index };
    if (!entry) {
      entry = {
        id: stableId('ent', key),
        source_id: location.source_id ?? null,
        page_url: location.page_url ?? null,
        page_kind: location.page_kind ?? null,
        download_page: location.download_page ?? null,
        download_url: location.download_url ?? null,
        access: location.access ?? 'unknown',
        license_note: location.license_note ?? null,
        attribution: location.attribution ?? null,
        opens: opensOf(location),
        requires_login: location.access === 'login',
        file_ids: [],
        resource_ids: [],
        legacy_refs: [],
      };
      entriesByKey.set(key, entry);
      entries.push(entry);
      entryById.set(entry.id, entry);
    }
    if (!entry.legacy_refs.some((item) => item.resource_id === legacyId && item.index === index)) {
      entry.legacy_refs.push(ref);
    }
    return entry;
  };

  const registerFile = ({
    legacyId,
    index,
    location,
    entry,
    role,
    roleSource,
    roleBasis,
    fact,
    name: nameHint,
  }) => {
    const snapshot = isSnapshot(fact.file?.snapshot)
      ? fact.file.snapshot
      : isSnapshot(location.file_snapshot)
        ? location.file_snapshot
        : null;
    const attachments = asArray(location.attachment_snapshots).filter(isSnapshot);
    const name = fact.file?.name ?? nameHint ?? null;
    // 同一原帖可同时挂题面和答案。入口按 URL 共用，附件组按实测摘要区分。
    const attachmentKey = attachments
      .map(({ sha256 }) => sha256)
      .sort()
      .join(':');
    const key = snapshot ? `sha256:${snapshot.sha256}` : `url:${entry.id}:${attachmentKey}`;
    let file = filesByKey.get(key);
    if (!file) {
      file = {
        id: snapshot
          ? stableId('file', snapshot.sha256)
          : attachmentKey
            ? stableId('file', entry.id, attachmentKey)
            : stableId('file', entry.id),
        name,
        names: name ? [name] : [],
        format: fact.file?.format ?? formatOf(name ?? ''),
        role,
        role_source: roleSource,
        role_basis: roleBasis ?? null,
        solution_source: fact.file?.solution_source ?? null,
        completeness: fact.file?.completeness ?? null,
        sha256: snapshot?.sha256 ?? null,
        bytes: snapshot?.bytes ?? null,
        checked_at: snapshot?.checked_at ?? null,
        snapshot_source: snapshot
          ? isSnapshot(fact.file?.snapshot)
            ? 'review'
            : 'location'
          : null,
        attachment_snapshots: attachments.map((item) => ({ ...item })),
        entry_ids: [],
        resource_ids: [],
        legacy_refs: [],
      };
      filesByKey.set(key, file);
      files.push(file);
    }
    if (role && file.role_source !== 'review' && roleSource === 'review') {
      file.role = role;
      file.role_source = roleSource;
      file.role_basis = roleBasis ?? null;
    }
    if (fact.file?.solution_source && !file.solution_source)
      file.solution_source = fact.file.solution_source;
    if (fact.file?.completeness && !file.completeness) file.completeness = fact.file.completeness;
    if (!file.name && name) file.name = name;
    if (name && !file.names.includes(name)) file.names.push(name);
    if (!file.format && formatOf(name ?? '')) file.format = formatOf(name ?? '');
    const ref = { resource_id: legacyId, index };
    if (!file.entry_ids.includes(entry.id)) file.entry_ids.push(entry.id);
    if (!file.legacy_refs.some((item) => item.resource_id === legacyId && item.index === index)) {
      file.legacy_refs.push(ref);
    }
    fileByLegacyRef.set(refOf(legacyId, index), file.id);
    return file;
  };

  const emittedGroups = new Set();
  const emittedSplits = new Set();

  const buildResource = ({
    id,
    legacyIds,
    primary,
    locations,
    overrides,
    part,
    reviewIds = [],
  }) => {
    const courseCodes = unique(
      legacyIds.flatMap((legacyId) => asArray(legacyById.get(legacyId)?.course_codes)),
    );
    const authors = unique([
      ...asArray(primary.authors),
      ...legacyIds.flatMap((legacyId) => asArray(legacyById.get(legacyId)?.authors)),
    ]);
    const memberCoverages = legacyIds.map((legacyId) => legacyById.get(legacyId).coverage ?? {});
    const pickEnum = (key) => {
      const own = primary.coverage?.[key];
      if (own && own !== 'unknown') return own;
      for (const coverage of memberCoverages) {
        if (coverage[key] && coverage[key] !== 'unknown') return coverage[key];
      }
      return own ?? null;
    };
    const legacyHasSolutions = memberCoverages.map((coverage) => coverage.has_solutions ?? null);
    const hasSolutions =
      legacyIds.length > 1
        ? legacyHasSolutions.includes(true)
          ? true
          : legacyHasSolutions.every((value) => value === false)
            ? false
            : null
        : legacyHasSolutions[0];
    const coverage = {
      ...primary.coverage,
      years: sortedNumbers(
        memberCoverages.flatMap((item) => asArray(item.years).filter(Number.isInteger)),
      ),
      academic_years: unique(memberCoverages.flatMap((item) => asArray(item.academic_years))),
      exam_kind: pickEnum('exam_kind'),
      exam_form: pickEnum('exam_form'),
      has_solutions: hasSolutions,
      evidence_url: primary.coverage?.evidence_url ?? null,
      note: primary.coverage?.note ?? '',
    };

    const resource = {
      id,
      course_codes: courseCodes,
      type: primary.type,
      title: overrides.title ?? primary.title,
      authors,
      notes: overrides.notes ?? primary.notes ?? '',
      coverage,
      locations: [],
      verified_at: primary.verified_at ?? null,
    };
    if (primary.exercise_source) resource.exercise_source = primary.exercise_source;
    if (legacyIds.length > 1 || part) {
      resource.legacy_ids = legacyIds;
    }
    if (legacyIds.length > 1) {
      resource.merged = legacyIds
        .filter((legacyId) => legacyId !== primary.id)
        .map((legacyId) => {
          const member = legacyById.get(legacyId);
          return {
            id: member.id,
            title: member.title,
            notes: member.notes ?? '',
            coverage: member.coverage ?? {},
            verified_at: member.verified_at ?? null,
          };
        });
    }

    /* 字段：手工事实优先，其次脚本候选；矛盾即升审 */
    const termSignals = legacyIds.flatMap((legacyId) => signalsByLegacy.get(legacyId).term);
    const teacherSignals = legacyIds.flatMap((legacyId) => signalsByLegacy.get(legacyId).teacher);
    const basis = {};
    const evidenceRefs = new Set(reviewIds);
    const issueIds = [];

    const fact = facts.get(id) ?? emptyFact();
    for (const source of factSources.get(id) ?? []) evidenceRefs.add(source);
    const explicitTeacher = fact.teacher ?? teacherNames(coverage.teacher);

    const terms = unique(termSignals.map((signal) => signal.term));
    const coverageTerm =
      SEASON_TERM[coverage.term] ?? (TERM_IDS.includes(coverage.term) ? coverage.term : null);
    const reviewedTerm = fact.set.term ?? coverageTerm;
    let term = reviewedTerm;
    if (term) {
      const sources = (factSources.get(id) ?? []).join(',');
      basis.term = `review:${sources || coverage.review_url || coverage.evidence_url || ''}`;
    } else if (terms.length === 1) {
      term = terms[0];
      basis.term = `script:${termSignals[0].basis.field}`;
    } else if (terms.length > 1) {
      issueIds.push(
        addIssue({
          code: 'term-conflict',
          refs: [id],
          severity: 'escalate',
          next: 'second_review',
          message: `学期标注互相矛盾：${termSignals
            .map((signal) => `${signal.term}（${signal.basis.field}「${signal.basis.match}」）`)
            .join('；')}；不取舍`,
        }),
      );
    }
    // 秋季学期跨年是常态：目录写「2022 秋」而考试在次年 1 月，相差一年不算矛盾。
    // 年份只用来发现矛盾，不改写考试日期，也不据此认定月份。
    const coverageYear = coverage.years.length === 1 ? coverage.years[0] : null;
    const yearMismatch =
      coverageYear === null
        ? []
        : termSignals.filter(
            (signal) =>
              signal.year !== null &&
              signal.year !== coverageYear &&
              !(signal.term === 'fall' && signal.year + 1 === coverageYear),
          );
    const yearConfirmed =
      coverageYear !== null &&
      fact.set.exam_year === coverageYear &&
      (factSources.get(id) ?? []).some((ref) => {
        const record = reviewById.get(ref);
        const adopted = record.adopt ?? record;
        return (
          adopted.set?.exam_year === coverageYear && record.evidence.some((e) => e.level === 'body')
        );
      });
    if (yearMismatch.length && !yearConfirmed) {
      issueIds.push(
        addIssue({
          code: 'term-year-mismatch',
          refs: [id],
          severity: 'escalate',
          next: 'second_review',
          message: `学期文字指向 ${yearMismatch[0].year} 年，与 coverage.years=${coverageYear} 不一致；不取舍`,
        }),
      );
      // 有冲突时保留 unknown，不展示脚本给出的确定值。
      if (!reviewedTerm) {
        term = null;
        delete basis.term;
      }
    }

    let teacher = explicitTeacher;
    // 审核明确给出 [] 表示无可靠教师署名，不能从班级或课程名补猜。
    if (fact.teacher || explicitTeacher.length)
      basis.teacher = `review:${(factSources.get(id) ?? []).join(',')}`;
    else {
      const nameSets = unique(
        teacherSignals
          .filter((signal) => signal.names.length)
          .map((signal) => signal.names.join('、')),
      );
      if (nameSets.length === 1) {
        teacher = nameSets[0].split('、');
        basis.teacher = `script:${teacherSignals.find((signal) => signal.names.length).basis.field}`;
      } else if (nameSets.length > 1) {
        issueIds.push(
          addIssue({
            code: 'teacher-conflict',
            refs: [id],
            severity: 'escalate',
            next: 'second_review',
            message: `教师标注互相矛盾：${teacherSignals
              .filter((signal) => signal.names.length)
              .map(
                (signal) =>
                  `${signal.names.join('、')}（${signal.basis.field}「${signal.basis.match}」）`,
              )
              .join('；')}；不取舍`,
          }),
        );
      }
      const ambiguous = teacherSignals.filter((signal) => signal.ambiguous);
      if (ambiguous.length) {
        issueIds.push(
          addIssue({
            code: 'teacher-ambiguous',
            refs: [id],
            severity: 'review',
            next: 'review',
            message: `目录单元格「${ambiguous.map((signal) => signal.basis.match).join('；')}」不是可确认的教师姓名；待核`,
          }),
        );
      }
    }
    const classLabels = unique(teacherSignals.map((signal) => signal.class_label).filter(Boolean));
    const classLabel = fact.set.class_label ?? (classLabels.length === 1 ? classLabels[0] : null);

    let entryKind = fact.set.kind ?? null;
    if (entryKind) basis.kind = `review:${(factSources.get(id) ?? []).join(',')}`;
    else {
      const kinds = unique(legacyIds.map((legacyId) => signalsByLegacy.get(legacyId).kind));
      if (kinds.length === 1) {
        entryKind = kinds[0];
        basis.kind = 'script:title+locations';
      } else {
        entryKind = 'material';
        issueIds.push(
          addIssue({
            code: 'entry-kind-conflict',
            refs: [id],
            severity: 'review',
            next: 'review',
            message: `成员条目的类型判断不一致（${kinds.join(' / ')}），暂按 material 处理`,
          }),
        );
      }
    }

    if (coverage.review_url) {
      if (teacher.length && !fact.teacher) basis.teacher = 'review:' + coverage.review_url;
      if (coverageTerm && !fact.set.term) basis.term = 'review:' + coverage.review_url;
      if (coverage.answer_role) basis.answer_role = 'review:' + coverage.review_url;
    }
    coverage.teacher = teacher;
    coverage.term = term;
    coverage.class_label = classLabel;
    coverage.paper = fact.set.paper ?? null;
    coverage.basis = basis;
    if (fact.set.has_solutions !== undefined) coverage.has_solutions = fact.set.has_solutions;

    /* 入口与文件 */
    const entryIds = [];
    const versionIds = [];
    const versions = [];
    for (const { legacyId, index } of locations) {
      const location = asArray(legacyById.get(legacyId).locations)[index];
      const ref = refOf(legacyId, index);
      // 只有拆分后才按新条目 ID 取事实。合并成员的 #0 不能继承主条目的 #0。
      const factRef = part ? refOf(id, index) : ref;
      const locationFact = facts.get(factRef) ?? facts.get(ref) ?? emptyFact();
      const locationSources = unique([
        ...(factSources.get(ref) ?? []),
        ...(factSources.get(factRef) ?? []),
      ]);
      for (const source of locationSources) evidenceRefs.add(source);
      const entry = registerEntry(location, legacyId, index);
      if (!entry.resource_ids.includes(id)) entry.resource_ids.push(id);
      if (!entryIds.includes(entry.id)) entryIds.push(entry.id);

      const opens = locationFact.entry.opens ?? entry.opens;
      const attachments = asArray(location.attachment_snapshots).filter(isSnapshot);
      const hasFileFact = Object.keys(locationFact.file ?? {}).length > 0;
      const opensFile = opens === 'file' || opens === 'file_page';
      // 角色只看这份入口所属旧条目自己的记录：合并后主条目的「不含答案」不代表成员的文件也是题面。
      const fileRole = attachmentRole(
        locationFact,
        legacyById.get(legacyId) ?? primary,
        location,
        attachments,
      );
      // 目录、原帖与普通页面没有可直接打开的文件；只有登记了附件取样的原帖才建附件文件记录。
      const file =
        opensFile || attachments.length > 0 || hasFileFact
          ? registerFile({
              legacyId,
              index,
              location,
              entry,
              role: fileRole.role,
              roleSource: fileRole.source,
              roleBasis: fileRole.basis
                ? fileRole.basis
                : fileRole.source === 'review'
                  ? `review:${locationSources.join(',')}`
                  : null,
              fact: locationFact,
              name:
                locationFact.file?.name ??
                (opensFile ? basenameOf(location.download_url ?? location.page_url) : null),
            })
          : null;
      if (file) {
        if (part) fileByLegacyRef.set(factRef, file.id);
        if (!file.resource_ids.includes(id)) file.resource_ids.push(id);
        if (!entry.file_ids.includes(file.id)) entry.file_ids.push(file.id);
        if (!versionIds.includes(file.id)) {
          versionIds.push(file.id);
          versions.push(file);
        }
      }

      const projected = { ...location };
      projected.entry_id = entry.id;
      projected.file_id = file?.id ?? null;
      projected.opens = opens;
      if (
        file?.role === 'solution' &&
        file.role_source === 'review' &&
        location.access === 'public' &&
        (legacyIds.length > 1 || locations.length > 1)
      )
        projected.role = 'solution';
      resource.locations.push(projected);

      legacyLocationEvents.set(ref, {
        id: `led-loc:${ref}`,
        kind: 'location',
        stage: 'disposition',
        legacy_id: legacyId,
        index,
        url: locationUrl(location),
        course_codes: courseCodes,
        action: entry.legacy_refs.length > 1 ? 'deduped' : 'kept',
        target_id: id,
        entry_id: entry.id,
        file_id: file?.id ?? null,
        opens: projected.opens,
        access: entry.access,
        evidence_level: locationFact.entry.evidence_level ?? null,
        evidence_refs: [...locationSources],
        issue_ids: [],
        next: null,
        actor: ACTOR,
      });
    }

    /* 解答形态 */
    if (resource.type === 'exams' || resource.type === 'homework') {
      const roles = versions.map((file) => file.role);
      let solutions = fact.set.solutions ?? null;
      if (!solutions) {
        if (roles.includes('combined')) solutions = 'combined';
        else if (roles.includes('solution')) {
          // 只有答案入口（唯一入口就是已核实的独立答案）时是 answers_only；
          // 另有题面或未核读入口才算 separate。
          const isAnswerEntry = (location) =>
            location.role === 'solution' ||
            versions.find((file) => file.id === location.file_id)?.role === 'solution';
          solutions =
            roles.includes('paper') ||
            resource.locations.some((location) => !isAnswerEntry(location))
              ? 'separate'
              : 'answers_only';
        } else if (coverage.has_solutions === false) solutions = 'none';
        else solutions = 'unknown';
        basis.solutions = 'script:roles+has_solutions';
      } else basis.solutions = `review:${(factSources.get(id) ?? []).join(',')}`;
      if (
        versions.some(
          (f) => f.role_source === 'review' && ['solution', 'combined'].includes(f.role),
        )
      )
        coverage.has_solutions = true;
      coverage.solutions = solutions;
    } else coverage.solutions = null;

    /* 同一套内的题面与解答配对（由角色推出，不是正文结论） */
    const relations = [];
    const target =
      entryKind === 'set'
        ? pairingPaper(
            versions.filter((file) => file.role === 'paper'),
            entryById,
          )
        : null;
    for (const file of versions) {
      if (file.role !== 'solution' && file.role !== 'combined') continue;
      if (!target) continue;
      relations.push({
        type: file.role === 'solution' ? 'solution_for' : 'combined_for',
        from: { file_id: file.id },
        to: { file_id: target.id },
        locator: null,
        note: null,
        evidence: [],
        source: 'roles',
      });
    }

    resource.entry_kind = entryKind;
    resource.entry_ids = entryIds;
    resource.versions = versions.map((file) => ({
      id: file.id,
      role: file.role,
      role_source: file.role_source,
      name: file.name,
      format: file.format,
      sha256: file.sha256,
      bytes: file.bytes,
      checked_at: file.checked_at,
      solution_source: file.solution_source,
      completeness: file.completeness,
      entry_ids: [...file.entry_ids],
    }));
    resource.relations = relations;
    // data/evidence 的记录只照抄证据范围：目录教师、公开点评停在入口，卷内页码与原件取样才记正文。
    resource.evidence = legacyIds.flatMap((legacyId) =>
      asArray(legacyById.get(legacyId)?.evidence)
        .filter(
          (item) =>
            isObject(item) &&
            EVIDENCE_LEVELS.includes(item.level) &&
            typeof item.url === 'string' &&
            /^https?:\/\//.test(item.url) &&
            typeof item.observed === 'string' &&
            item.observed.trim(),
        )
        .map((item) => ({
          record_id: item.record_id ?? null,
          level: item.level,
          url: item.url,
          locator: item.locator ?? null,
          observed: item.observed,
        })),
    );
    resource.review = { state: 'script', issue_ids: issueIds, evidence_refs: [...evidenceRefs] };
    resources.push(resource);
    resourceById.set(id, resource);
    for (const legacyId of legacyIds) unitOfLegacy.set(legacyId, id);
    return resource;
  };

  for (const resource of legacy) {
    const legacyId = resource?.id;
    if (!legacyById.has(legacyId)) continue;
    const locations = asArray(resource.locations);
    const split = splitOf.get(legacyId);
    const group = groupOf.get(legacyId);

    if (split) {
      emittedSplits.add(split.id);
      const targetIds = [];
      for (const part of split.parts) {
        const built = buildResource({
          id: part.id,
          legacyIds: [legacyId],
          primary: resource,
          locations: part.locations.map((index) => ({ legacyId, index })),
          overrides: { title: part.title, notes: part.notes },
          part,
          reviewIds: [split.id],
        });
        if (part.authors) built.authors = [...part.authors];
        if (part.type) built.type = part.type;
        if (part.entry_kind) {
          built.entry_kind = part.entry_kind;
          built.coverage.basis.kind = `review:${split.id}`;
        }
        targetIds.push(part.id);
      }
      legacyResourceEvents.set(legacyId, {
        id: `led-res:${legacyId}`,
        kind: 'resource',
        stage: 'disposition',
        legacy_id: legacyId,
        course_codes: asArray(resource.course_codes),
        action: 'split',
        target_id: targetIds[0],
        target_ids: targetIds,
        evidence_level: null,
        evidence_refs: [split.id],
        issue_ids: [],
        next: null,
        actor: ACTOR,
      });
      continue;
    }

    if (group) {
      if (emittedGroups.has(group.id)) continue;
      emittedGroups.add(group.id);
      const legacyIds = unique([group.primary, ...group.members]);
      const primary = legacyById.get(group.primary);
      const allLocations = legacyIds.flatMap((legacyId) =>
        asArray(legacyById.get(legacyId).locations).map((_, index) => ({ legacyId, index })),
      );
      const built = buildResource({
        id: group.primary,
        legacyIds,
        primary,
        locations: allLocations,
        overrides: {},
        reviewIds: [group.id],
      });
      for (const legacyId of legacyIds) {
        legacyResourceEvents.set(legacyId, {
          id: `led-res:${legacyId}`,
          kind: 'resource',
          stage: 'disposition',
          legacy_id: legacyId,
          course_codes: asArray(legacyById.get(legacyId).course_codes),
          action: legacyId === group.primary ? 'kept' : 'merged',
          target_id: built.id,
          target_ids: [built.id],
          evidence_level: null,
          evidence_refs: [group.id],
          issue_ids: [],
          next: null,
          actor: ACTOR,
        });
      }
      continue;
    }

    buildResource({
      id: legacyId,
      legacyIds: [legacyId],
      primary: resource,
      locations: locations.map((_, index) => ({ legacyId, index })),
      overrides: {},
    });
    legacyResourceEvents.set(legacyId, {
      id: `led-res:${legacyId}`,
      kind: 'resource',
      stage: 'disposition',
      legacy_id: legacyId,
      course_codes: asArray(resource.course_codes),
      action: 'kept',
      target_id: legacyId,
      target_ids: [legacyId],
      evidence_level: null,
      evidence_refs: [],
      issue_ids: [],
      next: null,
      actor: ACTOR,
    });
  }

  /* 8. 手工关系与冲突 */
  const resolveRef = (ref) => {
    const parsed = parseRef(ref);
    if (!parsed) return null;
    const unit = unitOfLegacy.get(parsed.resource_id) ?? parsed.resource_id;
    const resource = resourceById.get(unit);
    if (!resource) return null;
    if (parsed.index === null) return { resource_id: unit };
    const fileId = fileByLegacyRef.get(refOf(parsed.resource_id, parsed.index));
    return fileId ? { resource_id: unit, file_id: fileId } : { resource_id: unit };
  };

  for (const record of review.filter((item) => item.kind === 'relation')) {
    const from = resolveRef(record.from);
    const to = resolveRef(record.to);
    if (!from || !to) continue;
    const relation = {
      type: record.type,
      from,
      to,
      locator: record.locator ?? null,
      note: record.note ?? null,
      evidence: [record.id],
      source: 'review',
    };
    const host = resourceById.get(from.resource_id);
    host?.relations.push(relation);
    if (to.resource_id !== from.resource_id)
      resourceById.get(to.resource_id)?.relations.push(relation);
  }

  for (const record of review.filter((item) => item.kind === 'conflict')) {
    const targets = unique(
      record.refs
        .map(resolveRef)
        .filter(Boolean)
        .map((target) => target.resource_id),
    );
    const resolved = resolvedConflicts.has(record.id);
    const decisions = resolvedConflicts.get(record.id) ?? [];
    const issueId = addIssue({
      code: 'conflict',
      refs: record.refs,
      severity: resolved ? 'note' : 'escalate',
      next: resolved ? null : 'second_review',
      message: `${record.topic}：${record.positions.map((position) => position.claim).join(' ｜ ')}`,
      evidence_refs: [record.id],
      record_id: record.id,
      resolved,
    });
    for (const target of targets) {
      const host = resourceById.get(target);
      if (!host) continue;
      if (!host.review.issue_ids.includes(issueId)) host.review.issue_ids.push(issueId);
      host.review.evidence_refs = unique([...host.review.evidence_refs, record.id, ...decisions]);
      if (!resolved) host.review.state = 'escalated';
    }
  }

  /* 9. 脚本发现：同一份字节被当作不同套；同一入口被不同条目共用；同课同年疑似同套 */
  for (const file of files) {
    if (!file.sha256 || file.resource_ids.length < 2) continue;
    const issueId = addIssue({
      code: 'same-bytes-different-set',
      refs: file.resource_ids,
      severity: 'escalate',
      next: 'second_review',
      message: `同一字节（sha256 ${file.sha256.slice(0, 12)}…，${file.bytes} 字节）被登记在多个条目：${file.resource_ids.join('、')}；不自动合并`,
    });
    for (const id of file.resource_ids) {
      const host = resourceById.get(id);
      if (!host.review.issue_ids.includes(issueId)) host.review.issue_ids.push(issueId);
      if (host.review.state === 'script') host.review.state = 'escalated';
    }
  }

  const candidateBuckets = new Map();
  for (const resource of resources) {
    if (resource.type !== 'exams' || resource.entry_kind !== 'set') continue;
    const years = resource.coverage.years;
    const kind = resource.coverage.exam_kind;
    if (years.length !== 1 || !['midterm', 'final'].includes(kind)) continue;
    // 已核实含题面的卷套仍可接收其他版本，但不是另一场的独立答案。
    const hasPaper = ['combined', 'separate'].includes(resource.coverage.solutions);
    const solutionText = !hasPaper && SOLUTION_PATTERN.test(text(resource.title));
    for (const code of resource.course_codes) {
      const key = `${code}|${years[0]}|${kind}`;
      const bucket = candidateBuckets.get(key) ?? [];
      bucket.push({ resource, solutionText });
      candidateBuckets.set(key, bucket);
    }
  }
  for (const [key, bucket] of candidateBuckets) {
    if (bucket.length < 2) continue;
    const papers = bucket.filter((item) => !item.solutionText);
    const solutions = bucket.filter((item) => item.solutionText);
    if (!papers.length || !solutions.length) continue;
    for (const solution of solutions) {
      const candidates = papers.filter(
        ({ resource }) =>
          !solution.resource.relations.some(
            (r) =>
              r.type === 'different_set' &&
              (r.from.resource_id === resource.id || r.to.resource_id === resource.id),
          ),
      );
      if (!candidates.length) continue;
      const issueId = addIssue({
        code: 'candidate-set',
        refs: [solution.resource.id, ...candidates.map((item) => item.resource.id)],
        severity: 'review',
        next: 'review',
        message: `疑似同套（${key.replaceAll('|', ' / ')}）：「${solution.resource.title}」可能是「${candidates
          .map((item) => item.resource.title)
          .join('」「')}」的解答；需正文证据才合并`,
      });
      for (const item of [solution, ...candidates]) {
        const host = item.resource;
        if (!host.review.issue_ids.includes(issueId)) host.review.issue_ids.push(issueId);
      }
    }
  }

  /* 10. 证据与复核状态回填 */
  for (const resource of resources) {
    const seen = new Set(
      resource.evidence.map(
        (item) => `${item.record_id}|${item.url}|${item.locator ?? ''}|${item.observed}`,
      ),
    );
    for (const recordId of resource.review.evidence_refs) {
      const record = reviewById.get(recordId);
      if (!record) continue;
      for (const item of record.evidence) {
        const key = `${record.id}|${item.url}|${item.locator ?? ''}|${item.observed}`;
        if (seen.has(key)) continue;
        seen.add(key);
        resource.evidence.push({
          record_id: record.id,
          level: item.level,
          url: item.url,
          locator: item.locator ?? null,
          observed: item.observed,
        });
      }
    }
    const levels = resource.evidence.map((item) => item.level);
    if (resource.review.state !== 'escalated') {
      resource.review.state = levels.includes('body')
        ? 'body-reviewed'
        : levels.length
          ? 'entry-reviewed'
          : 'script';
    }
    const event = legacyResourceEvents.get(resource.id);
    if (event) {
      event.evidence_level = levels.includes('body') ? 'body' : levels.length ? 'entry' : 'none';
    }
  }
  for (const [legacyId, event] of legacyResourceEvents) {
    const unit = unitOfLegacy.get(legacyId);
    const host = resourceById.get(unit);
    if (host) {
      event.issue_ids = [...host.review.issue_ids];
      event.next = host.review.state === 'escalated' ? 'second_review' : null;
      for (const issueId of host.review.issue_ids) {
        const issue = issues.find((item) => item.id === issueId);
        if (issue?.severity === 'escalate' && issue.next === 'second_review')
          event.next = 'second_review';
        else if (issue?.severity === 'review' && !event.next) event.next = 'review';
      }
    }
    ledger.push(event);
  }
  for (const event of legacyLocationEvents.values()) ledger.push(event);

  /* 11. 输出 */
  const orderedIssues = issues
    .filter((issue, index, list) => list.findIndex((item) => item.id === issue.id) === index)
    .sort((a, b) => a.id.localeCompare(b.id));

  return {
    resources,
    ledger,
    files: [...files].sort((a, b) => a.id.localeCompare(b.id)),
    entries: [...entries].sort((a, b) => a.id.localeCompare(b.id)),
    issues: orderedIssues,
  };
}

/* ------------------------------------------------------------------ */
/* 案底汇总：去重、冲突、重开                                           */
/* ------------------------------------------------------------------ */

function canonicalEvent(event) {
  const { id, ...rest } = event;
  return JSON.stringify(rest);
}

/**
 * 合并多批事件为一份案底。
 * - 相同事件 ID、内容相同：只算一次；
 * - 相同事件 ID、内容不同：报告冲突，保留先到的一条，不静默覆盖；
 * - 已有定案后又出现针对同一对象的新定案：追加「重开」与新结论，旧记录保留。
 */
export function consolidateEvents(batches) {
  const seen = new Map();
  const events = [];
  const conflicts = [];
  const reopened = [];
  const finalBySubject = new Map();

  const push = (event, origin) => {
    if (!isObject(event) || typeof event.id !== 'string' || !event.id) {
      conflicts.push({ kind: 'invalid-event', id: null, origin, message: '事件缺少字符串 id' });
      return;
    }
    const previous = seen.get(event.id);
    if (previous) {
      if (canonicalEvent(previous.event) === canonicalEvent(event)) return;
      conflicts.push({
        kind: 'id-conflict',
        id: event.id,
        origin,
        previous_origin: previous.origin,
        message: `事件 ID「${event.id}」在不同批次中内容不同；保留 ${previous.origin} 的记录`,
      });
      return;
    }
    seen.set(event.id, { event, origin });
    events.push(event);
    if (event.stage === 'disposition' && event.subject) {
      const key = JSON.stringify(event.subject);
      const existing = finalBySubject.get(key);
      if (
        existing &&
        canonicalEvent({ id: '', ...existing.event, at: null }) !==
          canonicalEvent({ id: '', ...event, at: null })
      ) {
        const reopen = {
          id: `reopen:${event.id}`,
          stage: 'reopen',
          at: event.at ?? null,
          actor: event.actor ?? null,
          subject: event.subject,
          result: 'reopened',
          evidence_refs: [existing.event.id, event.id],
          next: event.next ?? 'review',
        };
        events.push(reopen);
        reopened.push({ subject: event.subject, previous: existing.event.id, current: event.id });
      }
      finalBySubject.set(key, { event, origin });
    }
  };

  for (const batch of asArray(batches)) {
    for (const event of asArray(batch?.events)) push(event, batch?.origin ?? 'unknown');
  }
  return { events, conflicts, reopened };
}

/**
 * 全量对账：旧清单里的每个条目、每个入口都必须恰有一条处置事件；
 * 投影后的入口不得丢失或重复。
 */
export function reconcileLedger(legacyResources, migration) {
  const problems = [];
  const expectedResources = new Set();
  const expectedLocations = new Set();
  for (const resource of asArray(legacyResources)) {
    if (!isObject(resource) || typeof resource.id !== 'string') continue;
    expectedResources.add(resource.id);
    asArray(resource.locations).forEach((_, index) =>
      expectedLocations.add(refOf(resource.id, index)),
    );
  }
  const resourceEvents = new Map();
  const locationEvents = new Map();
  for (const event of asArray(migration?.ledger)) {
    const map =
      event.kind === 'resource'
        ? resourceEvents
        : event.kind === 'location'
          ? locationEvents
          : null;
    if (!map) continue;
    const key = event.kind === 'resource' ? event.legacy_id : refOf(event.legacy_id, event.index);
    if (map.has(key))
      problems.push({
        code: 'duplicate-disposition',
        ref: key,
        message: '同一对象出现多条处置事件',
      });
    map.set(key, event);
  }
  for (const id of expectedResources) {
    if (!resourceEvents.has(id))
      problems.push({ code: 'missing-resource-disposition', ref: id, message: '旧条目没有处置' });
  }
  for (const ref of expectedLocations) {
    if (!locationEvents.has(ref))
      problems.push({ code: 'missing-location-disposition', ref, message: '旧入口没有处置' });
  }
  for (const key of resourceEvents.keys()) {
    if (!expectedResources.has(key))
      problems.push({
        code: 'unknown-resource-disposition',
        ref: key,
        message: '处置事件指向未知旧条目',
      });
  }
  for (const key of locationEvents.keys()) {
    if (!expectedLocations.has(key))
      problems.push({
        code: 'unknown-location-disposition',
        ref: key,
        message: '处置事件指向未知旧入口',
      });
  }
  const projected = new Map();
  for (const resource of asArray(migration?.resources)) {
    for (const location of asArray(resource.locations)) {
      const key = locationKey(location);
      projected.set(key, (projected.get(key) ?? 0) + 1);
    }
  }
  const projectedTotal = [...projected.values()].reduce((sum, count) => sum + count, 0);
  if (projectedTotal !== expectedLocations.size) {
    problems.push({
      code: 'location-count-mismatch',
      ref: null,
      message: `投影后入口共 ${projectedTotal} 个，旧清单入口 ${expectedLocations.size} 个`,
    });
  }
  const entryIds = new Set(asArray(migration?.entries).map((entry) => entry.id));
  const fileIds = new Set(asArray(migration?.files).map((file) => file.id));
  for (const resource of asArray(migration?.resources)) {
    for (const location of asArray(resource.locations)) {
      if (!entryIds.has(location.entry_id)) {
        problems.push({
          code: 'missing-entry',
          ref: resource.id,
          message: `入口记录缺失：${location.entry_id}`,
        });
      }
      if (location.file_id && !fileIds.has(location.file_id)) {
        problems.push({
          code: 'missing-file',
          ref: resource.id,
          message: `文件记录缺失：${location.file_id}`,
        });
      }
    }
  }
  return {
    ok: problems.length === 0,
    problems,
    counts: {
      legacy_resources: expectedResources.size,
      legacy_locations: expectedLocations.size,
      resources: asArray(migration?.resources).length,
      entries: entryIds.size,
      files: fileIds.size,
      ledger_events: asArray(migration?.ledger).length,
      issues: asArray(migration?.issues).length,
      escalations: asArray(migration?.issues).filter((issue) => issue.severity === 'escalate')
        .length,
    },
  };
}

/* ------------------------------------------------------------------ */
/* 读取 data/review（供构建与对账脚本调用；migrate 本身不读文件）        */
/* ------------------------------------------------------------------ */

function readJsonl(filePath) {
  return readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

export function loadReview(root) {
  const reviewDir = path.join(createPaths(root).dataDir, 'review');
  let relations = { schema_version: REVIEW_SCHEMA_VERSION, records: [] };
  try {
    relations = JSON.parse(readFileSync(path.join(reviewDir, 'relations.json'), 'utf8'));
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const batches = [];
  const batchDir = path.join(reviewDir, 'batches');
  let names = [];
  try {
    names = readdirSync(batchDir)
      .filter((name) => name.endsWith('.jsonl'))
      .sort();
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  for (const name of names) {
    batches.push({
      origin: `data/review/batches/${name}`,
      events: readJsonl(path.join(batchDir, name)),
    });
  }
  return { schema_version: REVIEW_SCHEMA_VERSION, records: asArray(relations.records), batches };
}

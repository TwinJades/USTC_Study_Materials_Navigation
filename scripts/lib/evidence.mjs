import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

// The raw catalog is never overwritten by a review. A decision stays bound to its source URL.
export async function readEvidence(root) {
  const dir = path.join(root, 'data/evidence');
  const input = [];
  for (const file of (await readdir(dir)).filter((f) => f.endsWith('.json')).sort()) {
    const rows = JSON.parse(await readFile(path.join(dir, file), 'utf8'));
    if (!Array.isArray(rows)) throw Error('核验文件须为数组：' + file);
    input.push(...rows);
  }
  return input;
}
// 学期在证据里写成春/秋/夏，旧记录可能已经是 fall/spring/summer；比较前先归一。
const SEASON_TERM = Object.freeze({ 春: 'spring', 秋: 'fall', 夏: 'summer' });
const asList = (value) => (Array.isArray(value) ? value : [value]);
const normalize = (key, value) =>
  asList(value).map((item) => (key === 'term' ? (SEASON_TERM[item] ?? item) : item));
const sameValue = (key, left, right) =>
  JSON.stringify(normalize(key, left)) === JSON.stringify(normalize(key, right));

/**
 * 一条证据实际看到了什么，决定它能记到哪一级：
 * - 卷内页码（toc）或带原件取样（sample）才读过正文，记为 body；
 * - 目录教师、公开点评、入口比对只到入口为止，记为 entry。
 */
function evidenceScope(row) {
  if (row.toc) return { level: 'body', locator: '卷内页码' };
  if (row.sample) return { level: 'body', locator: '原件取样' };
  return { level: 'entry', locator: null };
}

export function withEvidence(resources, records) {
  const byId = new Map(resources.map((r) => [r.id, r]));
  const seen = new Set();
  for (const row of records) {
    const r = byId.get(row.id);
    if (
      !r ||
      !row.basis?.trim() ||
      !row.url ||
      (!r.locations.some((l) => [l.page_url, l.download_url, l.download_page].includes(row.url)) &&
        row.url !== r.coverage.evidence_url)
    )
      throw Error('核验证据缺少条目、依据或匹配的原站入口：' + row.id);
    if (seen.has(row.id)) throw Error('重复核验结论：' + row.id);
    seen.add(row.id);
    const coverage = { ...r.coverage };
    for (const key of ['term', 'teacher', 'exam_kind'])
      if (row[key]) {
        // teacher 可能是字符串也可能是数组，逐项比较，避免把同一结论当成冲突。
        if (
          coverage[key] &&
          coverage[key] !== 'unknown' &&
          !sameValue(key, coverage[key], row[key])
        )
          throw Error('核验冲突：' + row.id + ' ' + key);
        coverage[key] = row[key];
      }
    if (row.has_answers === true) {
      if (coverage.has_solutions === false) throw Error('解答证据冲突：' + r.id);
      coverage.has_solutions = true;
    }
    if (row.sample) {
      if (
        !/^[a-f0-9]{64}$/.test(row.sample.sha256) ||
        !Number.isSafeInteger(row.sample.bytes) ||
        row.sample.bytes <= 0
      )
        throw Error('无效取样：' + row.id);
      coverage.sample = row.sample;
    }
    if (row.role) {
      if (!['combined', 'solution', 'paper'].includes(row.role))
        throw Error('未知文件用途：' + row.id);
      const hasAnswers = row.role !== 'paper';
      if (coverage.has_solutions != null && coverage.has_solutions !== hasAnswers)
        throw Error('解答核验冲突：' + row.id);
      coverage.has_solutions = hasAnswers;
      coverage.answer_role = row.role;
    }
    if (row.related_id) {
      const related = byId.get(row.related_id);
      if (
        !related ||
        related === r ||
        !related.course_codes.some((c) => r.course_codes.includes(c))
      )
        throw Error('无适用课号的配套条目：' + row.id);
      coverage.related_id = row.related_id;
    }
    coverage.note = [coverage.note, row.basis].filter(Boolean).join('；');
    coverage.evidence_url ??= row.url;
    coverage.review_url = row.url;
    if (row.pages) coverage.pages = row.pages;
    if (row.toc) {
      if (
        !r.locations.some(
          (l) =>
            l.access === 'public' &&
            l.download_url === row.url &&
            l.file_snapshot?.sha256 === row.sha256,
        ) ||
        !row.toc.every(
          ({ page, title }, i) =>
            Number.isSafeInteger(page) && page > (row.toc[i - 1]?.page ?? 0) && title.trim(),
        )
      )
        throw Error('汇编页码或原件摘要已失效：' + row.id);
      coverage.contents = row.toc;
    }
    if (row.source_kind) coverage.source_kind = row.source_kind;
    const locations = r.locations.map((l) =>
      row.answer_url && [l.page_url, l.download_url].includes(row.answer_url)
        ? { ...l, role: 'solution' }
        : l,
    );
    if (row.answer_url && !locations.some((l) => l.role === 'solution'))
      throw Error('缺少已核实的答案入口：' + row.id);
    const scope = evidenceScope(row);
    const evidence = [
      ...(r.evidence ?? []),
      {
        record_id: row.id,
        level: scope.level,
        url: row.url,
        locator: scope.locator,
        observed: row.basis.trim(),
      },
    ];
    byId.set(r.id, { ...r, coverage, locations, evidence });
  }
  return [...byId.values()];
}

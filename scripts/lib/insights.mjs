import { classifyHealth } from '../../site/assets/health-evidence.mjs';
import {
  COURSE_FIELDS,
  RESOURCE_FIELDS,
  SOURCE_FIELDS,
  URL_FIELDS,
  FLAGS,
  encodeRow,
  INSIGHTS_SCHEMA_VERSION,
} from '../../site/assets/insights-model.mjs';
export function insightsFiles(catalog, report) {
  const { sources, resources } = report.dataset;
  const courses = catalog.courses;
  const courseIndex = new Map(courses.map((c, i) => [c.code, i]));
  const research = new Map(report.courseLogs.map((group) => [group.code, group.entries]));
  const sourceIndex = new Map(sources.map((s, i) => [s.id, i]));
  const urls = new Map();
  const warnings = [];
  function identify(url) {
    if (!url) return -1;
    if (urls.has(url)) return urls.get(url);
    const id = urls.size;
    urls.set(url, id);
    const record = catalog.links[url] ?? {};
    const evidence = classifyHealth(record);
    if (record.status !== 'reachable')
      warnings.push(
        encodeRow(URL_FIELDS, {
          id,
          url,
          evidence,
          http_status: record.http_status,
          reason: record.reason,
          checked_at: record.checked_at,
        }),
      );
    return id;
  }
  const dates = [...new Set(resources.map((r) => r.verified_at))].sort().reverse();
  const rows = resources.map((r) => {
    const exam = r.type === 'exams';
    const c = r.coverage;
    const flags =
      (c.has_solutions === true
        ? FLAGS.SOLUTION_YES
        : c.has_solutions === false
          ? FLAGS.SOLUTION_NO
          : 0) |
      (exam && c.exam_kind === 'unknown' ? FLAGS.EXAM_KIND_UNKNOWN : 0) |
      (exam && c.exam_form === 'unknown' ? FLAGS.EXAM_FORM_UNKNOWN : 0) |
      (exam && !c.years.length && !c.academic_years?.length ? FLAGS.UNDATED : 0) |
      (r.locations.some((l) => l.download_url) ? FLAGS.DIRECT_FILE : 0) |
      (r.coverage.sample || r.locations.some((l) => l.file_snapshot || l.attachment_snapshots)
        ? FLAGS.FINGERPRINT
        : 0) |
      (r.course_codes.length > 1 ? FLAGS.SHARED : 0);
    return encodeRow(RESOURCE_FIELDS, {
      id: r.id,
      title: r.title,
      type: r.type,
      date: dates.indexOf(r.verified_at),
      codes: r.course_codes.map((code) => courseIndex.get(code)),
      sources: [...new Set(r.locations.map((l) => sourceIndex.get(l.source_id)))],
      urls: [
        ...new Set(
          r.locations
            .flatMap((l) => [l.page_url, l.download_page, l.download_url])
            .filter(Boolean)
            .map(identify),
        ),
      ],
      flags,
      access: [...new Set(r.locations.map((l) => l.access))],
      years: c.years,
    });
  });
  const data = {
    schema_version: INSIGHTS_SCHEMA_VERSION,
    checked_at: report.checkedAt,
    dates,
    tags: catalog.tags,
    kinds: catalog.kinds,
    resources: rows,
    courses: courses.map((c) => {
      const logs = research.get(c.code) ?? [];
      return encodeRow(COURSE_FIELDS, {
        ...c,
        research: [
          'reviewed',
          'candidate',
          'blocked',
          'no_relevant_result',
          'duplicate',
          'github',
          'icourse',
          'web',
        ].map((k) => logs.filter((e) => e.outcome === k || e.channel === k).length),
      });
    }),
    sources: sources.map((s) =>
      encodeRow(SOURCE_FIELDS, { ...s, url: identify(s.url), host: URL.parse(s.url)?.host }),
    ),
    warnings,
    totalUrls: urls.size,
  };
  return new Map([['dist/data/site/insights.json', JSON.stringify(data)]]);
}

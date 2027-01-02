import {
  allExamYears,
  courseDataPath,
  courseInventory,
  normalizeResourceType,
  resourceYears,
} from '../../site/assets/search.mjs';
import { normalizedHttpUrl } from './link-coverage.mjs';

export function buildPageData(catalog) {
  const { schema_version, counts, stats, kinds, resource_types, tags } = catalog;
  const courseFiles = new Map();
  const courses = catalog.courses.map((course) => {
    const file = courseDataPath(course.code);
    if (courseFiles.has(file)) {
      throw new Error(`课程 ${courseFiles.get(file).code} 与 ${course.code} 对应同一个详情文件`);
    }
    courseFiles.set(file, course);
    const { code, name, kind, tags, has_resources } = course;
    const item = { code, name, kind, tags, has_resources };
    if (has_resources) item.inventory = courseInventory(course);
    return item;
  });
  const index = {
    schema_version,
    counts,
    stats,
    kinds,
    resource_types,
    tags,
    courses,
    exam_years: allExamYears(courses),
  };
  const resourceIndex = buildResourceIndex(catalog);
  const tagLabels = new Map(tags.map((tag) => [tag.id, tag]));
  const sourceNames = new Map(catalog.sources.map(({ id, name }) => [id, name]));

  function courseData(course) {
    const sources = Object.create(null);
    const links = {};
    for (const resource of course.resources) {
      for (const { source_id, page_url, download_page, download_url } of resource.locations) {
        if (sourceNames.has(source_id)) sources[source_id] = sourceNames.get(source_id);
        for (const url of [page_url, download_page, download_url]) {
          if (!url) continue;
          if (catalog.links[url]) links[url] = catalog.links[url];
          const normalized = normalizedHttpUrl(url);
          if (normalized && normalized !== url && catalog.links[normalized]) {
            links[normalized] = catalog.links[normalized];
          }
        }
      }
    }
    return {
      schema_version,
      stats,
      course,
      kinds,
      tags: course.tags.map((id) => tagLabels.get(id)),
      resource_types,
      exam_kinds: catalog.exam_kinds,
      exam_forms: catalog.exam_forms,
      access: catalog.access,
      sources,
      links,
    };
  }
  return { index, courseFiles, courseData, resourceIndex };
}

/**
 * 供首页「搜资料」按需加载的紧凑资料投影：只保留匹配与定位所需字段，不带入口列表与长说明。
 * 同一资料跨多课时按 id 合并并记录全部归属课号，排序稳定保证构建字节一致。
 */
function buildResourceIndex(catalog) {
  const byId = new Map();
  for (const course of catalog.courses) {
    for (const resource of course.resources ?? []) {
      let item = byId.get(resource.id);
      if (!item) {
        item = {
          id: resource.id,
          codes: [],
          type: normalizeResourceType(resource.type),
          title: resource.title,
        };
        const years = resourceYears(resource);
        if (years.length) item.years = years;
        const examKind = resource.coverage?.exam_kind;
        if (examKind && examKind !== 'unknown') item.ek = examKind;
        if (
          resource.coverage?.has_solutions === true ||
          (resource.locations ?? []).some((location) => location.role === 'solution')
        ) {
          item.sol = true;
        }
        if (Array.isArray(resource.authors) && resource.authors.length) {
          item.by = resource.authors.join(' ');
        }
        byId.set(resource.id, item);
      }
      if (!item.codes.includes(course.code)) item.codes.push(course.code);
    }
  }
  const resources = [...byId.values()]
    .map((item) => ({ ...item, codes: [...item.codes].sort() }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { schema_version: catalog.schema_version, resources };
}

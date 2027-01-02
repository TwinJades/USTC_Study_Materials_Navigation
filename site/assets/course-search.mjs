/**
 * 增强检索纯函数：课程拼音/首字母匹配、错字建议与资料级检索。
 *
 * 基础课程匹配与筛选仍由 search.mjs 的 matchQuery / filterCourses 提供，简称表只使用 course-aliases.mjs；
 * 本模块只做查询扩展与资料级匹配，浏览器与 Node 单测共用，无 DOM 与网络依赖。
 */

import {
  compareCourseCodes,
  filterCourses,
  matchQuery,
  normalizeName,
  normalizeResourceType,
} from './search.mjs';
import { COURSE_ALIASES, matchCourseAlias, normalizeLooseText } from './course-aliases.mjs';
import { PINYIN_TABLE } from './pinyin-table.mjs';

export const SEARCH_SCOPE_IDS = Object.freeze(['courses', 'resources']);

export function normalizeSearchScope(value) {
  return value === 'resources' ? 'resources' : 'courses';
}

/** 稳定的中文无关短锚点：与 course.html 上资料 <li id> 共用同一函数，避免百分号编码差异。 */
export function resourceAnchorId(resourceOrId) {
  const raw = typeof resourceOrId === 'string' ? resourceOrId : String(resourceOrId?.id ?? '');
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `res-${hash.toString(16).padStart(8, '0')}`;
}

/* ------------------------------ 课程拼音匹配 ------------------------------ */

const PINYIN_QUERY = /^[a-z0-9+]+$/u;
const unitCache = new Map();

function normalizeReading(reading) {
  // 拼音输入习惯用 v 代替 ü（如 lv 对应 lü），查询端与读音表统一成 v 比较。
  return reading.replace(/ü/gu, 'v');
}

/** 把宽松课程名拆成读音单元：汉字给出全部读音（ü 归一为 v），连续拉丁/数字段按原样保留。 */
function pinyinUnits(looseName) {
  const cached = unitCache.get(looseName);
  if (cached) return cached;
  const units = [];
  let run = '';
  const flush = () => {
    if (run) units.push([run]);
    run = '';
  };
  for (const char of looseName) {
    const readings = PINYIN_TABLE[char];
    if (readings) {
      flush();
      units.push(readings.split(' ').map(normalizeReading));
    } else if (/[a-z0-9]/u.test(char)) {
      run += char;
    } else {
      flush();
      units.push([char]);
    }
  }
  flush();
  if (unitCache.size >= 4096) unitCache.clear();
  unitCache.set(looseName, units);
  return units;
}

/** 查询串是否匹配读音单元序列的全拼、首字母或混拼前缀（允许连续片段起始与末尾音节未打完）。 */
function pinyinMatches(units, query) {
  const failed = new Set();
  const walk = (index, offset) => {
    if (offset === query.length) return true;
    if (index === units.length) return false;
    const state = index * (query.length + 1) + offset;
    if (failed.has(state)) return false;
    const rest = query.slice(offset);
    for (const reading of units[index]) {
      if (rest.startsWith(reading)) {
        if (walk(index + 1, offset + reading.length)) return true;
      } else if (reading.startsWith(rest)) {
        return true;
      }
    }
    if (units[index].some((reading) => reading[0] === rest[0]) && walk(index + 1, offset + 1)) {
      return true;
    }
    failed.add(state);
    return false;
  };
  for (let start = 0; start < units.length; start += 1) {
    if (walk(start, 0)) return true;
  }
  return false;
}

/**
 * 课程匹配等级：先走基础 matchQuery（1 课号精确、2 课名精确、3 前缀、4 包含、5 简称）；
 * 未命中时拉丁输入再按课程名的拼音全拼/首字母匹配，命中归等级 5。空查询返回 0。
 */
export function courseRank(course, query) {
  const base = matchQuery(course, query);
  if (base !== null) return base;
  const loose = normalizeLooseText(query).replace(/ü/gu, 'v');
  if (loose.length < 2 || !PINYIN_QUERY.test(loose)) return null;
  if (Object.hasOwn(COURSE_ALIASES, loose)) return null;
  const nameLoose = normalizeLooseText(course?.name);
  if (!nameLoose) return null;
  return pinyinMatches(pinyinUnits(nameLoose), loose) ? 5 : null;
}

function compareText(left, right) {
  const a = String(left ?? '');
  const b = String(right ?? '');
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function compareRankedCourses(a, b) {
  return (
    a.rank - b.rank ||
    compareCourseCodes(a.course, b.course) ||
    String(a.course.name ?? '').localeCompare(String(b.course.name ?? ''), 'zh-CN')
  );
}

/**
 * 增强课程搜索：非查询条件完全复用 filterCourses（含类型与年份须落在同一条资料上），
 * 无拼音需求时结果与 filterCourses 逐项一致；有查询词时按匹配等级、课号与课名排序。
 */
export function searchCourses(courses, filters = {}) {
  const state = filters && typeof filters === 'object' ? filters : {};
  const query = normalizeName(state.q ?? '');
  const base = filterCourses(courses, { ...state, q: '' });
  if (!query) return base;
  const ranked = [];
  for (const course of base) {
    const rank = courseRank(course, query);
    if (rank !== null) ranked.push({ course, rank });
  }
  ranked.sort(compareRankedCourses);
  return ranked.map((entry) => entry.course);
}

/* ------------------------------ 错字建议 ------------------------------ */

function editDistance(left, right, limit) {
  const a = Array.from(left);
  const b = Array.from(right);
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const row = new Array(b.length + 1);
    row[0] = i;
    let best = row[0];
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(
        previous[j] + 1,
        row[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      if (row[j] < best) best = row[j];
    }
    if (best > limit) return null;
    previous = row;
  }
  return previous[b.length] > limit ? null : previous[b.length];
}

function similarity(left, right) {
  if (!left || !right) return 0;
  if (left === right) return 1;
  const longer = Math.max(left.length, right.length);
  const shorter = Math.min(left.length, right.length);
  const limit = Math.ceil(longer / 2);
  if (longer - shorter > limit) return 0;
  const distance = editDistance(left, right, limit);
  let score = distance === null ? 0 : 1 - distance / longer;
  if (left.includes(right) || right.includes(left)) {
    score = Math.max(score, 0.6 + 0.4 * (shorter / longer));
  }
  return score;
}

function pinyinize(value) {
  let out = '';
  for (const char of value) {
    const readings = PINYIN_TABLE[char];
    out += readings ? readings.split(' ')[0] : char;
  }
  return normalizeLooseText(out).replace(/ü/gu, 'v');
}

const candidateCache = new Map();

function suggestionCandidates(course) {
  const code = normalizeLooseText(course?.code);
  const name = normalizeLooseText(course?.name);
  const key = `${code}\n${name}`;
  const cached = candidateCache.get(key);
  if (cached) return cached;
  const candidates = new Set();
  if (code) candidates.add(code);
  if (name) {
    candidates.add(name);
    const units = pinyinUnits(name);
    candidates.add(units.map((unit) => unit[0]).join(''));
    candidates.add(units.map((unit) => unit[0][0]).join(''));
    for (const aliasKey of Object.keys(COURSE_ALIASES)) {
      if (matchCourseAlias(name, aliasKey)) candidates.add(aliasKey);
    }
  }
  const list = [...candidates].filter(Boolean);
  if (candidateCache.size >= 4096) candidateCache.clear();
  candidateCache.set(key, list);
  return list;
}

/**
 * 无结果纠错建议：比较课号、课名、全拼、首字母与命中本课的简称（含拼音），按相似度从高到低返回课程。
 * 单字或空查询不建议，避免给出牵强的候选。
 */
export function suggestCourses(courses, query, limit = 4) {
  const key = normalizeLooseText(query).replace(/ü/gu, 'v');
  if (key.length < 2) return [];
  const pinyin = pinyinize(query);
  const variants = [...new Set([key, pinyin].filter(Boolean))];
  const threshold = key.length === 2 ? 0.5 : key.length === 3 ? 0.6 : 0.5;
  const scored = [];
  for (const course of Array.isArray(courses) ? courses : []) {
    if (!course || typeof course.code !== 'string') continue;
    let best = 0;
    for (const candidate of suggestionCandidates(course)) {
      for (const variant of variants) {
        const score = similarity(variant, candidate);
        if (score > best) best = score;
      }
    }
    if (best >= threshold) scored.push({ course, score: best });
  }
  scored.sort((a, b) => b.score - a.score || compareText(a.course.code, b.course.code));
  return scored.slice(0, Math.max(0, limit)).map((entry) => entry.course);
}

/* ------------------------------ 资料级检索 ------------------------------ */

const SOLUTION_TERMS = new Set(['解答', '答案', '含解答']);
const EXAM_KIND_TEXT = Object.freeze({
  midterm: '期中',
  final: '期末',
  quiz: '小测',
  mixed: '期中期末混合',
});
const resourceTextCache = new WeakMap();

function resourceSearchText(item) {
  const cached = resourceTextCache.get(item);
  if (cached !== undefined) return cached;
  const text = normalizeLooseText(
    [item?.title, EXAM_KIND_TEXT[item?.ek] ?? '', item?.by ?? ''].join(' '),
  );
  if (item && typeof item === 'object') resourceTextCache.set(item, text);
  return text;
}

function isYearToken(loose) {
  return /^(?:19|20)\d{2}$/u.test(loose);
}

function isAliasToken(loose) {
  const level = loose.match(/^([\u4e00-\u9fff]+)([abh]\d?\+?|i{1,3})$/u);
  const key = level ? level[1] : loose;
  return Object.hasOwn(COURSE_ALIASES, key);
}

/**
 * 解析资料模式查询，规则明确可预期：
 * - 精确课号（如 MATH1001）与 course-aliases 中的简称（如 线代、数分B1）限定课程范围（多个课程条件取并集）；
 * - 4 位公历年份（如 2020）匹配已确认公历年（多个年份词取或）；「解答 / 答案 / 含解答」只保留含解答资料；
 * - 其余每一个词都作为资料文本关键词保留（多词取交集），匹配标题、卷别标签与署名。
 * 因此「MATH1001 光学」一定把「光学」作为关键词过滤，不会退化成整课全部资料。
 */
export function parseResourceQuery(rawQuery, courses = []) {
  const text = typeof rawQuery === 'string' ? rawQuery.normalize('NFKC') : '';
  const codeMap = new Map();
  for (const course of Array.isArray(courses) ? courses : []) {
    const key = normalizeLooseText(course?.code);
    if (key && !codeMap.has(key)) codeMap.set(key, course.code);
  }

  const codes = new Set();
  const aliases = new Set();
  const years = new Set();
  const terms = [];
  const seenTerms = new Set();
  let solution = false;

  for (const token of text.split(/[\s,，、;；]+/u)) {
    const loose = normalizeLooseText(token);
    if (!loose) continue;
    if (codeMap.has(loose)) {
      codes.add(codeMap.get(loose));
    } else if (isYearToken(loose)) {
      years.add(Number(loose));
    } else if (SOLUTION_TERMS.has(loose)) {
      solution = true;
    } else if (isAliasToken(loose)) {
      aliases.add(loose);
    } else if (!seenTerms.has(loose)) {
      seenTerms.add(loose);
      terms.push(loose);
    }
  }

  return {
    codes: [...codes],
    aliases: [...aliases],
    years: [...years].sort((a, b) => b - a),
    solution,
    terms,
  };
}

function includesYear(years, wanted) {
  return Array.isArray(years) && years.includes(wanted);
}

function matchesAnyYear(years, wantedList) {
  if (!Array.isArray(years)) return false;
  for (const year of wantedList) if (years.includes(year)) return true;
  return false;
}

/**
 * 在同一条资料上筛选资料模式结果：课程范围（status/kind/tag 与资料查询里的课号/简称）、资料类型、
 * 页面年份下拉框（仅 type=exams 时生效，沿用主线契约）、查询年份词与解答条件取交集；年份只认已确认公历年。
 * status=without（只看暂未收录课程）或 status=none 时没有资料可显示，返回空数组。
 */
export function filterResources(resourceItems, courses, filters = {}, parsed) {
  const list = Array.isArray(resourceItems) ? resourceItems : [];
  if (filters.status === 'none' || filters.status === 'without') return [];
  const query = parsed ?? parseResourceQuery(filters.q ?? '', courses);
  const hasSelector = query.codes.length > 0 || query.aliases.length > 0;

  const allowedCourses = filterCourses(courses, {
    ...filters,
    q: '',
    type: 'all',
    year: 'all',
  });
  const allowedCodes = new Set(allowedCourses.map((course) => course.code));

  const selectedCodes = new Set(query.codes);
  if (query.aliases.length > 0) {
    const courseNames = (Array.isArray(courses) ? courses : []).map((course) => [
      course.code,
      normalizeLooseText(course?.name),
    ]);
    for (const aliasToken of query.aliases) {
      for (const [code, looseName] of courseNames) {
        if (matchCourseAlias(looseName, aliasToken)) selectedCodes.add(code);
      }
    }
  }
  if (hasSelector && selectedCodes.size === 0) return [];

  const wantedType =
    filters.type && filters.type !== 'all' ? normalizeResourceType(filters.type) : null;
  const pageYear = filters.type === 'exams' ? filters.year : 'all';
  const hasTokenYears = query.years.length > 0;
  const hasTerms = query.terms.length > 0;
  const results = [];

  for (const item of list) {
    if (!item || !Array.isArray(item.codes)) continue;
    let courseAllowed = false;
    let selectorMatched = !hasSelector;
    for (const code of item.codes) {
      if (allowedCodes.has(code)) courseAllowed = true;
      if (selectedCodes.has(code)) selectorMatched = true;
    }
    if (!courseAllowed || !selectorMatched) continue;
    if (wantedType && normalizeResourceType(item.type) !== wantedType) continue;

    if (pageYear === 'unknown') {
      if (item.years?.length) continue;
    } else if (pageYear !== 'all' && !includesYear(item.years, Number(pageYear))) {
      continue;
    }
    if (hasTokenYears && !matchesAnyYear(item.years, query.years)) continue;
    if (query.solution && item.sol !== true) continue;

    if (hasTerms) {
      const haystack = resourceSearchText(item);
      let ok = true;
      for (const term of query.terms) {
        if (!haystack.includes(term)) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
    }
    results.push(item);
  }

  results.sort(
    (a, b) =>
      (b.years?.[0] ?? 0) - (a.years?.[0] ?? 0) ||
      compareText(a.codes[0], b.codes[0]) ||
      compareText(a.id, b.id),
  );
  return results;
}

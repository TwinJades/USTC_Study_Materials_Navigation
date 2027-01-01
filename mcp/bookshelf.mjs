const bookshelf = 'https://twinjades.github.io/USTC_Study_Materials_Navigation/';
const indexUrl = new URL('data/agent/index.json', bookshelf);
const maxBytes = 8 * 1024 * 1024;
const indexTtl = 10 * 60_000;
const courseLimit = 30;
const linkLimit = 100;

export const RESOURCE_TYPES = ['exams', 'homework', 'study', 'books', 'projects'];
export const EXAM_KINDS = ['midterm', 'final', 'quiz', 'mixed', 'unknown'];

const searchKey = (value) => value.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();

/** 学期跨度（如目录行「2025秋-2026春」）不是一条资料的开课学期，先剔除。 */
const termSpan = /(?:19|20)\d{2}\s*年?\s*[春夏秋]\s*[-—–~～至]\s*(?:19|20)\d{2}\s*年?\s*[春夏秋]/gu;
/** 学年 + 学期：「2024—2025学年第二学期」「2018-2019 第一学期」「2015—2016 学年度第二学期」。 */
const academicTerm =
  /((?:19|20)\d{2})\s*[-—–~～至]\s*((?:19|20)\d{2})\s*(?:学年(?:度)?)?\s*(?:第\s*([一二12])\s*学期|([上下])学期|(春|秋|夏)(?:季)?学期)/gu;
/** 公历年 + 季：「2024秋」「2022 年春季学期」「2026夏」。 */
const seasonTerm = /((?:19|20)\d{2})\s*年?\s*(春|秋|夏)(?:季)?(?:\s*学期)?(?!节)/gu;
const autumnTerms = new Set(['一', '1', '上', '秋']);
const clauseBoundary = /[；。，,、\n]/u;
const disputedSubject = /学期|日期|年份/u;
const disputedMarker =
  /不符|不一致|存疑|笔误|争议|未确认|无法[^；。]{0,6}判定|未能[^；。]{0,6}判定/u;
/** 指向其他试卷、文件或条目的措辞：这样的备注不归属开课年。 */
const otherPaper =
  /同卷|不是同一份|另建|另见|另有[^；。]{0,12}(?:卷|份|题|条目|答案)|另一(?:场|份|卷|套)|其他年份|附件主题|而非|不另计|配套|同目录|(?:题目|字节|内容|卷面)[^；。]{0,8}(?:相同|不同)|(?:相同|不同)[^；。]{0,8}(?:字节|题目|blob)|与[^；。]{0,24}(?:相同|不同|相符|一致|同 blob)/u;
/** 说明这条资料自己的卷面、卷头、封面或标题的措辞。 */
const ownPaper = /卷面|卷头|首页学期|首页均为|封面|题头|页首|抬头|标题/u;

/** 一段文字里明确写出的开课年；只写学年、不写学期的不算。 */
function termYears(text) {
  const years = new Set();
  // 学年 + 学期整体先遮蔽，季标注不再重复计入同一段里的尾年（如「2024-2025秋季学期」）。
  const masked = text
    .replace(termSpan, ' ')
    .replace(academicTerm, (match, start, end, ordinal, half, season) => {
      const from = Number(start);
      if (Number(end) === from + 1)
        years.add(autumnTerms.has(ordinal ?? half ?? season) ? from : from + 1);
      return ' ';
    });
  for (const match of masked.matchAll(seasonTerm)) years.add(Number(match[1]));
  return years;
}

/** 证据自己记下学期、日期或年份冲突或无法判定时（如「首页日期与所标学期不符」）不推断。 */
function isDisputed(text) {
  return text
    .split(clauseBoundary)
    .some((clause) => disputedSubject.test(clause) && disputedMarker.test(clause));
}

/**
 * 开课公历年：优先取数据登记的 coverage.offering_year（整数）。没有登记时：
 * - 标题里的学期标注可直接采用，前提是整条资料只指向一个年份；
 * - 备注（notes、coverage.note）里指向其他试卷、文件或条目的措辞一律不归属；
 * - 备注里只有落在本卷卷面、卷头、封面或标题上的标注才可归属，目录行与文件名只用于发现冲突；
 * - 证据之间年份不一致，或备注写明学期、日期、年份冲突或无法判定时返回 null，不参与 year 筛选。
 */
function offeringYear(resource) {
  const coverage = resource.coverage;
  if (Number.isInteger(coverage?.offering_year)) return coverage.offering_year;
  const title = typeof resource.title === 'string' ? resource.title : '';
  const notes = [resource.notes, coverage?.note].filter((text) => typeof text === 'string');
  if (isDisputed(title) || notes.some(isDisputed)) return null;
  const seen = new Set(termYears(title));
  const own = new Set(seen);
  for (const text of notes) {
    if (otherPaper.test(text)) continue;
    for (const year of termYears(text)) seen.add(year);
    for (const clause of text.split(clauseBoundary)) {
      if (!ownPaper.test(clause)) continue;
      for (const year of termYears(clause)) own.add(year);
    }
  }
  return seen.size === 1 && own.size === 1 ? own.values().next().value : null;
}

async function readIndexDocument(url, shutdown) {
  const response = await fetch(url, {
    redirect: 'error',
    headers: { accept: 'application/json' },
    signal: AbortSignal.any([shutdown, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status}`);
  }
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > maxBytes) throw new Error('公开索引超出大小限制');
    text += decoder.decode(chunk, { stream: true });
  }
  const data = JSON.parse(text + decoder.decode());
  if (data?.schema_version !== 1) throw new Error('不支持的公开索引格式');
  return data;
}

function readCourses({ courses }) {
  if (!Array.isArray(courses)) throw new Error('课程目录无效');
  const byCode = new Map();
  for (const entry of courses) {
    if (!entry) continue;
    const { code, name, has_resources } = entry;
    if (
      typeof code !== 'string' ||
      !code ||
      code.length > 64 ||
      /[\u0000-\u001f\u007f/\\]/u.test(code) ||
      typeof name !== 'string' ||
      !name ||
      byCode.has(code)
    )
      continue;
    byCode.set(code, { code, name: name.slice(0, 200), hasResources: has_resources === true });
  }
  if (!byCode.size) throw new Error('课程目录无效');
  return [...byCode.values()];
}

function matchCourses(courses, query) {
  const key = searchKey(query);
  const exactCode = [];
  const exactName = [];
  const partial = [];
  for (const course of courses) {
    const code = searchKey(course.code);
    const name = searchKey(course.name);
    if (code === key) exactCode.push(course);
    else if (name === key) exactName.push(course);
    else if (code.includes(key) || name.includes(key)) partial.push(course);
  }
  return exactCode.length ? exactCode : exactName.length ? exactName : partial;
}

function webLink(value) {
  if (
    typeof value !== 'string' ||
    value.length > 4096 ||
    !value.trim() ||
    /[\u0000-\u001f\u007f]/u.test(value)
  )
    return null;
  const link = URL.parse(value);
  return link &&
    (link.protocol === 'https:' || link.protocol === 'http:') &&
    !link.username &&
    !link.password
    ? link.href
    : null;
}

/** 各筛选条件须由同一条资料同时满足；未给出的条件不参与筛选，截断上限在筛选之后生效。 */
function extractLinks(resources, filters) {
  if (!Array.isArray(resources)) throw new Error('课程资料格式无效');
  const links = [];
  const seen = new Set();
  for (const resource of resources) {
    if (!Array.isArray(resource?.locations) || typeof resource.title !== 'string') continue;
    const type = typeof resource.type === 'string' ? resource.type.slice(0, 60) : null;
    const examKind =
      typeof resource.coverage?.exam_kind === 'string'
        ? resource.coverage.exam_kind.slice(0, 60)
        : null;
    const year = offeringYear(resource);
    if (filters.type !== undefined && type !== filters.type) continue;
    if (filters.examKind !== undefined && examKind !== filters.examKind) continue;
    if (filters.year !== undefined && year !== filters.year) continue;
    for (const location of resource.locations) {
      if (!location) continue;
      const downloadPage = webLink(location.download_page);
      const pageUrl = webLink(location.page_url) ?? downloadPage;
      const url = webLink(location.download_url) ?? downloadPage ?? pageUrl;
      if (!url) continue;
      const role = location.role === 'solution' ? 'solution' : null;
      const key = JSON.stringify([resource.title, url, pageUrl, role]);
      if (seen.has(key)) continue;
      if (links.length === linkLimit) return { links, truncated: true };
      seen.add(key);
      links.push({
        title: resource.title.slice(0, 300),
        type,
        ...(examKind ? { examKind } : {}),
        access: typeof location.access === 'string' ? location.access.slice(0, 60) : null,
        ...(year === null ? {} : { offeringYear: year }),
        ...(role ? { role } : {}),
        url,
        pageUrl,
      });
    }
  }
  return { links, truncated: false };
}

export function createBookshelf(shutdown) {
  let cachedIndex;
  let expiresAt = 0;
  let pendingIndex;

  async function courseIndex() {
    if (Date.now() < expiresAt) return cachedIndex;
    pendingIndex ??= readIndexDocument(indexUrl, shutdown)
      .then((data) => {
        cachedIndex = readCourses(data);
        expiresAt = Date.now() + indexTtl;
        return cachedIndex;
      })
      .finally(() => {
        pendingIndex = undefined;
      });
    return pendingIndex;
  }

  return async function lookup(query, filters = {}) {
    const result = (status, message, details) => ({
      status,
      message,
      source: bookshelf,
      ...details,
    });
    let matches;
    try {
      matches = matchCourses(await courseIndex(), query);
    } catch {
      return result('unavailable', '暂时无法读取也西书架的公开课程目录。');
    }
    if (!matches.length) return result('not-found', '未找到匹配的课程。');
    const withMaterials = matches.filter((course) => course.hasResources);
    const courses = withMaterials.slice(0, courseLimit);
    for (const course of matches) {
      if (courses.length === courseLimit) break;
      if (!course.hasResources) courses.push(course);
    }
    const candidates = { courses, courseCount: matches.length };
    if (!withMaterials.length)
      return result('no-resources', '匹配的课程暂未收录资料。', candidates);
    if (withMaterials.length > 1)
      return result('ambiguous', '匹配到多门有资料的课程，请按课号重查。', candidates);

    const course = withMaterials[0];
    try {
      const filename = `${encodeURIComponent(encodeURIComponent(course.code))}.json`;
      const data = await readIndexDocument(
        new URL(`data/agent/courses/${filename}`, bookshelf),
        shutdown,
      );
      if (data.code !== course.code) throw new Error('课号与课程目录不一致');
      const { links, truncated } = extractLinks(data.resources, filters);
      if (links.length)
        return result(
          'ok',
          `找到 ${links.length} 条资料链接${truncated ? '（结果已截断）' : ''}。`,
          {
            ...candidates,
            course,
            resources: links,
            truncated,
          },
        );
      const filtered = Object.values(filters).some((value) => value !== undefined);
      return filtered
        ? result('not-found', '该课程没有同时满足筛选条件的资料。', { ...candidates, course })
        : result('no-resources', '该课程暂无可用的资料链接。', { ...candidates, course });
    } catch {
      return result('unavailable', '暂时无法读取该课程的资料。', { ...candidates, course });
    }
  };
}

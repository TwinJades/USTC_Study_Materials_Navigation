const bookshelf = 'https://twinjades.github.io/USTC_Study_Materials_Navigation/';
const indexUrl = new URL('data/agent/index.json', bookshelf);
const maxBytes = 8 * 1024 * 1024;
const indexTtl = 10 * 60_000;
const courseLimit = 30;
const linkLimit = 100;

const searchKey = (value) => value.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();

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

function extractLinks(resources) {
  if (!Array.isArray(resources)) throw new Error('课程资料格式无效');
  const links = [];
  const seen = new Set();
  for (const resource of resources) {
    if (!Array.isArray(resource?.locations) || typeof resource.title !== 'string') continue;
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
        type: typeof resource.type === 'string' ? resource.type.slice(0, 60) : null,
        access: typeof location.access === 'string' ? location.access.slice(0, 60) : null,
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

  return async function lookup(query) {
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
      const { links, truncated } = extractLinks(data.resources);
      return links.length
        ? result('ok', `找到 ${links.length} 条资料链接${truncated ? '（结果已截断）' : ''}。`, {
            ...candidates,
            course,
            resources: links,
            truncated,
          })
        : result('no-resources', '该课程暂无可用的资料链接。', { ...candidates, course });
    } catch {
      return result('unavailable', '暂时无法读取该课程的资料。', { ...candidates, course });
    }
  };
}

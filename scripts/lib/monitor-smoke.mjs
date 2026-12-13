#!/usr/bin/env node
// 发布后冒烟检查：只读请求已部署的站点，并对照发布目录里的构建产物。
//
// 部署脚本在切换 current 并重启服务之后运行本模块；任何一项失败都应阻止异常版本继续
// 对外服务，由部署脚本恢复旧版本。检查只发 GET 请求，不写入站点数据，也不改发布目录。
//
// 覆盖：首页 HTML、首页引用的核心脚本与样式、首页课程索引、已收录与未收录课程详情、
// 带 `+` 的课号路径、Agent 课程目录与课程计数接口、数据版本一致性，以及相对上一版的
// 课程数与资料数是否出现大幅下降。

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_ATTEMPTS = 15;
const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_RETRY_DELAY_MS = 1000;
const DEFAULT_MAX_DROP_PERCENT = 10;

const defaultWait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function normalizeCode(code) {
  return String(code).normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

function courseCodeOf(data) {
  const course =
    data && typeof data.course === 'object' && data.course !== null ? data.course : data;
  return typeof course?.code === 'string' ? course.code : null;
}

function courseResourcesOf(data) {
  const course =
    data && typeof data.course === 'object' && data.course !== null ? data.course : data;
  return Array.isArray(course?.resources) ? course.resources : null;
}

function hasResourcesOf(data) {
  const course =
    data && typeof data.course === 'object' && data.course !== null ? data.course : data;
  if (typeof course?.has_resources === 'boolean') return course.has_resources;
  const resources = courseResourcesOf(data);
  return resources === null ? null : resources.length > 0;
}

function schemaVersionOf(data) {
  return Number.isSafeInteger(data?.schema_version) && data.schema_version > 0
    ? data.schema_version
    : null;
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 解析首页里同源的脚本与样式引用；外站地址与越界路径不检查。 */
export function assetReferences(html) {
  const references = new Set();
  for (const match of String(html).matchAll(/(?:src|href)\s*=\s*"([^"#?]+\.(?:mjs|js|css))"/g)) {
    const value = match[1];
    if (/^(?:[a-z]+:)?\/\//i.test(value) || value.includes('..')) continue;
    references.add(value.startsWith('/') ? value : `/${value.replace(/^\.\//, '')}`);
  }
  return [...references].sort();
}

async function readJsonFile(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

function countStats(counts) {
  const entries = Object.entries(counts ?? {});
  return {
    courses: entries.length,
    resources: entries.reduce(
      (sum, [, value]) => sum + (Number.isSafeInteger(value) && value > 0 ? value : 0),
      0,
    ),
  };
}

/**
 * 执行全部冒烟检查。
 * @param {object} options
 * @param {string} options.origin 站点根地址，如 http://127.0.0.1:8080
 * @param {string} options.dist 本次发布的 dist 目录
 * @param {string|null} [options.previousDist] 上一版 dist 目录（用于数量对比）
 * @param {number} [options.maxDropPercent] 允许的课程数 / 资料数下降百分比
 */
export async function runSmokeChecks({
  origin,
  dist,
  previousDist = null,
  maxDropPercent = DEFAULT_MAX_DROP_PERCENT,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  attempts = DEFAULT_ATTEMPTS,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
  wait = defaultWait,
} = {}) {
  if (typeof origin !== 'string' || !origin) throw new TypeError('origin is required');
  if (typeof dist !== 'string' || !dist) throw new TypeError('dist is required');
  if (!Number.isFinite(maxDropPercent) || maxDropPercent < 0) {
    throw new TypeError('maxDropPercent must be a non-negative number');
  }

  const base = origin.replace(/\/+$/, '');
  const state = { home: null, index: null, versions: new Map(), counts: null };
  const checks = [];

  const get = async (pathname, { json = false } = {}) => {
    const response = await fetchImpl(`${base}${pathname}`, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'manual',
    });
    const contentType = response.headers?.get?.('content-type') ?? '';
    const text = await response.text();
    if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
    if (json) {
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error('响应不是有效 JSON');
      }
      if (contentType && !/json/i.test(contentType)) {
        throw new Error(`内容类型异常：${contentType}`);
      }
      return { data, text, contentType };
    }
    return { text, contentType };
  };

  const run = async (name, fn) => {
    try {
      const detail = await fn();
      checks.push({ name, ok: true, detail: detail ?? '' });
    } catch (error) {
      checks.push({ name, ok: false, detail: error?.message ?? String(error) });
    }
  };

  await run('首页', async () => {
    let last = '未发出请求';
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        const { text } = await get('/');
        if (!/<html/i.test(text)) throw new Error('响应不是 HTML 页面');
        state.home = text;
        return `HTTP 200，${text.length} 字节`;
      } catch (error) {
        last = error?.message ?? String(error);
      }
      if (attempt + 1 < attempts) await wait(retryDelayMs);
    }
    throw new Error(`连续 ${attempts} 次未取得首页（${last}）`);
  });

  await run('核心资源', async () => {
    if (state.home === null) throw new Error('首页不可用，无法解析脚本与样式');
    const references = assetReferences(state.home);
    if (references.length === 0) throw new Error('首页没有引用任何同源脚本或样式');
    for (const reference of references) {
      const { contentType } = await get(reference);
      const expected = reference.endsWith('.css') ? /text\/css/i : /javascript/i;
      if (contentType && !expected.test(contentType)) {
        throw new Error(`${reference} 的内容类型异常：${contentType}`);
      }
    }
    return `${references.length} 个脚本与样式均可访问`;
  });

  await run('首页课程索引', async () => {
    const { data } = await get('/data/site/index.json', { json: true });
    const courses = Array.isArray(data?.courses) ? data.courses : null;
    if (!courses || courses.length === 0) throw new Error('索引缺少课程列表');
    if (!courses.every((course) => typeof course?.code === 'string' && course.code)) {
      throw new Error('索引中的课程缺少课号');
    }
    const onDisk = await readJsonFile(path.join(dist, 'data', 'site', 'index.json'));
    if (!sameJson(data, onDisk)) throw new Error('线上索引与本次构建产物不一致');
    state.index = data;
    state.versions.set('首页课程索引', schemaVersionOf(data));
    return `${courses.length} 门课程`;
  });

  const checkCourse = async (label, course, expectResources) => {
    const code = course.code;
    const fileName = encodeURIComponent(normalizeCode(code)) + '.json';
    const page = await get(`/course.html?code=${encodeURIComponent(code)}`);
    if (!/<html/i.test(page.text)) throw new Error(`${code} 的课程页不是 HTML`);
    const { data } = await get(`/data/site/courses/${encodeURIComponent(fileName)}`, {
      json: true,
    });
    if (courseCodeOf(data)?.toLowerCase() !== code.toLowerCase()) {
      throw new Error(`${code} 的课程数据课号不一致`);
    }
    const resources = courseResourcesOf(data);
    if (resources === null) throw new Error(`${code} 的课程数据缺少资料列表`);
    const hasResources = hasResourcesOf(data);
    if (expectResources && resources.length === 0) throw new Error(`${code} 应有资料，实际为空`);
    if (!expectResources && hasResources !== false) {
      throw new Error(`${code} 应为暂未收录，实际不是`);
    }
    state.versions.set(label, schemaVersionOf(data));
    return `${code}（${expectResources ? `${resources.length} 条资料` : '暂未收录'}）`;
  };

  await run('已收录课程详情', async () => {
    if (!state.index) throw new Error('首页课程索引不可用');
    const course = state.index.courses.find((item) => hasResourcesOf(item) === true);
    if (!course) throw new Error('索引中没有已收录课程');
    return checkCourse('已收录课程详情', course, true);
  });

  await run('未收录课程详情', async () => {
    if (!state.index) throw new Error('首页课程索引不可用');
    const course = state.index.courses.find((item) => hasResourcesOf(item) === false);
    if (!course) throw new Error('索引中没有暂未收录课程');
    return checkCourse('未收录课程详情', course, false);
  });

  await run('带 + 课号', async () => {
    if (!state.index) throw new Error('首页课程索引不可用');
    const course = state.index.courses.find((item) => item.code.includes('+'));
    if (!course) return '本次构建没有带 + 的课号，跳过';
    const site = await checkCourse('带 + 课号', course, hasResourcesOf(course) === true);
    const agentName = encodeURIComponent(course.code) + '.json';
    const { data } = await get(`/data/agent/courses/${encodeURIComponent(agentName)}`, {
      json: true,
    });
    if (courseCodeOf(data)?.toLowerCase() !== course.code.toLowerCase()) {
      throw new Error(`${course.code} 的 Agent 数据课号不一致`);
    }
    return site;
  });

  await run('Agent 课程目录', async () => {
    const { data } = await get('/data/agent/index.json', { json: true });
    if (!Array.isArray(data?.courses) || data.courses.length === 0) {
      throw new Error('Agent 课程目录缺少课程列表');
    }
    const onDisk = await readJsonFile(path.join(dist, 'data', 'agent', 'index.json'));
    if (!sameJson(data, onDisk)) throw new Error('线上 Agent 目录与本次构建产物不一致');
    state.versions.set('Agent 课程目录', schemaVersionOf(data));
    return `${data.courses.length} 门课程`;
  });

  await run('课程计数接口', async () => {
    const { data } = await get('/data/agent/course-counts.json', { json: true });
    const counts = data?.counts;
    if (!counts || typeof counts !== 'object' || Array.isArray(counts)) {
      throw new Error('课程计数接口缺少 counts');
    }
    for (const [code, value] of Object.entries(counts)) {
      if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${code} 的计数无效`);
    }
    const onDisk = await readJsonFile(path.join(dist, 'data', 'agent', 'course-counts.json'));
    if (!sameJson(data, onDisk)) throw new Error('线上课程计数与本次构建产物不一致');
    state.counts = counts;
    state.versions.set('课程计数接口', schemaVersionOf(data));
    return `${Object.keys(counts).length} 门有资料的课程`;
  });

  await run('数据版本一致', async () => {
    const versions = [...state.versions.entries()];
    if (versions.length === 0) throw new Error('没有可比较的接口版本');
    const missing = versions.filter(([, version]) => version === null).map(([name]) => name);
    if (missing.length > 0) throw new Error(`缺少 schema_version：${missing.join('、')}`);
    const distinct = [...new Set(versions.map(([, version]) => version))];
    if (distinct.length > 1) {
      throw new Error(
        `接口版本不一致：${versions.map(([name, version]) => `${name} ${version}`).join('，')}`,
      );
    }
    return `schema_version ${distinct[0]}`;
  });

  await run('数量没有大幅下降', async () => {
    if (!state.counts) throw new Error('课程计数接口不可用');
    const current = countStats(state.counts);
    if (!previousDist) return `课程 ${current.courses}、资料 ${current.resources}（无上一版可比）`;
    let previousCounts;
    try {
      previousCounts = (
        await readJsonFile(path.join(previousDist, 'data', 'agent', 'course-counts.json'))
      )?.counts;
    } catch {
      return `课程 ${current.courses}、资料 ${current.resources}（上一版没有计数文件）`;
    }
    const previous = countStats(previousCounts);
    const drops = [];
    for (const key of ['courses', 'resources']) {
      if (previous[key] <= 0) continue;
      const drop = ((previous[key] - current[key]) / previous[key]) * 100;
      if (drop > maxDropPercent) {
        drops.push(
          `${key === 'courses' ? '课程' : '资料'} ${previous[key]} → ${current[key]}（下降 ${drop.toFixed(1)}%）`,
        );
      }
    }
    if (drops.length > 0) {
      throw new Error(`超过允许的 ${maxDropPercent}% 降幅：${drops.join('；')}`);
    }
    return `课程 ${previous.courses} → ${current.courses}，资料 ${previous.resources} → ${current.resources}`;
  });

  return { ok: checks.every((check) => check.ok), checks };
}

export function formatSmokeReport(result) {
  return result.checks
    .map((check) => `${check.ok ? '✔' : '✖'} ${check.name}：${check.detail}`)
    .join('\n');
}

export function parseSmokeArgs(argv) {
  const options = {
    origin: null,
    dist: null,
    previousDist: null,
    maxDropPercent: DEFAULT_MAX_DROP_PERCENT,
    attempts: DEFAULT_ATTEMPTS,
    timeoutMs: DEFAULT_TIMEOUT_MS,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`参数 ${arg} 需要取值`);
    if (arg === '--origin') options.origin = value;
    else if (arg === '--dist') options.dist = value;
    else if (arg === '--previous-dist') options.previousDist = value;
    else if (arg === '--max-drop-percent') options.maxDropPercent = Number(value);
    else if (arg === '--attempts') options.attempts = Number(value);
    else if (arg === '--timeout-ms') options.timeoutMs = Number(value);
    else throw new Error(`未知参数：${arg}`);
    index += 1;
  }
  if (!options.origin || !options.dist) throw new Error('用法：--origin <地址> --dist <目录>');
  if (!Number.isFinite(options.maxDropPercent) || options.maxDropPercent < 0) {
    throw new Error('--max-drop-percent 必须是非负数');
  }
  if (!Number.isSafeInteger(options.attempts) || options.attempts < 1) {
    throw new Error('--attempts 必须是正整数');
  }
  if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1) {
    throw new Error('--timeout-ms 必须是正整数');
  }
  return options;
}

async function main() {
  let options;
  try {
    options = parseSmokeArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
    return;
  }
  try {
    const result = await runSmokeChecks(options);
    const report = formatSmokeReport(result);
    if (result.ok) {
      console.log(report);
      return;
    }
    console.error(report);
    process.exitCode = 1;
  } catch (error) {
    console.error(`冒烟检查无法执行：${error?.message ?? error}`);
    process.exitCode = 1;
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(process.argv[1]).href : null;
const isDirectRun =
  invokedPath !== null &&
  (invokedPath === import.meta.url ||
    (process.platform === 'win32' && invokedPath.toLowerCase() === import.meta.url.toLowerCase()));
if (isDirectRun) await main();

#!/usr/bin/env node
/**
 * 本地资料质量问题清单：只读扫描工作区的正式资料数据，列出需要人工复核的条目。
 *
 * 只读：不联网、不写入任何文件、不生成页面或看板；清单只打印到终端（或 `--json`）。
 * 结构、枚举与引用错误由 `npm run validate` 负责，这里只列不阻断校验、但读者会受影响的
 * 缺口：同一文件摘要被多条资料重复登记、免登录直链缺少取样摘要、访问要求未确认、署名留空。
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RESOURCES_RELATIVE = 'data/resources.json';

export const PROBLEM_LABELS = {
  'duplicate-snapshot': '同一文件摘要被多条资料登记',
  'missing-snapshot': '免登录直链缺少取样摘要',
  'unknown-access': '访问要求未确认',
  'blank-attribution': '署名留空',
};

function locationsOf(resource) {
  return Array.isArray(resource?.locations) ? resource.locations : [];
}

function describe(resource) {
  return {
    id: typeof resource?.id === 'string' && resource.id !== '' ? resource.id : '(无 ID)',
    title: typeof resource?.title === 'string' ? resource.title : '',
  };
}

/** 一条资料登记的全部文件摘要（位置快照与登录附件快照），按出现顺序去重。 */
export function snapshotHashes(resource) {
  const hashes = [];
  for (const location of locationsOf(resource)) {
    const sha = location?.file_snapshot?.sha256;
    if (typeof sha === 'string' && sha !== '') hashes.push(sha);
    for (const snapshot of location?.attachment_snapshots ?? []) {
      if (typeof snapshot?.sha256 === 'string' && snapshot.sha256 !== '')
        hashes.push(snapshot.sha256);
    }
  }
  return [...new Set(hashes)];
}

/** 纯函数：资料数组 → 问题清单（按类别、资料 ID、说明排序）。 */
export function collectQualityProblems(resources) {
  const list = Array.isArray(resources) ? resources.filter(Boolean) : [];
  const problems = [];
  const ownersByHash = new Map();

  for (const resource of list) {
    const { id, title } = describe(resource);
    for (const sha of snapshotHashes(resource)) {
      if (!ownersByHash.has(sha)) ownersByHash.set(sha, new Map());
      ownersByHash.get(sha).set(id, title);
    }
    for (const location of locationsOf(resource)) {
      const url = location?.download_url ?? location?.page_url ?? null;
      if (
        location?.access === 'public' &&
        typeof location?.download_url === 'string' &&
        !location?.file_snapshot?.sha256
      ) {
        problems.push({ kind: 'missing-snapshot', resource_id: id, title, detail: url });
      }
      if (location?.access === 'unknown') {
        problems.push({ kind: 'unknown-access', resource_id: id, title, detail: url });
      }
      if (location?.attribution === '') {
        problems.push({ kind: 'blank-attribution', resource_id: id, title, detail: url });
      }
    }
  }

  for (const [sha, owners] of ownersByHash) {
    if (owners.size < 2) continue;
    const ids = [...owners.keys()];
    for (const [id, title] of owners) {
      const others = ids.filter((other) => other !== id);
      problems.push({
        kind: 'duplicate-snapshot',
        resource_id: id,
        title,
        detail: `${sha.slice(0, 16)}… 与 ${others.join('、')} 相同`,
      });
    }
  }

  const order = Object.keys(PROBLEM_LABELS);
  const compare = (a, b) =>
    order.indexOf(a.kind) - order.indexOf(b.kind) ||
    (a.resource_id < b.resource_id ? -1 : a.resource_id > b.resource_id ? 1 : 0) ||
    (String(a.detail ?? '') < String(b.detail ?? '')
      ? -1
      : String(a.detail ?? '') > String(b.detail ?? '')
        ? 1
        : 0);
  return problems.sort(compare);
}

export function formatReport(problems) {
  if (problems.length === 0) return '没有发现资料质量问题。';
  const lines = [`资料质量问题 ${problems.length} 个：`];
  for (const kind of Object.keys(PROBLEM_LABELS)) {
    const items = problems.filter((problem) => problem.kind === kind);
    if (items.length === 0) continue;
    lines.push(`- ${PROBLEM_LABELS[kind]}（${items.length}）`);
    for (const item of items) {
      lines.push(
        `  - ${item.resource_id}「${item.title || '无标题'}」：${item.detail ?? '无地址'}`,
      );
    }
  }
  return lines.join('\n');
}

export function parseArgs(argv) {
  const options = { root: ROOT, json: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    if (arg === '--json') {
      options.json = true;
      continue;
    }
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`参数 ${arg} 需要取值`);
    if (arg === '--root') options.root = value;
    else throw new Error(`未知参数：${arg}`);
    index += 1;
  }
  return options;
}

const USAGE = `用法：node scripts/quality-report.mjs [--root <目录>] [--json]

  --root   数据根目录（默认为仓库根目录）
  --json   输出 JSON 数组，便于本地脚本处理

只读运行：不联网、不写文件、不发布任何页面；发现问题时以状态码 1 结束。`;

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    console.log(USAGE);
    return;
  }

  let resources;
  try {
    resources = JSON.parse(
      await readFile(path.join(options.root, ...RESOURCES_RELATIVE.split('/')), 'utf8'),
    );
  } catch (error) {
    console.error(`无法读取 ${RESOURCES_RELATIVE}：${error?.message ?? error}`);
    process.exitCode = 2;
    return;
  }

  const problems = collectQualityProblems(resources);
  if (options.json) process.stdout.write(`${JSON.stringify(problems, null, 2)}\n`);
  else console.log(formatReport(problems));
  if (problems.length > 0) process.exitCode = 1;
}

const invokedPath = process.argv[1] ? pathToFileURL(process.argv[1]).href : null;
const isDirectRun =
  invokedPath !== null &&
  (invokedPath === import.meta.url ||
    (process.platform === 'win32' && invokedPath.toLowerCase() === import.meta.url.toLowerCase()));
if (isDirectRun) await main();

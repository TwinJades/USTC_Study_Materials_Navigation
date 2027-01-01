#!/usr/bin/env node
// PR 资料变更与高风险只读摘要。
//
// 只读：只用 `git diff` 与 `git show` 读取 base / head 两个提交，不调用任何写接口，
// 不评论、不贴标签、不改检查状态。输出仅作提示：风险判断与批准仍由作者及维护者负责。
//
// 摘要包含两部分：
// - 资料数据变更：新增 / 删除 / 修改的资料、课号归属变化、访问要求变化、新增免登录入口、
//   配套解答、与既有文件摘要相同的新增文件，以及受影响的课程与来源；
// - 高风险信号：按 docs/workflow.md「风险与审核」的口径识别发布与自动化写入、权限与合并
//   门槛、关键校验规则、监控数据写入路径，以及批量归属 / 访问要求变化。

import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const DEFAULT_BULK_THRESHOLD = 20;

const DATA_FILES = {
  courses: 'data/courses.json',
  resources: 'data/resources.json',
  sources: 'data/sources.json',
};

/** 路径 → 风险类别。正则只匹配整条路径。 */
export const RISK_PATH_RULES = [
  {
    id: 'publish-automation',
    title: '发布或自动化写入',
    detail: '改动网站发布的触发、输入或产物，或决定整站能否更新的读取逻辑',
    pattern:
      /^\.github\/workflows\/.+\.ya?ml$|^scripts\/(?:build\.mjs|validate\.mjs|collect-[^/]+\.mjs|archive-[^/]+\.mjs|sync-vlab\.sh)$|^scripts\/lib\/(?:data|page-data|link-coverage|visit-stats)\.mjs$|^deploy\//u,
  },
  {
    id: 'permissions-or-review-gate',
    title: '权限或合并门槛',
    detail: '改动谁能写入、谁能批准或什么条件下能合并',
    pattern:
      /^scripts\/review-gate\.mjs$|^\.github\/workflows\/review-[^/]+\.ya?ml$|^docs\/workflow\.md$|^\.github\/CODEOWNERS$|^\.github\/rulesets\//u,
  },
  {
    id: 'validation-rules',
    title: '关键数据校验规则',
    detail: '改动会决定一批条目如何被判断的数据校验',
    pattern: /^scripts\/validate\.mjs$|^scripts\/lib\/data\.mjs$/u,
  },
  {
    id: 'monitoring-write-path',
    title: '监控快照及数据写入路径',
    detail: '改动每周监控快照、来源基线或镜像同步的写入路径',
    pattern:
      /^scripts\/monitor\.mjs$|^scripts\/lib\/(?:monitor[^/]*|github|link-health|link-coverage)\.mjs$|^\.github\/workflows\/maintenance\.ya?ml$|^scripts\/sync-vlab\.sh$/u,
  },
];

const GENERATED_PATTERN =
  /^data\/agent\/|^data\/(?:with|without)-resources\/|^docs\/sources-and-search\.md$|^docs\/archive\/|^dist\//u;
const DATA_PATTERN = /^data\/.+\.json$|^data\/research-log\.jsonl$/u;

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function uniqueSorted(values) {
  return [...new Set(values)].sort(compareText);
}

function defaultGitRun(args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** 只读 git 适配层；测试可注入 run 以便脱离真实仓库。 */
export function createGitReader({ cwd = process.cwd(), run = defaultGitRun } = {}) {
  const exec = (args) => run(['-C', cwd, ...args]);
  return {
    listChanges(base, head) {
      const parts = exec(['diff', '--name-status', '--no-renames', '-z', base, head]).split('\0');
      const changes = [];
      for (let index = 0; index + 1 < parts.length; index += 2) {
        const status = parts[index];
        const filePath = parts[index + 1];
        if (status && filePath) changes.push({ status: status[0], path: filePath });
      }
      return changes.sort((a, b) => compareText(a.path, b.path));
    },
    readText(rev, filePath) {
      return exec(['show', `${rev}:${filePath}`]);
    },
    readOptionalText(rev, filePath) {
      try {
        return this.readText(rev, filePath);
      } catch {
        return null;
      }
    },
    readOptionalJson(rev, filePath) {
      const text = this.readOptionalText(rev, filePath);
      if (text === null) return null;
      try {
        return JSON.parse(text);
      } catch {
        return null;
      }
    },
    parents() {
      const line = exec(['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(/\s+/);
      return line.slice(1);
    },
  };
}

function indexById(list) {
  const map = new Map();
  for (const item of Array.isArray(list) ? list : []) {
    if (typeof item?.id === 'string' && !map.has(item.id)) map.set(item.id, item);
  }
  return map;
}

function locationKey(location) {
  return [
    location?.page_url ?? '',
    location?.download_page ?? '',
    location?.download_url ?? '',
  ].join('\u0001');
}

function locationsOf(resource) {
  return Array.isArray(resource?.locations) ? resource.locations : [];
}

function accessByLocation(resource) {
  const map = new Map();
  for (const location of locationsOf(resource)) {
    const key = locationKey(location);
    if (!map.has(key)) map.set(key, location?.access ?? null);
  }
  return map;
}

function solutionKeys(resource) {
  return new Set(
    locationsOf(resource)
      .filter((location) => location?.role === 'solution')
      .map(locationKey),
  );
}

function publicKeys(resource) {
  return new Set(
    locationsOf(resource)
      .filter((location) => location?.access === 'public')
      .map(locationKey),
  );
}

function snapshotHashes(resource) {
  const hashes = [];
  for (const location of locationsOf(resource)) {
    if (typeof location?.file_snapshot?.sha256 === 'string') {
      hashes.push(location.file_snapshot.sha256);
    }
    for (const snapshot of location?.attachment_snapshots ?? []) {
      if (typeof snapshot?.sha256 === 'string') hashes.push(snapshot.sha256);
    }
  }
  return hashes;
}

function describeResource(resource) {
  return {
    id: resource?.id ?? null,
    title: typeof resource?.title === 'string' ? resource.title : '',
    type: typeof resource?.type === 'string' ? resource.type : null,
    course_codes: Array.isArray(resource?.course_codes) ? [...resource.course_codes] : [],
    source_ids: uniqueSorted(
      locationsOf(resource)
        .map((location) => location?.source_id)
        .filter((id) => typeof id === 'string'),
    ),
  };
}

/** 比较两个提交里的正式数据文件，得到面向审核人的变更摘要。 */
export function summarizeDataChanges({ base, head, reader }) {
  const courses = {
    base: reader.readOptionalJson(base, DATA_FILES.courses),
    head: reader.readOptionalJson(head, DATA_FILES.courses),
  };
  const resources = {
    base: reader.readOptionalJson(base, DATA_FILES.resources),
    head: reader.readOptionalJson(head, DATA_FILES.resources),
  };
  const sources = {
    base: reader.readOptionalJson(base, DATA_FILES.sources),
    head: reader.readOptionalJson(head, DATA_FILES.sources),
  };

  const baseCourses = new Map(
    (Array.isArray(courses.base) ? courses.base : [])
      .filter((course) => typeof course?.code === 'string')
      .map((course) => [course.code, course]),
  );
  const headCourses = new Map(
    (Array.isArray(courses.head) ? courses.head : [])
      .filter((course) => typeof course?.code === 'string')
      .map((course) => [course.code, course]),
  );
  const courseSummary = {
    added: [...headCourses.keys()].filter((code) => !baseCourses.has(code)).sort(compareText),
    removed: [...baseCourses.keys()].filter((code) => !headCourses.has(code)).sort(compareText),
    renamed: [],
    total: headCourses.size,
  };
  for (const [code, course] of headCourses) {
    const previous = baseCourses.get(code);
    if (previous && previous.name !== course.name) {
      courseSummary.renamed.push({ code, from: previous.name ?? null, to: course.name ?? null });
    }
  }

  const baseResources = indexById(resources.base);
  const headResources = indexById(resources.head);
  const baseHashes = new Map();
  for (const [id, resource] of baseResources) {
    for (const hash of snapshotHashes(resource)) {
      if (!baseHashes.has(hash)) baseHashes.set(hash, []);
      baseHashes.get(hash).push(id);
    }
  }

  const summary = {
    added: [],
    removed: [],
    modified: [],
    attribution_changes: [],
    access_changes: [],
    new_public_entries: 0,
    new_solutions: 0,
    duplicate_snapshots: [],
  };
  const touchedCourses = new Set();
  const touchedSources = new Set();

  const touch = (resource) => {
    for (const code of resource?.course_codes ?? []) {
      if (typeof code === 'string') touchedCourses.add(code);
    }
    for (const location of locationsOf(resource)) {
      if (typeof location?.source_id === 'string') touchedSources.add(location.source_id);
    }
  };

  for (const [id, resource] of headResources) {
    const previous = baseResources.get(id);
    if (!previous) {
      const described = describeResource(resource);
      summary.added.push(described);
      touch(resource);
      for (const hash of snapshotHashes(resource)) {
        const matches = baseHashes.get(hash);
        if (matches) summary.duplicate_snapshots.push({ ...described, sha256: hash, matches });
      }
      summary.new_public_entries += publicKeys(resource).size;
      summary.new_solutions += solutionKeys(resource).size;
      continue;
    }
    if (JSON.stringify(previous) === JSON.stringify(resource)) continue;
    const described = describeResource(resource);
    summary.modified.push(described);
    touch(resource);

    const beforeCodes = Array.isArray(previous.course_codes) ? previous.course_codes : [];
    const afterCodes = Array.isArray(resource.course_codes) ? resource.course_codes : [];
    if (JSON.stringify(beforeCodes) !== JSON.stringify(afterCodes)) {
      summary.attribution_changes.push({
        ...described,
        from: [...beforeCodes],
        to: [...afterCodes],
      });
    }

    const beforeAccess = accessByLocation(previous);
    const afterAccess = accessByLocation(resource);
    for (const [key, access] of afterAccess) {
      if (beforeAccess.has(key) && beforeAccess.get(key) !== access) {
        const [page, downloadPage, download] = key.split('\u0001');
        summary.access_changes.push({
          ...described,
          url: download || page || downloadPage || null,
          from: beforeAccess.get(key),
          to: access,
        });
      }
    }
    const beforePublic = publicKeys(previous);
    for (const key of publicKeys(resource)) {
      if (!beforePublic.has(key)) summary.new_public_entries += 1;
    }
    const beforeSolutions = solutionKeys(previous);
    for (const key of solutionKeys(resource)) {
      if (!beforeSolutions.has(key)) summary.new_solutions += 1;
    }
    for (const hash of snapshotHashes(resource)) {
      const matches = (baseHashes.get(hash) ?? []).filter((other) => other !== id);
      if (matches.length > 0) {
        summary.duplicate_snapshots.push({ ...described, sha256: hash, matches });
      }
    }
  }
  for (const [id, resource] of baseResources) {
    if (headResources.has(id)) continue;
    summary.removed.push(describeResource(resource));
    touch(resource);
  }
  const byId = (a, b) => compareText(a.id ?? '', b.id ?? '');
  summary.added.sort(byId);
  summary.removed.sort(byId);
  summary.modified.sort(byId);
  summary.attribution_changes.sort(byId);
  summary.access_changes.sort(byId);
  summary.duplicate_snapshots.sort(byId);

  const baseSources = indexById(sources.base);
  const headSources = indexById(sources.head);
  const sourceSummary = {
    added: [...headSources.keys()].filter((id) => !baseSources.has(id)).sort(compareText),
    removed: [...baseSources.keys()].filter((id) => !headSources.has(id)).sort(compareText),
    changed: [...headSources.keys()]
      .filter(
        (id) =>
          baseSources.has(id) &&
          JSON.stringify(baseSources.get(id)) !== JSON.stringify(headSources.get(id)),
      )
      .sort(compareText),
  };

  return {
    courses: courseSummary,
    resources: summary,
    sources: sourceSummary,
    affected: {
      courses: [...touchedCourses].sort(compareText),
      sources: [...touchedSources].sort(compareText),
    },
    totals: {
      resources_before: baseResources.size,
      resources_after: headResources.size,
      resources_added: summary.added.length,
      resources_removed: summary.removed.length,
      resources_modified: summary.modified.length,
      attribution_changes: summary.attribution_changes.length,
      access_changes: summary.access_changes.length,
      new_public_entries: summary.new_public_entries,
      new_solutions: summary.new_solutions,
      duplicate_snapshots: summary.duplicate_snapshots.length,
    },
  };
}

/** 工作流文件去掉整行注释与空行后的内容；仅此相同时视为「只改注释」。 */
export function stripWorkflowComments(text) {
  if (text === null) return null;
  return text
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trimStart().startsWith('#'))
    .join('\n');
}

function permissionBlock(text) {
  if (text === null) return [];
  const lines = text.split('\n');
  const block = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^(\s*)permissions:\s*(?:#.*)?$/);
    if (!match) continue;
    const indent = match[1].length;
    block.push(lines[index].trim());
    for (let next = index + 1; next < lines.length; next += 1) {
      const line = lines[next];
      if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
      const current = line.length - line.trimStart().length;
      if (current <= indent) break;
      block.push(line.trim());
    }
  }
  return block;
}

function isWorkflow(path) {
  return /^\.github\/workflows\/.+\.ya?ml$/u.test(path);
}

/** 读取 PR 描述里的风险栏与标签；仅用于提示是否已声明。 */
export function readDeclaredRisk({ body = '', labels = [] } = {}) {
  const text = String(body);
  // 模板要求「保留一项」：两项都留着或都没写都算未声明，不默认算普通。
  const inline = text.match(/风险[：:]\s*([^\n]*)/u);
  const heading = inline ? null : text.match(/^#{1,6}\s*风险\s*$\s*([^\n]*)/mu);
  const value = inline ? inline[1] : heading ? heading[1] : '';
  const hasHigh = /高风险/u.test(value);
  const hasNormal = /普通/u.test(value);
  return {
    declared: hasHigh && !hasNormal ? 'high' : hasNormal && !hasHigh ? 'normal' : null,
    labeled: labels.includes('high-risk'),
    labels: [...labels],
  };
}

/** 按协作流程的风险口径给出只读提示；不替代作者与维护者的判断。 */
export function detectRiskSignals({
  base,
  head,
  changes,
  data,
  reader,
  bulkThreshold = DEFAULT_BULK_THRESHOLD,
}) {
  const signals = [];
  const texts = new Map();
  const textsOf = (path) => {
    if (!texts.has(path)) {
      texts.set(path, {
        base: reader.readOptionalText(base, path),
        head: reader.readOptionalText(head, path),
      });
    }
    return texts.get(path);
  };
  const commentOnly = (path) => {
    const { base: before, head: after } = textsOf(path);
    if (before === null || after === null) return false;
    return stripWorkflowComments(before) === stripWorkflowComments(after);
  };

  for (const rule of RISK_PATH_RULES) {
    const paths = [];
    const notes = [];
    for (const change of changes) {
      if (!rule.pattern.test(change.path)) continue;
      if (isWorkflow(change.path) && commentOnly(change.path)) {
        notes.push(`${change.path}（只改注释，不计入）`);
        continue;
      }
      paths.push(change.path);
    }
    if (paths.length > 0)
      signals.push({ id: rule.id, title: rule.title, detail: rule.detail, paths, notes });
  }

  const permissionPaths = [];
  for (const change of changes) {
    if (!isWorkflow(change.path) || commentOnly(change.path)) continue;
    const { base: before, head: after } = textsOf(change.path);
    if (JSON.stringify(permissionBlock(before)) !== JSON.stringify(permissionBlock(after))) {
      permissionPaths.push(change.path);
    }
  }
  if (permissionPaths.length > 0) {
    signals.push({
      id: 'workflow-permissions',
      title: '工作流权限声明',
      detail: '工作流的 permissions 声明发生变化',
      paths: permissionPaths,
      notes: [],
    });
  }

  const totals = data?.totals ?? {};
  if ((totals.attribution_changes ?? 0) >= bulkThreshold) {
    signals.push({
      id: 'bulk-attribution',
      title: '批量资料归属变化',
      detail: `${totals.attribution_changes} 条已有资料的课号归属发生变化（阈值 ${bulkThreshold}）`,
      paths: [DATA_FILES.resources],
      notes: data.resources.attribution_changes
        .slice(0, 5)
        .map(
          (item) =>
            `${item.id}：${item.from.join('、') || '（无）'} → ${item.to.join('、') || '（无）'}`,
        ),
    });
  }
  if ((totals.access_changes ?? 0) >= bulkThreshold) {
    signals.push({
      id: 'bulk-access',
      title: '批量访问要求变化',
      detail: `${totals.access_changes} 个入口的访问要求发生变化（阈值 ${bulkThreshold}）`,
      paths: [DATA_FILES.resources],
      notes: data.resources.access_changes
        .slice(0, 5)
        .map((item) => `${item.id}：${item.from} → ${item.to}`),
    });
  }

  const notes = signals.flatMap((signal) => signal.notes);
  return { signals, suggested: signals.length > 0 ? 'high' : 'normal', notes };
}

function classifyPath(path) {
  if (GENERATED_PATTERN.test(path)) return 'generated';
  if (DATA_PATTERN.test(path)) return 'data';
  if (path.startsWith('site/')) return 'site';
  if (path.startsWith('scripts/')) return 'scripts';
  if (path.startsWith('tests/')) return 'tests';
  if (path.startsWith('.github/workflows/')) return 'workflows';
  if (path.startsWith('docs/')) return 'docs';
  if (path.startsWith('mcp/')) return 'mcp';
  if (path.startsWith('skills/')) return 'skills';
  return 'other';
}

export const FILE_GROUP_LABELS = {
  data: '正式数据',
  generated: '生成产物',
  site: '站点页面与脚本',
  scripts: '脚本',
  tests: '测试',
  workflows: '工作流',
  docs: '文档',
  mcp: 'MCP',
  skills: 'Skill',
  other: '其他',
};

export function groupChangedFiles(changes) {
  const groups = {};
  for (const change of changes) {
    const key = classifyPath(change.path);
    if (!groups[key]) groups[key] = [];
    groups[key].push(change.path);
  }
  return groups;
}

function sample(values, limit = 8) {
  if (values.length <= limit) return values.join('、');
  return `${values.slice(0, limit).join('、')} 等 ${values.length} 项`;
}

function describeResourceItem(item) {
  const codes = item.course_codes.length > 0 ? item.course_codes.join('、') : '未登记课号';
  return `\`${item.id}\`「${item.title || '无标题'}」（${codes}）`;
}

export function renderMarkdown(summary) {
  const { base, head, data, risk, declared, groups, changes } = summary;
  const lines = ['## PR 资料变更与风险摘要（只读）', ''];
  lines.push(
    `比较 \`${base}\` → \`${head}\`，共 ${changes.length} 个文件。本摘要只读生成，仅作提示；风险判断与批准仍由作者及维护者负责。`,
    '',
  );

  lines.push('### 风险提示', '');
  if (risk.signals.length === 0) {
    lines.push('- 未发现需要按高风险处理的信号。');
  } else {
    lines.push('- 建议按 **高风险** 处理，原因如下：');
    for (const signal of risk.signals) {
      lines.push(`  - **${signal.title}**：${signal.detail}（${sample(signal.paths, 4)}）`);
      for (const note of signal.notes) lines.push(`    - ${note}`);
    }
  }
  const declaredText =
    declared.declared === 'high' ? '高风险' : declared.declared === 'normal' ? '普通' : '未写';
  lines.push(
    `- PR 描述风险栏：${declaredText}；\`high-risk\` 标签：${declared.labeled ? '已贴' : '未贴'}。`,
  );
  if (risk.suggested === 'high' && declared.declared !== 'high' && !declared.labeled) {
    lines.push(
      '- 检测到高风险信号但尚未声明：漏填不默认算普通，请作者与维护者复核后再决定标签与票数。',
    );
  }
  lines.push('');

  lines.push('### 资料数据变更', '');
  const totals = data.totals;
  if (
    totals.resources_added +
      totals.resources_removed +
      totals.resources_modified +
      data.courses.added.length +
      data.courses.removed.length +
      data.courses.renamed.length +
      data.sources.added.length +
      data.sources.removed.length +
      data.sources.changed.length ===
    0
  ) {
    lines.push('- 本次没有改动正式资料数据。');
  } else {
    lines.push(
      `- 资料：${totals.resources_before} → ${totals.resources_after} 条（新增 ${totals.resources_added}、删除 ${totals.resources_removed}、修改 ${totals.resources_modified}）。`,
    );
    if (data.courses.added.length + data.courses.removed.length + data.courses.renamed.length > 0) {
      lines.push(
        `- 课程目录：新增 ${data.courses.added.length}、删除 ${data.courses.removed.length}、改名 ${data.courses.renamed.length}${
          data.courses.added.length > 0 ? `（新增：${sample(data.courses.added)}）` : ''
        }。`,
      );
    }
    if (data.sources.added.length + data.sources.removed.length + data.sources.changed.length > 0) {
      lines.push(
        `- 来源：新增 ${data.sources.added.length}、删除 ${data.sources.removed.length}、修改 ${data.sources.changed.length}。`,
      );
    }
    lines.push(
      `- 入口：新增免登录入口 ${totals.new_public_entries} 个；新增配套解答 ${totals.new_solutions} 个。`,
    );
    if (data.resources.attribution_changes.length > 0) {
      lines.push(`- 课号归属变化（${data.resources.attribution_changes.length}）：`);
      for (const item of data.resources.attribution_changes.slice(0, 10)) {
        lines.push(
          `  - ${describeResourceItem(item)}：${item.from.join('、') || '（无）'} → ${item.to.join('、') || '（无）'}`,
        );
      }
      if (data.resources.attribution_changes.length > 10) {
        lines.push(`  - … 另有 ${data.resources.attribution_changes.length - 10} 条`);
      }
    }
    if (data.resources.access_changes.length > 0) {
      lines.push(`- 访问要求变化（${data.resources.access_changes.length}）：`);
      for (const item of data.resources.access_changes.slice(0, 10)) {
        lines.push(
          `  - ${describeResourceItem(item)}：${item.from} → ${item.to}（${item.url ?? '无地址'}）`,
        );
      }
      if (data.resources.access_changes.length > 10) {
        lines.push(`  - … 另有 ${data.resources.access_changes.length - 10} 条`);
      }
    }
    if (data.resources.duplicate_snapshots.length > 0) {
      lines.push(
        `- 与既有文件摘要相同（${data.resources.duplicate_snapshots.length}，请确认不是重复收录）：`,
      );
      for (const item of data.resources.duplicate_snapshots.slice(0, 10)) {
        lines.push(
          `  - ${describeResourceItem(item)}：\`${item.sha256.slice(0, 16)}…\` 与 ${item.matches.join('、')} 相同`,
        );
      }
    }
    lines.push(
      `- 受影响课程 ${data.affected.courses.length} 门${data.affected.courses.length > 0 ? `：${sample(data.affected.courses, 12)}` : ''}；受影响来源 ${data.affected.sources.length} 个${data.affected.sources.length > 0 ? `：${sample(data.affected.sources, 8)}` : ''}。`,
    );
  }
  lines.push('');

  lines.push('### 改动范围', '');
  for (const key of Object.keys(FILE_GROUP_LABELS)) {
    const paths = groups[key];
    if (!paths || paths.length === 0) continue;
    lines.push(`- ${FILE_GROUP_LABELS[key]}：${paths.length} 个文件（${sample(paths, 6)}）`);
  }
  return lines.join('\n');
}

export function parseArgs(argv) {
  const options = {
    base: null,
    head: null,
    format: 'markdown',
    bulkThreshold: DEFAULT_BULK_THRESHOLD,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = argv[index + 1];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    if (!value || value.startsWith('--')) throw new Error(`参数 ${arg} 需要取值`);
    if (arg === '--base') options.base = value;
    else if (arg === '--head') options.head = value;
    else if (arg === '--format') options.format = value;
    else if (arg === '--bulk-threshold') options.bulkThreshold = Number(value);
    else throw new Error(`未知参数：${arg}`);
    index += 1;
  }
  if (!['markdown', 'json'].includes(options.format))
    throw new Error('--format 只能是 markdown 或 json');
  if (!Number.isSafeInteger(options.bulkThreshold) || options.bulkThreshold < 1) {
    throw new Error('--bulk-threshold 必须是正整数');
  }
  return options;
}

const USAGE = `用法：node scripts/pr-summary.mjs [--base <rev>] [--head <rev>] [--format markdown|json] [--bulk-threshold <n>]

  --base            PR 的 base 提交（默认取 HEAD^1，即合并提交的第一个父提交）
  --head            PR 的 head 提交（默认取 HEAD^2）
  --format          markdown（默认）或 json
  --bulk-threshold  判定批量归属 / 访问要求变化的条目数阈值（默认 ${DEFAULT_BULK_THRESHOLD}）

只读运行：不评论、不贴标签、不改检查状态。风险判断仍由作者与维护者负责。`;

export function buildSummary({
  base,
  head,
  reader,
  bulkThreshold = DEFAULT_BULK_THRESHOLD,
  context = {},
}) {
  const changes = reader.listChanges(base, head);
  const data = summarizeDataChanges({ base, head, reader });
  const risk = detectRiskSignals({ base, head, changes, data, reader, bulkThreshold });
  const declared = readDeclaredRisk(context);
  const groups = groupChangedFiles(changes);
  const summary = { base, head, changes, data, risk, declared, groups };
  summary.markdown = renderMarkdown(summary);
  return summary;
}

function parseLabels(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.filter((item) => typeof item === 'string');
  } catch {
    // 不是 JSON 时按逗号分隔处理。
  }
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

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

  const reader = createGitReader();
  let { base, head } = options;
  if (!base || !head) {
    const parents = reader.parents();
    if (parents.length < 2) {
      console.error('当前提交不是合并提交，请用 --base 与 --head 指定要比较的两个提交。');
      process.exitCode = 2;
      return;
    }
    base = base ?? parents[0];
    head = head ?? parents[1];
  }

  let summary;
  try {
    summary = buildSummary({
      base,
      head,
      reader,
      bulkThreshold: options.bulkThreshold,
      context: { body: process.env.PR_BODY ?? '', labels: parseLabels(process.env.PR_LABELS) },
    });
  } catch (error) {
    console.error(`无法生成 PR 摘要：${error?.message ?? error}`);
    process.exitCode = 1;
    return;
  }

  const output =
    options.format === 'json' ? `${JSON.stringify(summary, null, 2)}\n` : `${summary.markdown}\n`;
  process.stdout.write(output);
  if (options.format === 'markdown' && process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.markdown}\n`, 'utf8');
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(process.argv[1]).href : null;
const isDirectRun =
  invokedPath !== null &&
  (invokedPath === import.meta.url ||
    (process.platform === 'win32' && invokedPath.toLowerCase() === import.meta.url.toLowerCase()));
if (isDirectRun) await main();

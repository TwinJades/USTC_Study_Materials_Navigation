// 来源文件变化的分级、改名识别与聚合。纯函数：不做网络请求，也不读写文件。
//
// 目的：上游仓库的一次提交常带出大量与资料无关的变化（README、样式、Logo、测试），
// 单列几百个文件会让维护者看不到真正需要核验的部分。本模块把一次树差异整理为：
//   - 分级条目：紧急（已收录资料引用的文件被删除或移动）/ 高（新增疑似资料）/
//     中（已收录文件内容变化，或引用目录内文件被删除）/ 低（维护性变化）；
//   - 疑似改名：删除与新增文件的 SHA 相同；一对一记为改名，一对多、多对一或多对多
//     只标为「需人工复核」，不替维护者下结论；
//   - 按目录聚合的摘要，以及完整的原始文件清单（由调用方放进折叠区）。
//
// 约束：这里只描述变化，不改变任何文件基线，也不把新路径写回正式索引。

export const CHANGE_TIERS = ['urgent', 'high', 'medium', 'low'];

export const CHANGE_TIER_LABELS = {
  urgent: '紧急',
  high: '高',
  medium: '中',
  low: '低',
};

export const CHANGE_TIER_TITLES = {
  urgent: '已收录资料引用的文件被删除或移动',
  high: '新增试卷、答案、作业或课程目录',
  medium: '已收录资料文件内容变化，或引用目录内的文件被删除',
  low: 'README、样式、Logo、测试等维护性变化',
};

export const CHANGE_KIND_LABELS = {
  added: '新增',
  modified: '修改',
  removed: '删除',
  renamed: '疑似改名',
};

// 维护性路径：与课程资料无关的仓库基础设施。
const MAINTENANCE_SEGMENTS = new Set([
  '.github',
  '.git',
  '.vscode',
  '.idea',
  '.circleci',
  '.husky',
  'node_modules',
  'vendor',
  'bower_components',
  'test',
  'tests',
  '__tests__',
  'spec',
  'specs',
  'coverage',
  'dist',
  'build',
  'out',
  'target',
  'tmp',
  'temp',
  'ci',
  '__pycache__',
  '.ipynb_checkpoints',
]);

const MAINTENANCE_BASENAMES =
  /^(?:readme|license|licence|changelog|contributing|code_of_conduct|codeowners|authors|notice|makefile|dockerfile|jenkinsfile|procfile|cmakelists\.txt|requirements.*|setup\.(?:py|cfg)|package(?:-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|composer\.(?:json|lock)|go\.(?:mod|sum)|cargo\.(?:toml|lock)|pyproject\.toml|pom\.xml|build\.gradle.*|\.gitignore|\.gitattributes|\.gitmodules|\.editorconfig|\.prettierrc.*|\.eslintrc.*|\.eslintignore|\.nvmrc|\.nojekyll|cname|robots\.txt|sitemap.*|favicon\..*|thumbs\.db|\.ds_store)$/i;

const MAINTENANCE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.svg',
  '.ico',
  '.webp',
  '.bmp',
  '.tiff',
  '.mp4',
  '.mov',
  '.mp3',
  '.wav',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.css',
  '.scss',
  '.sass',
  '.less',
  '.styl',
  '.map',
  '.yml',
  '.yaml',
  '.toml',
  '.ini',
  '.cfg',
  '.conf',
  '.lock',
  '.log',
  '.bak',
  '.tmp',
  '.swp',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.o',
  '.a',
  '.class',
  '.jar',
  '.war',
  '.bin',
  '.db',
  '.sqlite',
  '.sh',
  '.bat',
  '.cmd',
  '.ps1',
  '.gradle',
  '.mk',
  '.cmake',
]);

// 讲义、试卷、作业、代码与压缩包等可能是资料的文件类型。
const MATERIAL_EXTENSIONS = new Set([
  '.pdf',
  '.doc',
  '.docx',
  '.ppt',
  '.pptx',
  '.xls',
  '.xlsx',
  '.odt',
  '.ods',
  '.odp',
  '.rtf',
  '.txt',
  '.md',
  '.tex',
  '.bib',
  '.zip',
  '.rar',
  '.7z',
  '.tar',
  '.gz',
  '.tgz',
  '.bz2',
  '.xz',
  '.epub',
  '.ipynb',
  '.py',
  '.c',
  '.cc',
  '.cpp',
  '.cxx',
  '.h',
  '.hpp',
  '.hh',
  '.java',
  '.m',
  '.r',
  '.jl',
  '.sql',
  '.csv',
  '.tsv',
]);

const ROOT_DIRECTORY_LABEL = '（仓库根目录）';

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function directoryOf(path) {
  const index = path.lastIndexOf('/');
  return index === -1 ? '' : path.slice(0, index);
}

function extensionOf(path) {
  const base = path.slice(path.lastIndexOf('/') + 1);
  const index = base.lastIndexOf('.');
  return index <= 0 ? '' : base.slice(index).toLowerCase();
}

export function isMaintenancePath(path) {
  const segments = path.split('/');
  for (let index = 0; index < segments.length - 1; index += 1) {
    if (MAINTENANCE_SEGMENTS.has(segments[index].toLowerCase())) return true;
  }
  const base = segments[segments.length - 1];
  if (MAINTENANCE_BASENAMES.test(base)) return true;
  const extension = extensionOf(base);
  if (extension && MAINTENANCE_BASENAMES.test(base.slice(0, -extension.length))) return true;
  return MAINTENANCE_EXTENSIONS.has(extension);
}

export function isMaterialPath(path) {
  return MATERIAL_EXTENSIONS.has(extensionOf(path)) && !isMaintenancePath(path);
}

function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function repositoryKey({ owner, repo, branch }) {
  return `${String(owner).toLowerCase()}/${String(repo).toLowerCase()}@${branch}`;
}

/**
 * 把一个原站地址解析为某个已登记仓库分支下的文件或目录路径。
 * 只认 github.com 的 blob / tree / raw 与 raw.githubusercontent.com；分支按登记值逐段匹配，
 * 因此分支名含斜杠时也不会把路径切错。无法确认时返回 null。
 */
export function parseGithubLocation(url, { owner, repo, branch }) {
  if (typeof url !== 'string' || !url.includes('github')) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split('/').filter(Boolean).map(decodeSegment);
  const matchesRepo =
    segments[0]?.toLowerCase() === String(owner).toLowerCase() &&
    segments[1]?.toLowerCase() === String(repo).toLowerCase();
  if (!matchesRepo) return null;

  let tail;
  let directory = false;
  if (host === 'github.com') {
    const marker = segments[2];
    if (marker !== 'blob' && marker !== 'tree' && marker !== 'raw') return null;
    directory = marker === 'tree';
    tail = segments.slice(3);
  } else if (host === 'raw.githubusercontent.com') {
    tail = segments.slice(2);
  } else {
    return null;
  }

  const branchSegments = String(branch).split('/');
  if (tail.length < branchSegments.length) return null;
  for (let index = 0; index < branchSegments.length; index += 1) {
    if (tail[index] !== branchSegments[index]) return null;
  }
  const path = tail.slice(branchSegments.length).join('/');
  if (!path) return directory ? { kind: 'directory', path: '' } : null;
  return { kind: directory ? 'directory' : 'file', path };
}

/**
 * 正式索引对各仓库分支的引用：文件级引用按路径精确匹配，目录级引用按前缀匹配。
 * 只读取资料条目的入口地址，不访问网络。
 */
export function buildReferenceIndex(resources = [], sources = []) {
  const descriptors = new Map();
  for (const source of sources) {
    const github = source?.github;
    if (!github) continue;
    const { owner, repo, branch } = github;
    if (
      typeof owner !== 'string' ||
      !owner ||
      typeof repo !== 'string' ||
      !repo ||
      typeof branch !== 'string' ||
      !branch
    ) {
      continue;
    }
    const key = repositoryKey(github);
    if (!descriptors.has(key)) {
      descriptors.set(key, { owner, repo, branch });
    }
  }

  const byRepository = new Map();
  for (const key of descriptors.keys()) {
    byRepository.set(key, { files: new Map(), directories: [] });
  }

  for (const resource of resources) {
    for (const location of resource?.locations ?? []) {
      for (const field of ['page_url', 'download_page', 'download_url']) {
        const value = location?.[field];
        if (typeof value !== 'string' || !value) continue;
        for (const [key, descriptor] of descriptors) {
          const parsed = parseGithubLocation(value, descriptor);
          if (!parsed) continue;
          const reference = {
            resource_id: typeof resource.id === 'string' ? resource.id : null,
            title: typeof resource.title === 'string' ? resource.title : '',
            course_codes: Array.isArray(resource.course_codes)
              ? resource.course_codes.filter((code) => typeof code === 'string')
              : [],
            field,
            url: value,
            source_id: typeof location.source_id === 'string' ? location.source_id : null,
          };
          const entry = byRepository.get(key);
          if (parsed.kind === 'file') {
            const list = entry.files.get(parsed.path) ?? [];
            list.push(reference);
            entry.files.set(parsed.path, list);
          } else {
            entry.directories.push({ path: parsed.path, reference });
          }
        }
      }
    }
  }

  return { descriptors, byRepository };
}

function referencesForPath(index, descriptor, path) {
  const direct = [];
  const viaDirectory = [];
  if (index && descriptor) {
    const entry = index.byRepository.get(repositoryKey(descriptor));
    if (entry) {
      direct.push(...(entry.files.get(path) ?? []));
      const directory = directoryOf(path);
      for (const { path: prefix, reference } of entry.directories) {
        const matches = prefix === '' ? directory === '' : path.startsWith(`${prefix}/`);
        if (matches) viaDirectory.push(reference);
      }
    }
  }
  return { direct, viaDirectory };
}

/**
 * 同一 SHA 既被删除又被新增：恰好一对一记为疑似改名；其余组合只标为需人工复核
 * （一对多为拆分，多对一为合并，多对多为重复副本）。
 */
export function detectRenames({ added = [], removed = [] } = {}) {
  const removedBySha = new Map();
  const addedBySha = new Map();
  for (const file of removed) {
    if (!removedBySha.has(file.sha)) removedBySha.set(file.sha, []);
    removedBySha.get(file.sha).push(file);
  }
  for (const file of added) {
    if (!addedBySha.has(file.sha)) addedBySha.set(file.sha, []);
    addedBySha.get(file.sha).push(file);
  }

  const renames = [];
  const ambiguous = [];
  for (const [sha, from] of removedBySha) {
    const to = addedBySha.get(sha);
    if (!to) continue;
    if (from.length === 1 && to.length === 1) {
      renames.push({ sha, from: from[0], to: to[0] });
      continue;
    }
    let kind = 'duplicate';
    if (to.length > from.length) kind = 'split';
    else if (from.length > to.length) kind = 'merge';
    ambiguous.push({ sha, from, to, kind });
  }
  renames.sort((a, b) => compareText(a.from.path, b.from.path));
  ambiguous.sort((a, b) => compareText(a.sha, b.sha));

  const paired = new Set();
  for (const rename of renames) {
    paired.add(rename.from.path);
    paired.add(rename.to.path);
  }
  return {
    renames,
    ambiguous,
    added: added.filter((file) => !paired.has(file.path)),
    removed: removed.filter((file) => !paired.has(file.path)),
  };
}

function summarizeRefs(references) {
  const seen = new Set();
  const courses = [];
  let resources = 0;
  for (const reference of references) {
    const key = reference.resource_id ?? `${reference.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    resources += 1;
    for (const code of reference.course_codes) {
      if (!courses.includes(code)) courses.push(code);
    }
  }
  return { resources, courses: courses.sort(compareText) };
}

function tierFor(kind, { direct, viaDirectory, material }) {
  if (kind === 'removed' || kind === 'renamed') {
    if (direct.length > 0) return 'urgent';
    if (viaDirectory.length > 0) return 'medium';
    return 'low';
  }
  if (kind === 'modified') return direct.length > 0 ? 'medium' : 'low';
  return material ? 'high' : 'low';
}

function groupByDirectory(entries) {
  const groups = new Map();
  for (const entry of entries) {
    let group = groups.get(entry.directory);
    if (!group) {
      group = { directory: entry.directory, total: 0, kinds: {}, tiers: {}, extensions: {} };
      groups.set(entry.directory, group);
    }
    group.total += 1;
    group.kinds[entry.kind] = (group.kinds[entry.kind] ?? 0) + 1;
    group.tiers[entry.tier] = (group.tiers[entry.tier] ?? 0) + 1;
    const extension = entry.extension || '（无扩展名）';
    group.extensions[extension] = (group.extensions[extension] ?? 0) + 1;
  }
  return [...groups.values()].sort(
    (a, b) => b.total - a.total || compareText(a.directory, b.directory),
  );
}

/**
 * 把一次树差异整理为分级条目。
 * @param {object} options
 * @param {object} options.diff diffFiles 的结果（added / modified / removed）
 * @param {Array} [options.previousFiles] 旧基线的完整文件列表（用于判断新目录）
 * @param {object} [options.descriptor] { owner, repo, branch }
 * @param {object} [options.references] buildReferenceIndex 的结果
 */
export function analyzeSourceChanges({
  diff,
  previousFiles = [],
  descriptor = null,
  references = null,
} = {}) {
  const added = diff?.added ?? [];
  const modified = diff?.modified ?? [];
  const removed = diff?.removed ?? [];
  const renameView = detectRenames({ added, removed });

  const previousDirectories = new Set(previousFiles.map((file) => directoryOf(file.path)));
  const entries = [];

  const push = (kind, file, extra = {}) => {
    const path = kind === 'renamed' ? extra.previous_path : file.path;
    const { direct, viaDirectory } = referencesForPath(references, descriptor, path);
    const material = isMaterialPath(file.path);
    const directory = directoryOf(file.path);
    entries.push({
      kind,
      tier: tierFor(kind, { direct, viaDirectory, material }),
      path: file.path,
      sha: file.sha,
      type: file.type ?? 'blob',
      previous_sha: extra.previous_sha ?? null,
      previous_path: extra.previous_path ?? null,
      directory,
      extension: extensionOf(file.path),
      material,
      new_directory: kind === 'added' && !previousDirectories.has(directory),
      direct_references: direct,
      directory_references: viaDirectory,
      impact: summarizeRefs(direct.length > 0 ? direct : viaDirectory),
    });
  };

  for (const file of renameView.added) push('added', file);
  for (const file of modified) push('modified', file, { previous_sha: file.previous_sha ?? null });
  for (const file of renameView.removed) push('removed', file);
  for (const rename of renameView.renames) {
    push('renamed', rename.to, { previous_path: rename.from.path, previous_sha: rename.sha });
  }

  const order = { urgent: 0, high: 1, medium: 2, low: 3 };
  entries.sort(
    (a, b) =>
      order[a.tier] - order[b.tier] ||
      compareText(a.directory, b.directory) ||
      compareText(a.path, b.path),
  );

  const tiers = { urgent: 0, high: 0, medium: 0, low: 0 };
  for (const entry of entries) tiers[entry.tier] += 1;

  return {
    entries,
    renames: renameView.renames,
    ambiguous: renameView.ambiguous,
    counts: {
      raw: { added: added.length, modified: modified.length, removed: removed.length },
      tiers,
      renames: renameView.renames.length,
      ambiguous: renameView.ambiguous.length,
    },
    groups: groupByDirectory(entries),
  };
}

function directoryLabel(directory) {
  return directory === '' ? ROOT_DIRECTORY_LABEL : `\`${directory}/\``;
}

function describeGroup(group) {
  const kinds = Object.keys(CHANGE_KIND_LABELS)
    .filter((kind) => group.kinds[kind])
    .map((kind) => `${CHANGE_KIND_LABELS[kind]} ${group.kinds[kind]}`);
  const extensions = Object.entries(group.extensions)
    .sort((a, b) => b[1] - a[1] || compareText(a[0], b[0]))
    .slice(0, 4)
    .map(([extension, count]) => `${extension} ${count}`);
  return `${directoryLabel(group.directory)}：${kinds.join('、')}${
    extensions.length > 0 ? `（${extensions.join('，')}）` : ''
  }`;
}

function describeEntry(entry, fileUrl) {
  const sha = entry.sha.slice(0, 12);
  const target = `[\`${entry.path}\`](${fileUrl(entry.path)}) \`${sha}\``;
  const line =
    entry.kind === 'renamed'
      ? `- [\`${entry.previous_path}\`](${fileUrl(entry.previous_path)}) → ${target}`
      : `- ${target}`;
  if (entry.impact.resources === 0) return line;
  const courses = entry.impact.courses.length > 0 ? entry.impact.courses.join('、') : '未登记课号';
  return `${line}：影响 ${entry.impact.resources} 条资料（${courses}）`;
}

function packLines(lines, budget) {
  const packed = [];
  let buffer = [];
  let size = 0;
  for (const line of lines) {
    const pieces = [];
    if (line.length > budget) {
      for (let start = 0; start < line.length; start += budget) {
        pieces.push(line.slice(start, start + budget));
      }
    } else {
      pieces.push(line);
    }
    for (const piece of pieces) {
      const next = size === 0 ? piece.length : size + 1 + piece.length;
      if (buffer.length > 0 && next > budget) {
        packed.push(buffer);
        buffer = [];
        size = 0;
      }
      buffer.push(piece);
      size = size === 0 ? piece.length : size + 1 + piece.length;
    }
  }
  if (buffer.length > 0) packed.push(buffer);
  return packed;
}

/**
 * 生成一条来源变化的 Markdown 报告块。每块尽量自洽（折叠区不跨块），
 * 调用方按块拼接到评论上限以内；只有在单块超限时才会拆行。
 */
export function buildSourceChangeBlocks(result, { nowIso, fileUrl, maxBlockChars = 24_000 } = {}) {
  const changes = result.changes;
  if (!changes) return [String(result.report ?? '')];
  const url =
    fileUrl ??
    ((path) => `https://github.com/${result.owner}/${result.repo}/blob/${result.branch}/${path}`);
  const { counts } = changes;
  const head = [
    `### ${result.name || result.source_id}（${result.owner}/${result.repo}@${result.branch}）`,
    '',
    `- 来源 ID：\`${result.source_id}\``,
    `- 旧 head：\`${result.previous_head ?? '（首次基线）'}\``,
    `- 新 head：\`${result.head_sha}\``,
    `- 变化：新增 ${counts.raw.added} / 修改 ${counts.raw.modified} / 删除 ${counts.raw.removed}`,
    `- 分级：${CHANGE_TIERS.map((tier) => `${CHANGE_TIER_LABELS[tier]} ${counts.tiers[tier]}`).join(' / ')}`,
    `- 发现时间：${nowIso ?? new Date().toISOString()}`,
  ];
  if (counts.renames > 0 || counts.ambiguous > 0) {
    const parts = [];
    if (counts.renames > 0) parts.push(`疑似改名 ${counts.renames}`);
    if (counts.ambiguous > 0) parts.push(`需人工复核的同内容变化 ${counts.ambiguous} 组`);
    head.push(`- 路径变化：${parts.join('，')}`);
  }
  if (result.workflow_url) head.push(`- 工作流：${result.workflow_url}`);
  head.push('', '以下仅为文件变化，尚未核验课程、年份或授权。');
  const blocks = [head.join('\n')];

  for (const tier of CHANGE_TIERS) {
    const entries = changes.entries.filter((entry) => entry.tier === tier);
    if (entries.length === 0) continue;
    const lines = [
      `#### ${CHANGE_TIER_LABELS[tier]}：${CHANGE_TIER_TITLES[tier]}（${entries.length}）`,
      '',
    ];
    if (tier === 'urgent' || tier === 'medium') {
      const shown = entries.slice(0, 50);
      for (const entry of shown) lines.push(describeEntry(entry, url));
      if (entries.length > shown.length)
        lines.push(`- … 另有 ${entries.length - shown.length} 项见完整清单`);
    } else {
      const groups = groupByDirectory(entries);
      const shown = groups.slice(0, 40);
      for (const group of shown) lines.push(`- ${describeGroup(group)}`);
      if (groups.length > shown.length) {
        lines.push(`- … 另有 ${groups.length - shown.length} 个目录见完整清单`);
      }
    }
    blocks.push(lines.join('\n'));
  }

  if (changes.ambiguous.length > 0) {
    const lines = ['#### 需人工复核：同一内容出现在多个路径', ''];
    for (const group of changes.ambiguous.slice(0, 20)) {
      const label = { split: '疑似拆分', merge: '疑似合并', duplicate: '疑似重复副本' }[group.kind];
      lines.push(
        `- ${label}（\`${group.sha.slice(0, 12)}\`）：删除 ${group.from
          .map((file) => `\`${file.path}\``)
          .join('、')}；新增 ${group.to.map((file) => `\`${file.path}\``).join('、')}`,
      );
    }
    blocks.push(lines.join('\n'));
  }

  const rawSections = [
    ['added', changes.entries.filter((entry) => entry.kind === 'added')],
    ['modified', changes.entries.filter((entry) => entry.kind === 'modified')],
    ['removed', changes.entries.filter((entry) => entry.kind === 'removed')],
    ['renamed', changes.entries.filter((entry) => entry.kind === 'renamed')],
  ];
  for (const [kind, list] of rawSections) {
    if (list.length === 0) continue;
    const lines = list.map((entry) => describeEntry(entry, url));
    for (const part of packLines(lines, maxBlockChars - 200)) {
      blocks.push(
        [
          '<details>',
          `<summary>完整原始文件清单 · ${CHANGE_KIND_LABELS[kind]}（${list.length}）</summary>`,
          '',
          ...part,
          '',
          '</details>',
        ].join('\n'),
      );
    }
  }
  return blocks;
}

/** 按块拼接，保证每条不超过 budget；单块超限时按行拆分。 */
export function chunkBlocks(blocks, budget) {
  if (!Number.isInteger(budget) || budget < 100) throw new TypeError('budget is too small');
  const chunks = [];
  let buffer = '';
  for (const block of blocks) {
    const candidate = buffer ? `${buffer}\n\n${block}` : block;
    if (candidate.length <= budget) {
      buffer = candidate;
      continue;
    }
    if (buffer) {
      chunks.push(buffer);
      buffer = '';
    }
    if (block.length <= budget) {
      buffer = block;
      continue;
    }
    for (const part of packLines(String(block).split('\n'), budget)) chunks.push(part.join('\n'));
  }
  if (buffer) chunks.push(buffer);
  return chunks;
}

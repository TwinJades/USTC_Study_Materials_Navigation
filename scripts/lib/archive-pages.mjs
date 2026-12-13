/**
 * 来源、检索记录与致谢的拆分渲染（#17 / #36）。
 *
 * - renderDocs：docs/sources-and-search.md 的总目录，只保留概览、重点来源与分片索引。
 * - renderSourcesHtml：dist/sources.html 的轻量页面，沿用现有导航、模式、公告与统计标记，
 *   提供来源查找与排序、重点来源 / 其他引用来源 / 未引用来源，以及按来源、课号、日期、结果
 *   检索的档案入口；检索记录正文不内嵌，由 archive.mjs 按需读取分片。
 * - archiveFiles：按需数据（dist/data/archive/）与文档分片（docs/archive/）。
 *
 * 检索记录的逐条正文在仓库内以 data/research-log.jsonl 为准，文档分片与站点分片各保存一份
 * 便于阅读与按需读取的副本；每条记录在任一分片集合中只出现一次。输出不含构建时间戳，排序稳定。
 */
import {
  RESEARCH_CHANNELS,
  RESEARCH_OUTCOME_LABELS,
  RESEARCH_OUTCOMES,
  SOURCE_KIND_LABELS,
} from './data.mjs';
import {
  HEALTH_METHOD_NOTE,
  healthCountsText,
  healthEvidenceNotes,
  healthScopeText,
} from './link-coverage.mjs';
import { courseHref, safeExternalUrl } from '../../site/assets/search.mjs';
import {
  ARCHIVE_BASE,
  GENERAL_GROUP,
  codeGroup,
  normalizeCode,
  sortLogEntries,
} from '../../site/assets/archive-shared.mjs';

// data.mjs 只导出 RESEARCH_CHANNELS（ID）；渠道中文名仅用于可读报告。
const CHANNEL_LABELS = {
  github: 'GitHub',
  icourse: '评课社区',
  web: '公开网页',
  catalog: '官方开课目录',
};

/** 这些结果的记录不进正式资料，页面与索引单列为「待复核与未收录」。 */
const EXCLUDED_OUTCOMES = new Set(['blocked', 'candidate', 'duplicate', 'tool', 'stub']);

/** 引用达到该处数的来源列为重点来源，其余已引用来源收拢为紧凑名单。 */
const KEY_SOURCE_MIN_USAGE = 20;

const ARCHIVE_DOCS_PATH = 'docs/sources-and-search.md';
const ARCHIVE_DOCS_URL = `https://github.com/TwinJades/USTC_Study_Materials_Navigation/blob/main/${ARCHIVE_DOCS_PATH}`;
const RAW_LOG_PATH = 'data/research-log.jsonl';
const GENERATED_NOTE = '本文件由 `npm run build` 生成，勿直接编辑。';

/* ------------------------------ 小工具 ------------------------------ */

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function num(value) {
  return count(value).toLocaleString('zh-CN');
}

function oneLine(value) {
  return String(value ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function md(value) {
  return oneLine(value).replace(/\|/g, '\\|');
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function htmlLink(url, label) {
  const safe = safeExternalUrl(url);
  if (!safe) return escapeHtml(label ?? url ?? '');
  return `<a href="${escapeHtml(safe)}" rel="noopener noreferrer nofollow">${escapeHtml(label ?? safe)}</a>`;
}

function formatBeijingTime(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    return String(value ?? '');
  }
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    dateStyle: 'short',
    timeStyle: 'medium',
  }).format(new Date(value));
}

function kindLabel(kind) {
  return SOURCE_KIND_LABELS[kind] ?? kind ?? '未登记';
}

function outcomeLabel(outcome) {
  return RESEARCH_OUTCOME_LABELS[outcome] ?? outcome ?? '结果未记录';
}

function channelLabel(channel) {
  return CHANNEL_LABELS[channel] ?? channel ?? '渠道未记录';
}

function bump(bucket, key) {
  if (typeof key === 'string' && key) bucket[key] = (bucket[key] ?? 0) + 1;
}

/** 计数对象按键名排序，保证输出稳定。 */
function sortedCounts(bucket) {
  return Object.fromEntries(
    Object.keys(bucket)
      .sort()
      .map((key) => [key, bucket[key]]),
  );
}

function compareNames(a, b) {
  return String(a ?? '').localeCompare(String(b ?? ''), 'zh-Hans-CN');
}

/** 资料最近核验日期：取全部资料 verified_at 的最大值（ISO 日期串，缺失为 null）。 */
function latestVerified(report) {
  if (typeof report?.latestVerifiedAt === 'string' && report.latestVerifiedAt) {
    return report.latestVerifiedAt;
  }
  let latest = null;
  for (const resource of report?.dataset?.resources ?? []) {
    const value = resource?.verified_at;
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/u.test(value)) continue;
    if (latest === null || value > latest) latest = value;
  }
  return latest;
}

/* ------------------------------ 报告整理 ------------------------------ */

/**
 * 取回全部检索记录。正式构建的 report.dataset.researchLog 即完整日志；
 * 只带分组列表的精简报告（测试夹具）按 ID 去重合并，同样不丢记录。
 */
function collectLog(report) {
  const raw = report?.dataset?.researchLog;
  if (Array.isArray(raw)) return sortLogEntries(raw.filter(isRecord));
  const seen = new Set();
  const entries = [];
  const add = (entry) => {
    if (!isRecord(entry)) return;
    const key = typeof entry.id === 'string' && entry.id ? entry.id : JSON.stringify(entry);
    if (seen.has(key)) return;
    seen.add(key);
    entries.push(entry);
  };
  for (const entry of report?.generalLogs ?? []) add(entry);
  for (const course of report?.courseLogs ?? [])
    for (const entry of course?.entries ?? []) add(entry);
  for (const entry of report?.unmappedLogs ?? []) add(entry);
  for (const entry of report?.blocked ?? []) add(entry);
  return sortLogEntries(entries);
}

/** 课号 → 课名；优先正式课程清单，再补充只出现在覆盖清单或检索记录里的课号。 */
function courseNames(report) {
  const names = new Map();
  for (const course of report?.dataset?.courses ?? []) {
    if (typeof course?.code === 'string' && course.code) names.set(course.code, course.name ?? '');
  }
  for (const course of [...(report?.coverage ?? []), ...(report?.courseLogs ?? [])]) {
    if (typeof course?.code === 'string' && course.code && !names.has(course.code)) {
      names.set(course.code, course.name ?? '');
    }
  }
  return names;
}

export function buildArchive(report) {
  const log = collectLog(report);
  const names = courseNames(report);
  const shards = new Map();
  const byOutcome = {};
  const byChannel = {};
  const byDate = {};
  const courseCodes = new Set();
  const sourceCounts = new Map();
  let excluded = 0;

  for (const entry of log) {
    const codes = (entry.course_codes ?? []).filter(
      (code) => typeof code === 'string' && code && names.has(code),
    );
    // 每条记录只归入一个分片：按首个已登记课号的分组；跨组课号记入 other_codes 供检索。
    const group = codes.length > 0 ? codeGroup(codes[0]) : GENERAL_GROUP;
    let shard = shards.get(group);
    if (!shard) {
      shard = {
        group,
        file: 'logs/' + group + '.json',
        entries: [],
        dates: {},
        sources: {},
        outcomes: {},
        otherCodes: new Set(),
      };
      shards.set(group, shard);
    }
    shard.entries.push(entry);
    bump(shard.outcomes, entry.outcome);
    bump(shard.dates, entry.date);
    bump(byOutcome, entry.outcome);
    bump(byChannel, entry.channel);
    bump(byDate, entry.date);
    for (const id of entry.source_ids ?? []) {
      if (typeof id !== 'string' || !id) continue;
      bump(shard.sources, id);
      sourceCounts.set(id, (sourceCounts.get(id) ?? 0) + 1);
    }
    for (const code of codes) {
      courseCodes.add(code);
      if (codeGroup(code) !== group) shard.otherCodes.add(normalizeCode(code));
    }
    if (EXCLUDED_OUTCOMES.has(entry.outcome)) excluded += 1;
  }

  const sources = (report?.sources ?? []).map((source) => ({
    ...source,
    usage: count(source?.usage),
    logs: sourceCounts.get(source?.id) ?? 0,
  }));
  sources.sort((a, b) => b.usage - a.usage || b.logs - a.logs || compareNames(a.name, b.name));

  const sourceName = new Map(sources.map((source) => [source.id, source.name ?? source.id]));
  const manifestSources = [...sourceCounts.entries()]
    .map(([id, entries]) => ({ id, name: sourceName.get(id) ?? id, count: entries }))
    .sort((a, b) => b.count - a.count || compareNames(a.name, b.name));

  const shardList = [...shards.values()].sort((a, b) => (a.group < b.group ? -1 : 1));
  const manifest = {
    schema_version: 1,
    totals: {
      entries: log.length,
      courses: courseCodes.size,
      sources: sourceCounts.size,
      shards: shardList.length,
    },
    labels: { channels: CHANNEL_LABELS, outcomes: RESEARCH_OUTCOME_LABELS },
    outcomes: sortedCounts(byOutcome),
    channels: sortedCounts(byChannel),
    dates: Object.keys(byDate).sort().reverse(),
    sources: manifestSources,
    shards: shardList.map((shard) => ({
      file: shard.file,
      group: shard.group,
      entries: shard.entries.length,
      dates: sortedCounts(shard.dates),
      sources: sortedCounts(shard.sources),
      outcomes: sortedCounts(shard.outcomes),
      other_codes: [...shard.otherCodes].sort(),
    })),
  };

  const coverage = new Map();
  for (const course of report?.coverage ?? []) {
    if (typeof course?.code !== 'string' || !course.code) continue;
    const group = codeGroup(course.code);
    if (!coverage.has(group)) coverage.set(group, { group, courses: [], resources: 0 });
    const bucket = coverage.get(group);
    bucket.courses.push(course);
    for (const type of course.lines ?? []) bucket.resources += (type.lines ?? []).length;
  }
  const coverageGroups = [...coverage.values()].sort((a, b) => (a.group < b.group ? -1 : 1));

  return {
    log,
    shards: shardList,
    manifest,
    sources,
    tiers: {
      key: sources.filter((source) => source.usage >= KEY_SOURCE_MIN_USAGE),
      rest: sources.filter((source) => source.usage > 0 && source.usage < KEY_SOURCE_MIN_USAGE),
      unused: sources.filter((source) => source.usage === 0),
    },
    coverage: coverageGroups,
    byOutcome,
    byChannel,
    byDate,
    courseCodes,
    excluded,
    latestVerified: latestVerified(report),
  };
}

/** 单条检索记录的 Markdown 行（文档分片与旧版总目录同格式）。 */
function logEntryLines(entry) {
  const lines = [];
  const url = entry.url ? `<${entry.url}>` : '（未记录 URL）';
  lines.push(
    `- ${md(entry.date ?? '日期未记录')} · ${md(channelLabel(entry.channel))} · ${md(outcomeLabel(entry.outcome))} · ${md(url)}`,
  );
  if (entry.query) lines.push(`  - 查询：${md(entry.query)}`);
  if (entry.checked_scope) lines.push(`  - 检查范围：${md(entry.checked_scope)}`);
  if (entry.notes) lines.push(`  - 说明：${md(entry.notes)}`);
  if (Array.isArray(entry.source_ids) && entry.source_ids.length > 0) {
    lines.push(`  - 来源 ID：${md(entry.source_ids.join('、'))}`);
  }
  if (Array.isArray(entry.course_codes) && entry.course_codes.length > 0) {
    lines.push(`  - 课程代码：${md(entry.course_codes.join('、'))}`);
  }
  return lines;
}

/* ------------------------------ Markdown ------------------------------ */

function healthLines(report) {
  const lines = [];
  if (report?.checkedAt) {
    lines.push(`- 最近检查：${report.checkedAt}`);
    lines.push(`- 巡检范围：${healthScopeText(report.health)}。`);
    lines.push(`- 巡检结果：${healthCountsText(report.health)}。`);
    for (const note of healthEvidenceNotes(report.health)) lines.push(`- ${note}`);
    lines.push(`- 说明：${HEALTH_METHOD_NOTE}`);
  } else {
    lines.push('- 本次离线构建未包含巡检快照，定时巡检结果随站点发布更新。');
  }
  return lines;
}

function renderSourcesShard(archive) {
  const lines = [
    '# 资料来源与致谢',
    '',
    `> ${GENERATED_NOTE}完整目录见 [来源、检索记录与致谢](../sources-and-search.md)。`,
    '',
    '以下列出本站收录的公开来源，所有资料均跳转至原始页面，版权与授权以原站为准；评课社区部分附件需登录后在原帖获取。',
    '',
  ];
  for (const source of archive.sources) {
    lines.push(`## ${oneLine(source.name)}`, '');
    lines.push(`- 类型：${kindLabel(source.kind)}`);
    lines.push(`- 地址：${source.url ? `<${source.url}>` : '（未登记）'}`);
    if (source.maintainer) lines.push(`- 维护者：${md(source.maintainer)}`);
    if (source.github) {
      lines.push(
        `- GitHub：${md(source.github.owner)}/${md(source.github.repo)}（分支 ${md(source.github.branch)}）`,
      );
    }
    if (source.notes) lines.push(`- 说明：${md(source.notes)}`);
    lines.push(`- 关联资料入口：${source.usage} 处`);
    lines.push(`- 检索记录：${source.logs} 条`);
    lines.push('');
  }
  if (archive.sources.length === 0) lines.push('（暂无来源。）', '');
  return `${lines.join('\n').trimEnd()}\n`;
}

function renderCoverageShard(bucket) {
  const lines = [
    `# 已收录课程与资料清单 · ${bucket.group}`,
    '',
    `> ${GENERATED_NOTE}完整目录见 [来源、检索记录与致谢](../../sources-and-search.md)。`,
    '',
    '年份按原件标注，仅明确到学年的记为「YYYY—YYYY 学年」；教材与参考书均链接权利方公开发布的完整 PDF。',
    '',
  ];
  for (const course of bucket.courses) {
    lines.push(`## ${course.code} ${oneLine(course.name)}`, '');
    const meta = [course.kind, ...(course.tags ?? [])].filter(Boolean).join(' · ');
    if (meta) lines.push(meta, '');
    for (const type of course.lines ?? []) {
      lines.push(`- **${type.label}**`);
      for (const line of type.lines ?? []) lines.push(`  - ${md(line)}`);
    }
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/** docs/archive/logs/<分组>.md：某一课号分组的逐条检索记录。 */
function renderLogsShard(shard) {
  const lines = [
    `# 检索记录 · ${shard.group}`,
    '',
    `> ${GENERATED_NOTE}完整目录见 [来源、检索记录与致谢](../../sources-and-search.md)。`,
    '',
    `本分片 ${num(shard.entries.length)} 条记录，按首个已登记课号的分组归入；跨组课号见各条记录的课程代码。`,
    `站点按需分片：\`dist/${ARCHIVE_BASE}${shard.file}\`；仓库原始记录：\`${RAW_LOG_PATH}\`。`,
    '',
  ];
  for (const entry of shard.entries) lines.push(...logEntryLines(entry));
  lines.push('');
  return `${lines.join('\n').trimEnd()}\n`;
}

function renderLogsIndex(archive) {
  const { manifest } = archive;
  const lines = [
    '# 检索记录索引',
    '',
    `> ${GENERATED_NOTE}完整目录见 [来源、检索记录与致谢](../sources-and-search.md)。`,
    '',
    `检索记录共 ${num(manifest.totals.entries)} 条，覆盖 ${num(manifest.totals.courses)} 门课程，涉及 ${num(manifest.totals.sources)} 个来源；其中待复核与未收录 ${num(archive.excluded)} 条。`,
    `逐条正文按课号前缀分片保存在 \`logs/\` 下，每条记录只出现在一个分片；仓库原始记录以 \`${RAW_LOG_PATH}\` 为准，站点按需分片为 \`dist/${ARCHIVE_BASE}logs/<分组>.json\`，可在来源页的「检索档案」按来源、课号、日期、结果或关键词检索。`,
    '',
  ];
  if (manifest.totals.entries === 0) {
    lines.push('（暂无检索记录。）', '');
    return `${lines.join('\n').trimEnd()}\n`;
  }
  const list = (title, entries) => {
    lines.push(`## ${title}`, '');
    for (const [label, value] of entries) lines.push(`- ${label}：${num(value)} 条`);
    lines.push('');
  };
  list(
    '按结果',
    RESEARCH_OUTCOMES.filter((outcome) => archive.byOutcome[outcome]).map((outcome) => [
      outcomeLabel(outcome),
      archive.byOutcome[outcome],
    ]),
  );
  list(
    '按渠道',
    RESEARCH_CHANNELS.filter((channel) => archive.byChannel[channel]).map((channel) => [
      channelLabel(channel),
      archive.byChannel[channel],
    ]),
  );
  list(
    '按日期',
    manifest.dates.map((date) => [date, archive.byDate[date]]),
  );
  list(
    '按课号分组',
    manifest.shards.map((shard) => [
      `[${shard.group}](logs/${shard.group}.md)（\`${shard.file}\`）`,
      shard.entries,
    ]),
  );
  return `${lines.join('\n').trimEnd()}\n`;
}

/** docs/sources-and-search.md：概览、重点来源与分片索引，不含逐条记录。 */
export function renderDocs(report, archive = buildArchive(report)) {
  const { manifest, tiers, coverage } = archive;
  const incomplete = report?.incomplete ?? [];
  const lines = [];
  lines.push('# 来源、检索记录与致谢', '');
  lines.push(
    `> ${GENERATED_NOTE}`,
    '> 本报告不适用代码的 MIT 许可；详见[许可范围与数据合作](../LICENSE)。',
    '',
    '本文件是总目录：全部来源、逐课资料清单与检索记录拆分到 [`archive/`](archive/) 下的分片，由同一次构建生成。',
    '',
  );

  lines.push('## 概览', '');
  lines.push(
    `- 课程：${count(report?.courseCount)} 门（已收录 ${count(report?.withResources)} 门，暂未收录 ${count(report?.withoutResources)} 门）。`,
  );
  lines.push(
    `- 资料：${count(report?.resources)} 条${archive.latestVerified ? `，最近核验于 ${archive.latestVerified}` : ''}（逐课清单见「已收录课程与资料清单」分片）。`,
  );
  lines.push(
    `- 来源：共 ${count(report?.sourceCount)} 个，其中 ${count(report?.usedSourceCount)} 个关联正式资料。`,
  );
  lines.push(
    `- 检索记录：${num(manifest.totals.entries)} 条，覆盖 ${num(manifest.totals.courses)} 门课程；其中待复核与未收录 ${num(archive.excluded)} 条。`,
  );
  if (incomplete.length === 0) {
    lines.push('- 检索覆盖：所有课程均已记录 GitHub、评课社区与公开网页三条检索路径的结果。');
  } else {
    lines.push(`- 待补检索：${incomplete.length} 门课程尚缺三路径检索记录。`);
    const sample = incomplete.slice(0, 20).join('、');
    lines.push(
      `  - 待补课程：${sample}${incomplete.length > 20 ? ` 等 ${incomplete.length} 门` : ''}。`,
    );
  }
  if (report?.checkedAt) {
    lines.push(`- 外链巡检：最近检查于 ${report.checkedAt}（详见「外链可用性巡检」）。`);
  } else {
    lines.push('- 外链巡检：本次离线构建未载入巡检快照。');
  }
  lines.push('');

  lines.push('## 重点来源', '');
  if (tiers.key.length === 0) {
    lines.push(`（暂无引用达到 ${KEY_SOURCE_MIN_USAGE} 处的来源。）`, '');
  } else {
    for (const source of tiers.key) {
      const where = source.url ? `（<${source.url}>）` : '';
      lines.push(
        `- ${md(source.name)}${where}：${kindLabel(source.kind)}，引用 ${source.usage} 处，检索记录 ${source.logs} 条`,
      );
    }
    lines.push('');
  }

  lines.push('## 分片索引', '');
  lines.push(
    `- [资料来源与致谢](archive/sources.md)：共 ${archive.sources.length} 个来源，其中 ${count(report?.usedSourceCount)} 个关联正式资料。`,
  );
  const coverageCourses = coverage.reduce((total, bucket) => total + bucket.courses.length, 0);
  lines.push(
    `- [已收录课程与资料清单](archive/coverage/)：${coverageCourses} 门课程，按课号前缀分为 ${coverage.length} 个分片。`,
  );
  lines.push(
    `- [检索记录索引](archive/logs.md)：${num(manifest.totals.entries)} 条记录，按结果、渠道、日期与课号分组统计，逐条正文在 \`archive/logs/\` 下。`,
  );
  lines.push('', '### 已收录课程分片', '');
  if (coverage.length === 0) {
    lines.push('（暂未收录课程资料。）', '');
  } else {
    for (const bucket of coverage) {
      lines.push(
        `- [${bucket.group}](archive/coverage/${bucket.group}.md)：${bucket.courses.length} 门课程`,
      );
    }
    lines.push('');
  }

  lines.push('## 外链可用性巡检', '');
  lines.push(...healthLines(report), '');

  return `${lines.join('\n').trimEnd()}\n`;
}

/* ------------------------------ sources.html ------------------------------ */

function sourceCard(source) {
  const meta = [
    `<span>类型：${escapeHtml(kindLabel(source.kind))}</span>`,
    source.maintainer ? `<span>维护者：${escapeHtml(source.maintainer)}</span>` : '',
    `<span>引用 ${source.usage} 处</span>`,
    `<span>检索记录 ${source.logs} 条</span>`,
  ]
    .filter(Boolean)
    .join('');
  const github = source.github
    ? `<p class="meta-line mode-detail">GitHub：${escapeHtml(source.github.owner)}/${escapeHtml(source.github.repo)}（分支 ${escapeHtml(source.github.branch)}）</p>`
    : '';
  const notes = source.notes
    ? `<p class="source-note mode-detail">${escapeHtml(oneLine(source.notes))}</p>`
    : '';
  return `            <li class="source-entry" data-source-item data-name="${escapeHtml(oneLine(source.name))}" data-usage="${source.usage}" data-logs="${source.logs}">
              <h4>${escapeHtml(source.name)}</h4>
              <p class="meta-line">${meta}</p>
              <p class="meta-line">${source.url ? htmlLink(source.url, source.url) : '（暂无地址）'}</p>
              ${github}
              ${notes}
              <button type="button" class="link-button" data-archive-source="${escapeHtml(source.id)}" hidden>查看检索记录</button>
            </li>`;
}

function sourceRow(source, { showNotes }) {
  const meta = [
    kindLabel(source.kind),
    source.maintainer ? `维护者：${source.maintainer}` : '',
    `引用 ${source.usage} 处`,
    `检索记录 ${source.logs} 条`,
  ]
    .filter(Boolean)
    .join(' · ');
  const name = source.url
    ? htmlLink(source.url, source.name)
    : `<span>${escapeHtml(source.name)}</span>`;
  const notes = source.notes
    ? `<span class="source-row-note${showNotes ? '' : ' mode-detail'}">${escapeHtml(oneLine(source.notes))}</span>`
    : '';
  return `            <li class="source-row" data-source-item data-name="${escapeHtml(oneLine(source.name))}" data-usage="${source.usage}" data-logs="${source.logs}">
              ${name}
              <span class="source-row-meta">${escapeHtml(meta)}</span>
              ${notes}
              <button type="button" class="link-button" data-archive-source="${escapeHtml(source.id)}" hidden>查看检索记录</button>
            </li>`;
}

function renderSourcesSection(archive) {
  const { tiers } = archive;
  const parts = [
    `      <section class="sources-section" aria-labelledby="sources-heading">
        <h2 id="sources-heading">资料来源</h2>
        <p>所有资料均跳转至原始页面，版权与授权以原站为准；评课社区部分附件需登录后在原帖获取。</p>
        <div class="source-tools" id="source-tools" hidden>
          <label for="source-query">查找来源</label>
          <input type="search" id="source-query" name="source-query" autocomplete="off" placeholder="名称、维护者或地址">
          <label for="source-sort">排序</label>
          <select id="source-sort" name="source-sort">
            <option value="usage">引用数</option>
            <option value="logs">检索记录数</option>
            <option value="name">名称</option>
          </select>
          <p class="source-count" id="source-count" role="status"></p>
        </div>
`,
  ];
  if (archive.sources.length === 0) parts.push('        <p>暂无来源。</p>\n');

  if (tiers.key.length > 0) {
    parts.push(`        <div class="source-group" data-source-group>
          <h3>重点来源</h3>
          <p class="source-tier-note">引用 ${KEY_SOURCE_MIN_USAGE} 处及以上的 ${tiers.key.length} 个来源。</p>
          <ul class="source-list" role="list" data-source-list>
`);
    for (const source of tiers.key) parts.push(sourceCard(source));
    parts.push('          </ul>\n        </div>\n');
  }
  if (tiers.rest.length > 0) {
    parts.push(`        <div class="source-group" data-source-group>
          <h3>其他引用来源</h3>
          <p class="source-tier-note">引用 1–${KEY_SOURCE_MIN_USAGE - 1} 处的 ${tiers.rest.length} 个来源。</p>
          <ul class="source-compact" role="list" data-source-list>
`);
    for (const source of tiers.rest) parts.push(sourceRow(source, { showNotes: false }));
    parts.push('          </ul>\n        </div>\n');
  }
  if (tiers.unused.length > 0) {
    parts.push(`        <details class="source-group log-details" data-source-group id="source-unused">
          <summary>暂未被资料引用的来源（${tiers.unused.length} 个，仅见于检索记录）</summary>
          <ul class="source-compact" role="list" data-source-list>
`);
    for (const source of tiers.unused) parts.push(sourceRow(source, { showNotes: true }));
    parts.push('          </ul>\n        </details>\n');
  }
  parts.push('      </section>\n');
  return parts.join('\n');
}

/** 已收录课程一览：每门课一行（课号、课名、资料条数），逐条明细留在课程详情页与文档分片。 */
function renderCoverageSection(archive) {
  const courses = archive.coverage.flatMap((bucket) => bucket.courses);
  const parts = [
    `      <section class="sources-section" aria-labelledby="coverage-heading">
        <h2 id="coverage-heading">已收录课程一览</h2>
`,
  ];
  if (courses.length === 0) {
    parts.push('        <p>暂未收录课程资料。</p>\n      </section>\n');
    return parts.join('\n');
  }
  parts.push(`        <details class="log-details" id="coverage">
          <summary>按课号查看已收录课程（${num(courses.length)} 门）</summary>
          <ul class="coverage-compact" role="list">
`);
  for (const course of courses) {
    const total = (course.lines ?? []).reduce((sum, group) => sum + (group.lines ?? []).length, 0);
    parts.push(
      `            <li><a href="${escapeHtml(courseHref(course.code))}">${escapeHtml(course.code)} ${escapeHtml(course.name)}</a><span>${num(total)} 条</span></li>`,
    );
  }
  parts.push('          </ul>\n        </details>\n      </section>\n');
  return parts.join('\n');
}

function renderLogsSection(archive) {
  const facts = [
    ...RESEARCH_OUTCOMES.filter((outcome) => archive.byOutcome[outcome]).map(
      (outcome) =>
        `<li>${escapeHtml(outcomeLabel(outcome))} <strong>${num(archive.byOutcome[outcome])}</strong></li>`,
    ),
    ...RESEARCH_CHANNELS.filter((channel) => archive.byChannel[channel]).map(
      (channel) =>
        `<li>${escapeHtml(channelLabel(channel))} <strong>${num(archive.byChannel[channel])}</strong></li>`,
    ),
  ];
  const outcomeOptions = RESEARCH_OUTCOMES.map(
    (outcome) =>
      `<option value="${escapeHtml(outcome)}">${escapeHtml(outcomeLabel(outcome))}</option>`,
  ).join('');
  return `      <section class="sources-section" aria-labelledby="logs-heading">
        <h2 id="logs-heading">检索记录</h2>
        ${facts.length > 0 ? `<ul class="fact-list mode-detail" aria-label="检索记录按结果与渠道的分布">${facts.join('')}</ul>` : ''}
        <p class="mode-detail">完整留档见仓库文档 <a href="${ARCHIVE_DOCS_URL}" rel="noopener noreferrer">${ARCHIVE_DOCS_PATH}</a>。</p>
        <details class="log-details" id="archive">
          <summary>按来源、课号或日期检索全部记录</summary>
          <form class="archive-form" id="archive-form" hidden>
            <label for="archive-code">课号
              <input type="search" id="archive-code" name="code" autocomplete="off" spellcheck="false" placeholder="如 MATH1001">
            </label>
            <label for="archive-source">来源
              <select id="archive-source" name="source"><option value="">全部来源</option></select>
            </label>
            <label for="archive-date">日期
              <select id="archive-date" name="date"><option value="">全部日期</option></select>
            </label>
            <label for="archive-outcome">结果
              <select id="archive-outcome" name="outcome"><option value="">全部结果</option>${outcomeOptions}</select>
            </label>
            <label for="archive-q">关键词
              <input type="search" id="archive-q" name="q" autocomplete="off" placeholder="查询词、地址或说明">
            </label>
            <div class="archive-actions">
              <button type="submit" class="primary">检索</button>
              <button type="reset" class="secondary">重置</button>
            </div>
          </form>
          <p class="archive-status" id="archive-status" role="status" tabindex="-1"></p>
          <ol class="log-list" id="archive-results" role="list"></ol>
          <button type="button" class="secondary" id="archive-more" hidden>显示更多</button>
          <noscript><p>归档检索需要启用 JavaScript；完整记录见仓库文档 <a href="${ARCHIVE_DOCS_URL}" rel="noopener noreferrer">${ARCHIVE_DOCS_PATH}</a>。</p></noscript>
        </details>
      </section>
`;
}

/** dist/sources.html：轻量页面，日志与逐课明细不内嵌，由 archive.mjs 按需读取分片。 */
export function renderSourcesHtml(report, archive = buildArchive(report)) {
  const stats = report?.catalog?.stats ?? {};
  const statLabels = {
    repo_views_yesterday: '仓库昨日浏览（UTC）',
    repo_views_14d: '仓库浏览（近 14 天）',
    site_views_yesterday: '网站昨日浏览（UTC）',
    site_total_views: '网站累计浏览',
  };
  const hasStats =
    Object.keys(statLabels).some((key) => stats[key] != null) ||
    stats.repo_views_date_utc ||
    stats.site_views_date_utc ||
    stats.collected_at;
  const incomplete = report?.incomplete ?? [];
  const verified = archive.latestVerified ? `最近核验 ${archive.latestVerified}` : '暂无核验日期';

  const parts = [];
  parts.push(`<!doctype html>
<html lang="zh-CN" data-theme="light">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
    <meta name="color-scheme" content="light dark">
    <meta name="description" content="也西书架收录的公开资料来源、检索记录与致谢。">
    <title>来源、检索记录与致谢 · 也西书架</title>
    <link rel="icon" type="image/png" href="assets/logo.png">
    <script>try{var t=localStorage.getItem('ustc-course-nav.theme');document.documentElement.dataset.theme=t==='dark'||t==='system'?t:'light';}catch{document.documentElement.dataset.theme='light';}</script>
    <link rel="stylesheet" href="assets/style.css">
    <link rel="stylesheet" href="assets/archive.css">
    <script type="module" src="assets/mode.mjs"></script>
    <script type="module" src="assets/announcements.mjs"></script>
    <script type="module" src="assets/archive.mjs"></script>
  </head>
  <body data-page="sources">
    <a class="skip-link" href="#main">跳到主要内容</a>
    <header class="site-header">
      <div class="wrap header-inner">
        <p class="brand">
          <a href="./">
            <img class="brand-logo" src="assets/logo.png" alt="" width="28" height="28">
            <svg class="brand-slash" viewBox="0 0 16 22" fill="none" stroke="currentColor" stroke-width="1.35" aria-hidden="true">
              <path d="M13 2L3 20"></path>
            </svg>
            <span class="brand-text">也西书架</span>
          </a>
        </p>
        <nav class="site-nav" aria-label="主导航">
          <div class="nav-icon-group">
            <button type="button" class="icon-circle-btn announcement-toggle" aria-label="公告栏" title="公告栏" aria-haspopup="dialog" aria-expanded="false" aria-controls="announcements" hidden>
              <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M6.5 2.75V6.25M13.5 2.75V6.25"></path>
                <rect x="2.75" y="6.25" width="14.5" height="10.75" rx="2"></rect>
                <path d="M6 10.25h8M6 13.5h5.25"></path>
              </svg>
            </button>
            <button type="button" class="icon-circle-btn mode-icon-btn" data-mode-toggle aria-pressed="false" aria-label="切换简洁或详细模式" hidden>
              <svg class="icon-mode-compact" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="4" y="2.5" width="12" height="15" rx="2"></rect>
                <path d="M7.5 7.5h5M7.5 11.5h3.5"></path>
              </svg>
              <svg class="icon-mode-detailed" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="4" y="2.5" width="12" height="15" rx="2"></rect>
                <path d="M7 6.5h6M7 9.5h6M7 12.5h6M7 15h4"></path>
              </svg>
            </button>
            <button type="button" class="icon-circle-btn theme-icon-btn" data-theme-toggle aria-label="切换外观主题" hidden>
              <svg class="icon-theme-light" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="10" cy="10" r="3.5"></circle>
                <path d="M10 2.5v1.5M10 16v1.5M2.5 10H4M16 10h1.5M4.7 4.7l1.05 1.05M14.25 14.25l1.05 1.05M15.3 4.7l-1.05 1.05M5.75 14.25l-1.05 1.05"></path>
              </svg>
              <svg class="icon-theme-dark" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M16.2 12.6A6.8 6.8 0 0 1 7.4 3.8a7 7 0 1 0 8.8 8.8Z"></path>
              </svg>
              <svg class="icon-theme-system" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="2.75" y="3.5" width="14.5" height="9.75" rx="1.6"></rect>
                <path d="M7.5 16.5h5M10 13.25v3.25"></path>
              </svg>
            </button>
          </div>
          <a href="./">课程目录</a>
          <a href="sources.html" aria-current="page">来源与致谢</a>
        </nav>
      </div>
    </header>
    <main id="main" class="wrap" tabindex="-1">
      <div class="page-top-bar">
        <p class="breadcrumb"><a href="./">← 返回课程目录</a></p>
      </div>
      <header class="page-hero">
        <div class="hero-main">
          <h1>来源、检索记录与致谢</h1>
          <p class="intro">感谢历届中科大师生与社区维护者公开分享课程资料。本页列出本站收录的全部公开来源，点击即可前往原站。</p>
          <p class="intro">转载或集成本站受保护的索引与报告前，请查看<a href="data/LICENSE.txt">数据许可与合作方式</a>。</p>
        </div>
      </header>
`);

  parts.push(`      <section class="sources-section" aria-labelledby="overview-heading">
        <h2 id="overview-heading">概览</h2>
        <div class="overview-cards">
          <div class="stat-card">
            <span class="stat-label">本科课程</span>
            <strong class="stat-number">${count(report?.courseCount)} <small>门</small></strong>
            <span class="stat-sub">已收录 ${count(report?.withResources)} 门 · 暂未收录 ${count(report?.withoutResources)} 门</span>
          </div>
          <div class="stat-card">
            <span class="stat-label">收录资料</span>
            <strong class="stat-number">${count(report?.resources)} <small>条</small></strong>
            <span class="stat-sub">${escapeHtml(verified)}</span>
          </div>
          <div class="stat-card">
            <span class="stat-label">资料来源</span>
            <strong class="stat-number">${count(report?.sourceCount)} <small>个</small></strong>
            <span class="stat-sub">关联正式资料 ${count(report?.usedSourceCount)} 个</span>
          </div>
          <div class="stat-card">
            <span class="stat-label">检索记录</span>
            <strong class="stat-number">${count(report?.logCount)} <small>条</small></strong>
            <span class="stat-sub">覆盖 ${count(report?.courseLogs?.length)} 门课程</span>
          </div>
        </div>
        ${incomplete.length > 0 ? `<p class="mode-detail">尚有 ${incomplete.length} 门课程待补齐三条检索路径记录。</p>` : ''}
      </section>
`);

  parts.push(renderSourcesSection(archive));
  parts.push(renderCoverageSection(archive));
  parts.push(renderLogsSection(archive));

  if (report?.checkedAt) {
    const notes = healthEvidenceNotes(report.health);
    parts.push(`      <section class="sources-section mode-detail" aria-labelledby="health-heading">
        <h2 id="health-heading">外链可用性巡检</h2>
        <div class="health-card">
          <p>最近巡检（北京时间）：${escapeHtml(formatBeijingTime(report.checkedAt))}，${escapeHtml(healthScopeText(report.health))}。</p>
          <p>巡检结果：${escapeHtml(healthCountsText(report.health))}。</p>
          ${notes.map((note) => `<p>${escapeHtml(note)}</p>`).join('\n          ')}
          <p class="mode-detail">${escapeHtml(HEALTH_METHOD_NOTE)}各条链接的巡检状态可在对应课程详情页的详细模式查看。</p>
        </div>
      </section>
`);
  }

  parts.push(`    </main>
    <footer class="site-footer">
      <div class="wrap footer-inner">
        <div class="footer-notes">
          <p>资料均直达原站，版权归原作者所有。</p>
          <p>如果这个项目对你有帮助，欢迎到<a href="https://github.com/TwinJades/USTC_Study_Materials_Navigation">我的仓库</a>点一颗 Star 支持，谢谢！</p>
        </div>
        <dl id="site-stats" class="site-stats" aria-label="访问统计"${hasStats ? '' : ' hidden'}>
          ${Object.entries(statLabels)
            .map(([key, label]) => {
              const value = stats[key];
              const date =
                key === 'repo_views_yesterday'
                  ? stats.repo_views_date_utc
                  : key === 'site_views_yesterday'
                    ? stats.site_views_date_utc
                    : null;
              const visible = value != null || date;
              return `<div class="stat-pill" data-stat-item="${key}"${visible ? '' : ' hidden'}>
            <dt>${label}${date ? ` · ${escapeHtml(date)}` : ''}</dt>
            <dd data-stat-value="${key}">${value?.toLocaleString('zh-CN') ?? (visible ? '暂无数据' : '')}</dd>
          </div>`;
            })
            .join('\n          ')}
          ${
            stats.collected_at
              ? `<div class="stat-pill" data-stat-item="collected_at">
            <dt>统计更新（北京时间）</dt>
            <dd><time datetime="${escapeHtml(stats.collected_at)}" data-stat-value="collected_at">${escapeHtml(stats.collected_at_beijing)}</time></dd>
          </div>`
              : ''
          }
        </dl>
      </div>
    </footer>
  </body>
</html>
`);
  return parts.join('\n');
}

/* ------------------------------ 生成文件 ------------------------------ */

function compactJson(value) {
  return `${JSON.stringify(value)}\n`;
}

/**
 * 归档文件：dist/data/archive/ 的按需数据与 docs/archive/ 的文档分片。
 * 每条检索记录在站点分片与文档分片中各只出现一次。
 */
export function archiveFiles(archive) {
  const files = new Map();

  files.set(`dist/${ARCHIVE_BASE}manifest.json`, compactJson(archive.manifest));
  for (const shard of archive.shards) {
    files.set(
      `dist/${ARCHIVE_BASE}${shard.file}`,
      compactJson({ schema_version: 1, group: shard.group, entries: shard.entries }),
    );
  }

  files.set('docs/archive/sources.md', renderSourcesShard(archive));
  files.set('docs/archive/logs.md', renderLogsIndex(archive));
  for (const shard of archive.shards) {
    files.set(`docs/archive/logs/${shard.group}.md`, renderLogsShard(shard));
  }
  for (const bucket of archive.coverage) {
    files.set(`docs/archive/coverage/${bucket.group}.md`, renderCoverageShard(bucket));
  }
  return files;
}

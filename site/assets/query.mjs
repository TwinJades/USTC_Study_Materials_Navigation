/**
 * 搜索意图与资料匹配的纯函数层。
 *
 * 该模块不访问 DOM、不发网络请求，Node 与浏览器共用；运行期只依赖同目录的本地拼音字表
 * （site/assets/pinyin-table.mjs），没有任何第三方包。search.mjs 的 matchQuery 复用
 * courseRank，discovery 页面用 parseIntent 拆解关键词、matchesResource 过滤资料、
 * suggestCourses 给出错字建议。
 *
 * 约定：等级后缀（A/B/H、I/II、+）与课号前导 0 一律原样保留，比较时只折叠空白、标点与大小写。
 */

import { PINYIN_TABLE } from './pinyin-table.mjs';
/* ------------------------------ 基础归一化 ------------------------------ */

/** 正式资料分类（五类），顺序即详情页分区顺序。 */
export const RESOURCE_TYPE_IDS = ['exams', 'homework', 'study', 'books', 'projects'];
/**
 * 旧分类到五类正式分类的映射：旧分享链接和尚未迁移的资料仍落到对应新类别。
 * 只有这四个旧分类合并到 study；exams/homework/books/projects 的 id 不变。
 */
export const LEGACY_RESOURCE_TYPE_IDS = Object.freeze({
  lectures: 'study',
  notes: 'study',
  open_book: 'study',
  guides: 'study',
});

/** 把任意输入归一为五类之一；未知分类返回 null。旧分类映射到新分类。 */
export function normalizeResourceType(value) {
  if (typeof value !== 'string' || !value) return null;
  if (RESOURCE_TYPE_IDS.includes(value)) return value;
  return LEGACY_RESOURCE_TYPE_IDS[value] ?? null;
}

/**
 * 名称归一化：NFKC + 折叠空白 + 去首尾空白，保留大小写与 A/B/H 等级后缀。
 * 仅用于展示与比较，绝不改动存储的课程名称。
 */
export function normalizeName(value) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFKC').replace(/\s+/gu, ' ').trim();
}

/** 检索用归一化：在 normalizeName 的基础上按大小写不敏感比较。 */
export function normalizeSearchText(value) {
  return normalizeName(value).toLowerCase();
}

/** 可识别的文件扩展名；只有末段命中且更早层级没有文件扩展名时才视为具体文件。 */
export const FILE_EXTENSIONS = new Set([
  'pdf',
  'zip',
  'rar',
  '7z',
  'tar',
  'gz',
  'tgz',
  'bz2',
  'xz',
  'doc',
  'docx',
  'ppt',
  'pptx',
  'xls',
  'xlsx',
  'csv',
  'txt',
  'md',
  'markdown',
  'tex',
  'djvu',
  'epub',
  'mobi',
  'ps',
  'ipynb',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'svg',
  'bmp',
  'mp3',
  'wav',
  'mp4',
  'mov',
  'avi',
  'c',
  'cc',
  'cpp',
  'h',
  'hpp',
  'java',
  'py',
  'm',
  'mm',
  's',
  'asm',
  'v',
  'vhd',
  'sv',
  'js',
  'ts',
  'json',
  'xml',
  'yaml',
  'yml',
  'bib',
  'cls',
  'sty',
  'odt',
  'ods',
  'odp',
]);

/* ------------------------------ 课程匹配 ------------------------------ */

const NOISE = /[\s\p{P}\p{S}]+/gu;

/** 比较用紧凑形式：保留汉字、字母、数字与 `+`，去掉空白、括号、连字符等标点。 */
function compact(value) {
  return normalizeSearchText(value).replace(NOISE, (run) => (run.includes('+') ? '+' : ''));
}

const ROMAN_NUMERALS = new Map([
  ['i', '1'],
  ['ii', '2'],
  ['iii', '3'],
  ['iv', '4'],
  ['v', '5'],
  ['vi', '6'],
  ['vii', '7'],
  ['viii', '8'],
  ['ix', '9'],
  ['x', '10'],
  ['xi', '11'],
  ['xii', '12'],
]);
const LEVEL_NUMERAL = /(?<![A-Za-z0-9])([IVX]{1,4})(?![A-Za-z0-9])/giu;

/** 等级写法对齐：紧跟中文的罗马数字（代数I、大学物理II）改写成阿拉伯数字，便于「代数1」这类输入。 */
function levelDigits(value) {
  return value.replace(LEVEL_NUMERAL, (run) => ROMAN_NUMERALS.get(run.toLowerCase()) ?? run);
}

const LATIN_QUERY = /^[a-z][a-z0-9+]*$/u;

/**
 * 口语简称与英文简称表：键是查询里出现的简称，值是课程名里应当出现的片段。
 * `^` 前缀表示课程名以该片段开头，`$` 后缀表示以该片段结尾；其余按包含匹配。
 * 一个简称对应多个片段即「多歧义」：所有候选课程同级返回，由页面按收录情况排序。
 * 这是检索同义词，不是课程等价关系。
 */
export const COURSE_ALIASES = Object.freeze({
  数分: ['^数学分析', '^分析1', '^分析2', '^分析3', '^分析4'],
  线代: ['^线性代数'],
  概统: ['概率论与数理统计', '^概率论', '^数理统计'],
  概率统计: ['概率论与数理统计'],
  大物: ['^大学物理'],
  普物: ['^大学物理'],
  高数: ['^数学分析', '^微积分'],
  大英: ['^大学英语'],
  程设: ['^计算机程序设计', '^程序设计'],
  编程: ['^计算机程序设计', '^程序设计', '^python', '^java', '^matlab'],
  计组: ['^计算机组成'],
  计网: ['^计算机网络'],
  体系: ['^计算机体系结构'],
  软工: ['^软件工程'],
  编译: ['^编译原理'],
  数模: ['^数学建模'],
  离散: ['^离散数学'],
  常微分: ['^常微分方程'],
  偏微分: ['^偏微分方程'],
  复变: ['^复变函数', '^复分析'],
  实变: ['^实分析', '^实变函数'],
  泛函: ['^泛函分析'],
  拓扑: ['^拓扑学', '^代数拓扑'],
  抽代: ['^近世代数', '^代数结构', '^代数学基础'],
  信号: ['^信号与系统', '^信号分析', '^信号建模'],
  模电: ['^模拟集成电路', '^线性电子线路', '^非线性电子线路'],
  数电: ['^数字集成电路', '^数字电路', '^数字逻辑'],
  电磁: ['^电磁学', '^电磁场'],
  电动: ['^电动力学'],
  热统: ['^热力学与统计物理', '^统计力学', '^统计热力学'],
  量子: ['^量子力学'],
  固物: ['^固体物理'],
  半导体: ['^半导体'],
  核物理: ['^原子核物理', '^核与粒子物理', '^粒子物理与原子核物理'],
  天体: ['^天体物理', '^天体力学'],
  有机: ['^有机化学', '^金属有机化学'],
  无机: ['^无机化学'],
  物化: ['^物理化学'],
  分化: ['^分析化学'],
  化工: ['^化工原理'],
  高分子: ['^高分子'],
  材料: ['材料'],
  生化: ['^生物化学', '^化学生物学', '^医学生物化学'],
  分生: ['^分子生物学'],
  细胞: ['^细胞生物学'],
  遗传: ['^遗传学'],
  免疫: ['^免疫生物学', '^医学免疫学'],
  微生物: ['^微生物学'],
  生态: ['^生态学', '^基础生态学'],
  神经: ['^神经', '^脑'],
  生理: ['^生理学', '^人体机能学'],
  解剖: ['解剖学'],
  病理: ['^病理学', '^病理生理学'],
  药理: ['^药理学'],
  统计: ['^数理统计', '概率论与数理统计', '^医学统计学', '^多元统计分析'],
  运筹: ['^运筹学'],
  博弈: ['^博弈论'],
  宏经: ['^宏观经济学'],
  微经: ['^微观经济学'],
  计量: ['^计量经济学'],
  会计: ['^会计学'],
  心理: ['心理'],
  传播: ['^传播学'],
  新闻: ['^新闻学'],
  军理: ['^军事理论'],
  军技: ['^军事技能'],
  马原: ['^马克思主义基本原理'],
  史纲: ['^中国近现代史纲要'],
  近代史: ['^中国近现代史纲要'],
  习概: ['^习近平新时代中国特色社会主义思想概论'],
  普化: ['^化学原理'],
  英语: ['英语'],
  日语: ['^日本语'],
  法语: ['$法'],
  全英: ['$英'],
  自控: ['^自动控制原理'],
  现控: ['^现代控制理论'],
  通原: ['^现代通信原理', '^通信网络与交换'],
  图像: ['^数字图像处理'],
  数图: ['^数字图像处理'],
  计视: ['^计算机视觉'],
  人机: ['^人机交互'],
  网安: ['^网络安全', '^网络空间安全'],
  信安: ['^信息安全'],
  密码: ['^密码学', '^密码工程'],
  数据库: ['数据库'],
  大数据: ['^大数据'],
  物联网: ['^物联网'],
  区块链: ['^区块链'],
  电路: ['^电路', '电子线路'],
  机械: ['^机械'],
  制图: ['制图'],
  材力: ['^材料力学'],
  理力: ['^理论力学'],
  流力: ['^流力学'],
  传热: ['^传热学'],
  燃烧: ['^燃烧学'],
  机器人: ['^机器人'],
  航空: ['^航空'],
  航天: ['^航天'],
  反应堆: ['^反应堆'],
  加速器: ['^加速器'],
  等离子体: ['^等离子体'],
  凝聚态: ['^凝聚态'],
  地质: ['^地质'],
  地震: ['^地震'],
  大气: ['^大气'],
  天文: ['^天文'],
  遥感: ['^遥感'],
  环境: ['^环境'],
  医学: ['医学'],
  写作: ['写作'],
  音乐: ['^音乐'],
  设计: ['^设计'],
  建筑: ['^建筑'],
  逻辑: ['^逻辑学'],
  伦理: ['伦理学'],
  历史: ['史'],
  考古: ['^考古', '^文物'],
  ai: ['人工智能'],
  ml: ['^机器学习'],
  dl: ['^深度学习'],
  rl: ['^强化学习'],
  cv: ['^计算机视觉', '^数字图像处理'],
  nlp: ['^自然语言处理'],
  ir: ['^信息检索', '^电子信息检索', '^信息论'],
  dm: ['^数据挖掘', '^离散数学'],
  ds: ['^数据结构', '^数据科学'],
  db: ['数据库'],
  os: ['^操作系统'],
  cn: ['^计算机网络'],
  co: ['^计算机组成', '^编译原理'],
  cg: ['^计算机图形学'],
  se: ['^软件工程'],
  hci: ['^人机交互'],
  pr: ['^模式识别', '^网络公共关系'],
  dsp: ['^数字信号处理'],
  ic: ['^集成电路'],
  vlsi: ['^集成电路'],
  em: ['^电磁'],
  sp: ['^信号与系统', '^随机过程', '^语音信号处理'],
  ssp: ['^信号与系统'],
  qm: ['^量子力学'],
  qft: ['^量子场论'],
  sm: ['^统计力学', '^统计热力学'],
  cm: ['^计算力学', '^连续介质力学'],
  fm: ['^流体力学'],
  na: ['^数值分析', '^数值代数', '^计算方法'],
  pde: ['^偏微分方程'],
  ode: ['^常微分方程'],
  la: ['^线性代数'],
  calc: ['^微积分', '^数学分析'],
  prob: ['^概率'],
  stat: ['统计'],
  gt: ['^博弈论', '^图论'],
  or: ['^运筹学'],
  macro: ['^宏观经济学'],
  micro: ['^微观经济学'],
  econ: ['经济'],
  fin: ['金融'],
  acct: ['会计'],
  mgmt: ['管理'],
  mkt: ['^市场营销', '^市场分析'],
  hr: ['^人力资源'],
  ob: ['^组织行为学'],
  mis: ['^管理信息系统', '^信息系统'],
  cs: ['计算机'],
  ee: ['^电子', '^电路', '^电磁', '电子线路'],
  me: ['^机械', '^力学'],
  ce: ['^化工', '^建筑'],
  che: ['^化工'],
  mse: ['材料'],
  bio: ['生物'],
  chem: ['化学'],
  phys: ['物理'],
  math: ['数学'],
  astro: ['^天文', '^天体'],
  geo: ['^地质', '^地球'],
  env: ['^环境'],
  eco: ['^生态'],
  neuro: ['^神经', '^脑'],
  psy: ['心理'],
  soc: ['^社会'],
  phil: ['哲学', '^逻辑学'],
  hist: ['史'],
  ling: ['语言'],
  arch: ['^建筑'],
  med: ['医学'],
  pharm: ['^药理', '^药物'],
  pe: ['体育'],
  eng: ['英语'],
  opt: ['^光学', '^优化', '^最优化'],
  thermo: ['热力学'],
  biochem: ['^生物化学', '^医学生物化学'],
  orgo: ['^有机化学', '^金属有机化学'],
  pchem: ['^物理化学'],
  achem: ['^分析化学'],
  inorg: ['^无机化学'],
  cad: ['制图'],
  oop: ['^面向对象'],
  iot: ['^物联网'],
  crypto: ['^密码'],
});

const ALIAS_ENTRIES = Object.entries(COURSE_ALIASES);
const ASCII_KEY = /^[a-z0-9]+$/u;
const LEVEL_LIKE = /^[0-9a-h]{1,4}$/u;

/** 简称后缀是否像等级或短限定（b1、ii、实验、习题），避免把任意长串当成限定。 */
function qualifierLike(post) {
  if (!post || post.length > 8) return false;
  if (!/^[0-9a-z\u4e00-\u9fff]+$/u.test(post)) return false;
  return (post.match(/[0-9a-z]+/gu) ?? []).every((run) => run.length <= 4);
}

function expansionPresent(name, expansion) {
  if (expansion[0] === '^') return name.startsWith(expansion.slice(1));
  if (expansion[0] === '$') return name.endsWith(expansion.slice(1));
  return name.includes(expansion);
}

/** 课程名里出现简称对应的片段，且查询里围绕该简称的前后缀也在课程名中出现。 */
function aliasHit(names, query) {
  for (const [key, expansions] of ALIAS_ENTRIES) {
    if (!query.includes(key)) continue;
    const ascii = ASCII_KEY.test(key);
    let from = 0;
    for (;;) {
      const at = query.indexOf(key, from);
      if (at < 0) break;
      from = at + 1;
      const pre = query.slice(0, at);
      const post = query.slice(at + key.length);
      if (pre && (ascii || !LEVEL_LIKE.test(pre))) continue;
      if (post && !qualifierLike(post)) continue;
      for (const expansion of expansions) {
        const phrase = expansion.replace(/^[\^$]/u, '');
        if (
          names.some(
            (name) => expansionPresent(name, expansion) && name.includes(pre + phrase + post),
          )
        )
          return true;
      }
    }
  }
  return false;
}

const unitCache = new Map();

/** 把紧凑课程名拆成读音单元：汉字给出全部读音，拉丁与数字连续段按原样保留。 */
function pinyinUnits(name) {
  const cached = unitCache.get(name);
  if (cached) return cached;
  const units = [];
  let run = '';
  const flush = () => {
    if (run) units.push([run]);
    run = '';
  };
  for (const char of name) {
    const readings = PINYIN_TABLE[char];
    if (readings) {
      flush();
      units.push(readings.split(' '));
    } else if (/[a-z0-9]/u.test(char)) {
      run += char;
    } else {
      flush();
      units.push([char]);
    }
  }
  flush();
  if (unitCache.size >= 4096) unitCache.clear();
  unitCache.set(name, units);
  return units;
}

/** 拉丁查询是否等于课程名某一连续片段的全拼、首字母或两者混用（如 shuxuefenxi、sxfx、shuxuefx）。 */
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

const CJK_ALIAS_KEYS = ALIAS_ENTRIES.map(([key]) => key).filter((key) => !ASCII_KEY.test(key));

/**
 * 搜索匹配等级：1 精确课号、2 精确课名、3 前缀、4 包含、5 简称 / 拼音 / 英文缩写；无匹配返回 null。
 * 空查询不参与匹配，返回 0（沿用 matchQuery 的旧约定，由调用方决定是否展示全部课程）。
 * course 只需提供 code 与 name；`names`（曾用名）按等级 5 参与匹配。
 */
export function courseRank(course, query) {
  const q = compact(query);
  if (!q) return 0;
  const code = compact(course?.code);
  const name = compact(course?.name);
  const codes = code ? [code] : [];
  const names = name ? [name, levelDigits(name)] : [];
  const queries = [q, levelDigits(q)];

  if (codes.some((value) => value === q)) return 1;
  if (names.some((value) => queries.includes(value))) return 2;
  if (codes.some((value) => value.startsWith(q)) || names.some((value) => value.startsWith(q))) {
    return 3;
  }
  if (codes.some((value) => value.includes(q)) || names.some((value) => value.includes(q))) {
    return 4;
  }

  const former = Array.isArray(course?.names) ? course.names.map(compact).filter(Boolean) : [];
  if (former.some((value) => value === q || value.startsWith(q) || value.includes(q))) return 5;
  if (aliasHit(names, q)) return 5;
  if (LATIN_QUERY.test(q) && q.length >= 2 && !Object.hasOwn(COURSE_ALIASES, q)) {
    if (names.some((value) => pinyinMatches(pinyinUnits(value), q))) return 5;
    for (const key of CJK_ALIAS_KEYS) {
      if (pinyinMatches(pinyinUnits(key), q) && aliasHit(names, key)) return 5;
    }
  }
  return null;
}

/* ------------------------------ 错字建议 ------------------------------ */

const CN_NUMBERS = new Map([
  ['一', 1],
  ['二', 2],
  ['两', 2],
  ['三', 3],
  ['四', 4],
  ['五', 5],
  ['六', 6],
  ['七', 7],
  ['八', 8],
  ['九', 9],
  ['十', 10],
]);

function pinyinize(value) {
  let out = '';
  for (const char of value) {
    const readings = PINYIN_TABLE[char];
    out += readings ? readings.split(' ')[0] : char;
  }
  return out;
}

/** 编辑距离超过 limit 时返回 null，避免为明显不相似的候选做完整计算。 */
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
  if (left === right) return 1;
  const longer = Math.max(left.length, right.length);
  const shorter = Math.min(left.length, right.length);
  const limit = Math.ceil(longer / 2);
  if (shorter === 0 || longer - shorter > limit) return 0;
  const distance = editDistance(left, right, limit);
  let score = distance === null ? 0 : 1 - distance / longer;
  if (left.includes(right) || right.includes(left)) {
    score = Math.max(score, 0.6 + 0.4 * (shorter / longer));
  }
  return score;
}

export function searchNames(course) {
  const name = compact(course.name);
  const units = pinyinUnits(name);
  const keys = new Set(course.history?.names ?? []);
  keys.delete(course.name);
  keys.add(name);
  keys.add(units.map((u) => u[0]).join(''));
  keys.add(
    units
      .map((u) =>
        u[0].match(/^[a-z0-9+]+$/) && u[0].length <= 3 && /[0-9+]/.test(u[0]) ? u[0] : u[0][0],
      )
      .join(''),
  );
  for (const [alias, expansions] of ALIAS_ENTRIES)
    for (const expansion of expansions) {
      if (!expansionPresent(name, expansion)) continue;
      const phrase = expansion.replace(/^[\^$]/u, '');
      const suffix = name.slice(name.indexOf(phrase) + phrase.length);
      keys.add(alias);
      if (suffix) keys.add(alias + suffix);
    }
  return [...keys].filter(Boolean);
}
function suggestionCandidates(course) {
  const code = compact(course?.code);
  const name = compact(course?.name);
  const candidates = [];
  if (code) candidates.push(code);
  if (!name) return candidates;
  const leveled = levelDigits(name);
  const units = pinyinUnits(name);
  candidates.push(
    name,
    leveled,
    compact(String(course?.name ?? '').replace(/\([^)]*\)/gu, '')),
    units.map((unit) => unit[0]).join(''),
    units.map((unit) => unit[0][0]).join(''),
  );
  for (const [key, expansions] of ALIAS_ENTRIES) {
    for (const expansion of expansions) {
      const text = expansion[0] === '^' || expansion[0] === '$' ? expansion.slice(1) : expansion;
      const at = leveled.indexOf(text);
      if (at < 0) continue;
      candidates.push(key + (leveled.slice(at + text.length).match(/^[0-9a-z]*/u)?.[0] ?? ''));
    }
  }
  return [...new Set(candidates.filter(Boolean))];
}

/**
 * 错字建议：按相似度给出最接近的课程，分数高者在前，同分按课号排序。
 * 相似度取查询与课号、课名、去括号课名、全拼、首字母、简称之间的最高值；空查询返回空数组。
 */
export function suggestCourses(courses, query, limit = 6) {
  const list = Array.isArray(courses) ? courses : [];
  const key = compact(query);
  if (!key) return [];
  const variants = [...new Set([key, pinyinize(key)].filter(Boolean))];
  const threshold = key.length <= 1 ? 1 : key.length === 2 ? 0.5 : 0.6;
  const scored = [];
  for (const course of list) {
    if (!course || typeof course !== 'object') continue;
    let best = 0;
    for (const candidate of suggestionCandidates(course)) {
      for (const variant of variants) {
        const score = similarity(variant, candidate);
        if (score > best) best = score;
      }
    }
    if (best >= threshold) scored.push({ course, score: best });
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      String(a.course.code ?? '').localeCompare(String(b.course.code ?? ''), 'en'),
  );
  return scored.slice(0, limit).map((entry) => entry.course);
}

/* ------------------------------ 意图解析 ------------------------------ */

const FIELD_LABELS = Object.freeze({
  type: '资料类型',
  year: '年份',
  exam_kind: '考核',
  exam_form: '试题形式',
  access: '访问',
  solution: '解答',
  term: '学期',
  format: '格式',
  since: '起始年份',
  direct: '入口',
  teacher: '教师',
  source: '来源',
  text: '资料关键词',
});

const VALUE_LABELS = Object.freeze({
  type: { exams: '试题', homework: '作业', study: '学习资料', books: '教材', projects: '大作业' },
  exam_kind: { midterm: '期中', final: '期末', quiz: '小测', mixed: '混合', unknown: '未确认' },
  exam_form: { original: '原题', recollection: '回忆版', practice: '模拟题', unknown: '未确认' },
  access: { public: '免登录', login: '需登录', campus: '校园网', paid: '付费', unknown: '未确认' },
  solution: { yes: '含解答', no: '无解答', unknown: '解答待确认' },
  term: { 春: '春季', 夏: '夏季', 秋: '秋季', 冬: '冬季' },
  format: { pdf: 'PDF', image: '图片', code: '代码', zip: '压缩包' },
  direct: { 1: '文件直链' },
});

const TYPE_WORDS = Object.freeze({
  大作业: 'projects',
  课程设计: 'projects',
  项目: 'projects',
  试题: 'exams',
  试卷: 'exams',
  考卷: 'exams',
  卷子: 'exams',
  考试: 'exams',
  作业: 'homework',
  习题: 'homework',
  课件: 'study',
  讲义: 'study',
  笔记: 'study',
  复习资料: 'study',
  学习资料: 'study',
  教材: 'books',
  课本: 'books',
  参考书: 'books',
});
const TYPE_PATTERN = Object.keys(TYPE_WORDS).join('|');
const TYPE_AT_END = new RegExp(`(${TYPE_PATTERN})\\s*$`, 'u');
const SOLUTION_WORDS = '答案|解答|解析|题解';
const SEASON_BEFORE_FILTER = new RegExp(
  `([春夏秋冬])(?=期末|期中|小测|测验|考试|试题|试卷|真题|原题|考卷|卷子|作业|习题|${SOLUTION_WORDS}|资料|课件|讲义|笔记|教材|项目|复习)`,
  'u',
);

const TEACHER_STOP = new Set([
  '哪位',
  '哪个',
  '什么',
  '有没有',
  '有无',
  '我们',
  '你们',
  '他们',
  '各位',
  '所有',
  '任课',
  '授课',
  '主讲',
  '课程',
  '可以',
  '能否',
  '是否',
  '一下',
  '想要',
  '想找',
  '帮我',
  '请问',
]);
const TEACHER_NAME_REJECT =
  /[的了是在和与有没求找问给请让叫被把从向对跟比为以及或而但就都也还又再很太更最不别非可能会要想该各每某本这那哪谁什怎几多少大小老新好男女生校院系所课班组团队党国家人员工师友朋同们者]/u;

const FILLER_TOKENS = new Set([
  '求',
  '找',
  '请问',
  '帮我',
  '我想',
  '想找',
  '想要',
  '查',
  '查一下',
  '搜索',
  '搜',
  '有没有',
  '有无',
  '哪里有',
  '哪儿有',
  '哪里',
  '哪儿',
  '能否',
  '是否',
  '一下',
  '给我',
  '看看',
  '哪些',
  '哪个',
  '哪位',
  '什么',
  '吗',
  '呢',
  '吧',
  '啊',
  '呀',
  '哦',
  '的',
  '老师',
  '教授',
]);
const LEADING_FILLER =
  /^(?:请问一下|请问|帮我|我想|想找|想要|有没有|有无|哪里有|哪儿有|求|找|查一下|查|搜索|搜|是否|一下)+/u;
const TRAILING_FILLER = /(?:的|吗|呢|吧|啊|呀|哦|资料|题目|文件|内容|东西|老师|教授)+$/u;

function expandYear(raw) {
  if (raw.length === 4) return raw;
  const value = Number(raw);
  return String(value <= 30 ? 2000 + value : 1900 + value);
}

function tidyTerm(value) {
  const term = value.replace(/\s+/gu, ' ').trim();
  const trimmed = term.replace(LEADING_FILLER, '').replace(TRAILING_FILLER, '').trim();
  return trimmed.replace(/^[\s·、;；:：\-—]+|[\s·、;：\-—]+$/gu, '');
}

/**
 * 把一段关键词拆成课程词与筛选条件。
 * 先摘出带引号的关键词、带标签的自由字段、时间与学期、考核与形式、解答、访问、格式、直链、来源，
 * 再把剩下的部分作为课程词；类型词只取段尾或独立成词的写法，避免吃掉课程名里的「项目」「习题」。
 */
function parseSegment(segment, set) {
  let rest = segment;

  rest = rest.replace(
    /"([^"\n]{1,60})"|「([^」\n]{1,60})」|『([^』\n]{1,60})』/gu,
    (match, a, b, c) => {
      const value = (a ?? b ?? c).trim();
      if (value) set('text', value);
      return ' ';
    },
  );
  rest = rest.replace(/(?:来源|出处|source)\s*:\s*(\S+)/giu, (match, value) => {
    set('source', value);
    return ' ';
  });
  rest = rest.replace(/(?:任课教师|授课教师|教师|老师|teacher)\s*:\s*(\S+)/giu, (match, value) => {
    set('teacher', value);
    return ' ';
  });
  rest = rest.replace(/(?:资料关键词|关键词|标题|内容|text)\s*:\s*(\S+)/giu, (match, value) => {
    set('text', value);
    return ' ';
  });

  const currentYear = new Date().getFullYear();
  rest = rest.replace(/(?:近|最近|过去)\s*([0-9一二两三四五六七八九十])\s*年/u, (match, raw) => {
    const years = CN_NUMBERS.get(raw) ?? Number(raw);
    if (years > 0) set('since', String(currentYear - years + 1));
    return ' ';
  });
  rest = rest.replace(/(今年|去年|前年)/u, (match, word) => {
    set('year', String(currentYear - { 今年: 0, 去年: 1, 前年: 2 }[word]));
    return ' ';
  });
  rest = rest.replace(
    /(?<![A-Za-z0-9])((?:19|20)\d{2})\s*[-~至到]\s*((?:19|20)\d{2})(?![A-Za-z0-9])/u,
    (match, from, to) => {
      if (Number(to) === Number(from) + 1) set('academic', from + '-' + to);
      else {
        set('since', String(Math.min(Number(from), Number(to))));
        set('until', String(Math.max(Number(from), Number(to))));
      }
      return ' ';
    },
  );
  rest = rest.replace(
    /(?<![A-Za-z0-9])((?:19|20)\d{2})\s*年?\s*(?:以来|以后|之后|往后|后|起)/u,
    (match, year) => {
      set('since', year);
      return ' ';
    },
  );

  rest = rest.replace(
    /(?<![A-Za-z0-9])((?:19|20)\d{2}|\d{2})\s*年?\s*[-~]?\s*([春夏秋冬])(?:季|学期)?/u,
    (match, year, season) => {
      set('year', expandYear(year));
      set('term', season);
      return ' ';
    },
  );
  rest = rest.replace(/([春夏秋冬])\s*(?:季|学期)/u, (match, season) => {
    set('term', season);
    return ' ';
  });
  rest = rest.replace(/学年?\s*第\s*([一二三])\s*学期/u, (match, index) => {
    set('term', { 一: '秋', 二: '春', 三: '夏' }[index]);
    return ' ';
  });
  rest = rest.replace(SEASON_BEFORE_FILTER, (match, season) => {
    set('term', season);
    return ' ';
  });

  rest = rest.replace(/(?<![A-Za-z0-9])((?:19|20)\d{2})(?![A-Za-z0-9])/gu, (match, year) => {
    set('year', year);
    return ' ';
  });
  rest = rest.replace(/(?<![A-Za-z0-9])(\d{2})\s*年/u, (match, year) => {
    set('year', expandYear(year));
    return ' ';
  });
  rest = rest.replace(/年份\s*(?:未知|不明|待确认|不详)|未标年份|无年份/u, () => {
    set('year', 'unknown');
    return ' ';
  });

  rest = rest.replace(/(期末|期中|小测|随堂测验|课堂测验|测验)/gu, (match, word) => {
    set(
      'exam_kind',
      {
        期末: 'final',
        期中: 'midterm',
        小测: 'quiz',
        随堂测验: 'quiz',
        课堂测验: 'quiz',
        测验: 'quiz',
      }[word],
    );
    return ' ';
  });
  rest = rest.replace(/混合(?:卷|试题|试卷)/u, () => {
    set('exam_kind', 'mixed');
    return ' ';
  });
  rest = rest.replace(/考核\s*(?:未确认|未知|不明)/u, () => {
    set('exam_kind', 'unknown');
    return ' ';
  });
  rest = rest.replace(/(真题|原题|原卷)/gu, () => {
    set('exam_form', 'original');
    return ' ';
  });
  rest = rest.replace(/(?:回忆版|回忆卷|回忆)/gu, () => {
    set('exam_form', 'recollection');
    return ' ';
  });
  rest = rest.replace(/(?:模拟题|模拟卷|模拟试题|模拟考试|样题)/gu, () => {
    set('exam_form', 'practice');
    return ' ';
  });
  rest = rest.replace(/(?:试题形式|形式)\s*(?:未确认|未知|不明)/u, () => {
    set('exam_form', 'unknown');
    return ' ';
  });

  rest = rest.replace(
    new RegExp(`(?:${SOLUTION_WORDS})\\s*(?:待确认|未知|不明|不确定)`, 'u'),
    () => {
      set('solution', 'unknown');
      return ' ';
    },
  );
  rest = rest.replace(new RegExp(`(?:有没有|有无)\\s*(?:参考)?(?:${SOLUTION_WORDS})`, 'u'), () => {
    set('solution', 'unknown');
    return ' ';
  });
  rest = rest.replace(
    new RegExp(`(?:没有|不含|不带|无|没)\\s*(?:参考)?(?:${SOLUTION_WORDS})`, 'u'),
    () => {
      set('solution', 'no');
      return ' ';
    },
  );
  rest = rest.replace(
    new RegExp(`(?:附有|带有|有|含|带|附|配)\\s*(?:参考)?(?:${SOLUTION_WORDS})`, 'u'),
    () => {
      set('solution', 'yes');
      return ' ';
    },
  );

  rest = rest.replace(/(?:免登录|无需登录|不用登录|不登录|公开|免费)/gu, () => {
    set('access', 'public');
    return ' ';
  });
  rest = rest.replace(/(?:校园网|校内|内网)/gu, () => {
    set('access', 'campus');
    return ' ';
  });
  rest = rest.replace(/(?:需登录|要登录|登录后|登录可见|登录)/gu, () => {
    set('access', 'login');
    return ' ';
  });
  rest = rest.replace(/(?:付费|收费)/gu, () => {
    set('access', 'paid');
    return ' ';
  });
  rest = rest.replace(/访问\s*(?:未确认|未知|不明)/u, () => {
    set('access', 'unknown');
    return ' ';
  });

  rest = rest.replace(/pdf/giu, () => {
    set('format', 'pdf');
    return ' ';
  });
  rest = rest.replace(/(?:图片|照片|扫描件|扫描版|截图)/gu, () => {
    set('format', 'image');
    return ' ';
  });
  rest = rest.replace(/(?:压缩包|zip|rar|7z)/giu, () => {
    set('format', 'zip');
    return ' ';
  });
  rest = rest.replace(/(?:代码|源码)/gu, () => {
    set('format', 'code');
    return ' ';
  });
  rest = rest.replace(/(?:文件直链|直链|直接下载|直达文件)/gu, () => {
    set('direct', '1');
    return ' ';
  });

  rest = rest.replace(/(?:评课社区|评课)/gu, () => {
    set('source', '评课社区');
    return ' ';
  });
  rest = rest.replace(/github/giu, () => {
    set('source', 'github');
    return ' ';
  });
  rest = rest.replace(/(?:gitee|码云)/giu, () => {
    set('source', 'gitee');
    return ' ';
  });
  rest = rest.replace(/(?:哔哩哔哩|bilibili|b站)/giu, () => {
    set('source', 'B 站');
    return ' ';
  });

  for (let round = 0; round < 3 && TYPE_AT_END.test(rest); round += 1) {
    rest = rest.replace(TYPE_AT_END, (match, word) => {
      const before = rest.slice(0, rest.length - match.length);
      if (word === '习题' && /(?<=[\u4e00-\u9fff])[A-Za-z0-9]$/u.test(before)) return match;
      set('type', TYPE_WORDS[word]);
      return ' ';
    });
  }
  rest = rest.replace(new RegExp(`(?:${SOLUTION_WORDS})\\s*$`, 'u'), () => {
    set('solution', 'yes');
    return ' ';
  });

  rest = rest.replace(/([\u4e00-\u9fff]{2,4})(?:老师|教授)班?/gu, (match, name) => {
    if (TEACHER_STOP.has(name) || TEACHER_NAME_REJECT.test(name)) return match;
    set('teacher', name);
    return ' ';
  });

  const terms = [];
  for (const part of rest.split(/\s+(?:和|与|及|跟|或|或者|还是|以及)\s+/u)) {
    const kept = [];
    for (const token of part.split(/\s+/u)) {
      if (!token) continue;
      if (VALUE_LABELS.term[token]) {
        set('term', token);
      } else if (TYPE_WORDS[token]) {
        set('type', TYPE_WORDS[token]);
      } else if (!FILLER_TOKENS.has(token)) {
        kept.push(token);
      }
    }
    const term = tidyTerm(kept.join(' '));
    if (term) terms.push(term);
  }
  return terms;
}

/**
 * 解析关键词：返回课程词、识别出的筛选条件与互相矛盾的条件。
 * - terms：按逗号或换行分开的课程词，保留等级后缀、加号与前导 0；
 * - filters：只含识别到的非空条件（type、year、exam_kind、exam_form、access、solution、term、
 *   format、teacher、source、text、since、direct），取值与页面筛选项一致；
 * - conflicts：同一维度出现两个不同取值，或年份与起始年份矛盾时，给出可直接展示的中文提示。
 * 相邻年份区间按学年处理，不作为公历年份。
 */
export function parseIntent(query) {
  const text = typeof query === 'string' ? query.normalize('NFKC') : '';
  const filters = {};
  const labels = {};
  const conflicts = [];
  const set = (key, value) => {
    if (key in labels) {
      if (labels[key] !== value) {
        const show = (item) => VALUE_LABELS[key]?.[item] ?? item;
        conflicts.push(`${FIELD_LABELS[key]}同时要求「${show(labels[key])}」和「${show(value)}」`);
      }
      return;
    }
    labels[key] = value;
    filters[key] = value;
  };

  const terms = [];
  for (const segment of text.split(/[,、;\n\r]+/u)) {
    if (segment.trim()) terms.push(...parseSegment(segment, set));
  }

  if (filters.year && filters.since) {
    const year = filters.year === 'unknown' ? null : Number(filters.year);
    if (year === null || year < Number(filters.since)) {
      conflicts.push(
        `年份条件冲突：「${filters.year === 'unknown' ? '年份未知' : `${filters.year} 年`}」与「${filters.since} 年以来」不能同时满足`,
      );
    }
  }
  return { terms, filters, conflicts };
}

/* ------------------------------ 资料匹配 ------------------------------ */

const FORMAT_BY_EXTENSION = new Map([
  ['pdf', 'pdf'],
  ['png', 'image'],
  ['jpg', 'image'],
  ['jpeg', 'image'],
  ['gif', 'image'],
  ['webp', 'image'],
  ['svg', 'image'],
  ['bmp', 'image'],
  ['zip', 'zip'],
  ['rar', 'zip'],
  ['7z', 'zip'],
  ['tar', 'zip'],
  ['gz', 'zip'],
  ['tgz', 'zip'],
  ['bz2', 'zip'],
  ['xz', 'zip'],
  ['c', 'code'],
  ['cc', 'code'],
  ['cpp', 'code'],
  ['h', 'code'],
  ['hpp', 'code'],
  ['java', 'code'],
  ['py', 'code'],
  ['m', 'code'],
  ['mm', 'code'],
  ['s', 'code'],
  ['asm', 'code'],
  ['v', 'code'],
  ['vhd', 'code'],
  ['sv', 'code'],
  ['js', 'code'],
  ['ts', 'code'],
  ['ipynb', 'code'],
]);
const CODE_HOSTS = new Set([
  'github.com',
  'raw.githubusercontent.com',
  'gist.github.com',
  'gitlab.com',
  'gitee.com',
  'bitbucket.org',
  'gitcode.com',
  'gitcode.net',
]);
const SEASON_VALUES = Object.freeze({
  spring: '春',
  summer: '夏',
  fall: '秋',
  autumn: '秋',
  winter: '冬',
  春: '春',
  夏: '夏',
  秋: '秋',
  冬: '冬',
});

function locations(resource) {
  return Array.isArray(resource?.locations) ? resource.locations : [];
}

function parseUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

function hasFileExtension(segment) {
  const index = segment.lastIndexOf('.');
  return (
    index > 0 &&
    index < segment.length - 1 &&
    FILE_EXTENSIONS.has(segment.slice(index + 1).toLowerCase())
  );
}

function pathSegments(url) {
  let pathname = url.pathname;
  try {
    pathname = decodeURI(pathname);
  } catch {
    // 非法百分号编码时保留原路径比较。
  }
  return pathname.split('/').filter(Boolean);
}

/** 末段带文件扩展名、且更早层级没有文件扩展名时才算具体文件；代码托管站的 blob 页是文件页而非直链。 */
function isDirectFileUrl(value) {
  const url = parseUrl(value);
  if (!url) return false;
  const segments = pathSegments(url);
  if (segments.length === 0 || !hasFileExtension(segments[segments.length - 1])) return false;
  if (segments.slice(0, -1).some(hasFileExtension)) return false;
  return !CODE_HOSTS.has(url.host.toLowerCase()) || !segments.includes('blob');
}

function urlFormat(url) {
  const segments = pathSegments(url);
  const extension = segments.length
    ? segments[segments.length - 1].split('.').pop().toLowerCase()
    : '';
  const known = FORMAT_BY_EXTENSION.get(extension);
  if (known) return known;
  if (FILE_EXTENSIONS.has(extension)) return null;
  return CODE_HOSTS.has(url.host.toLowerCase()) ? 'code' : null;
}

function resourceFormats(resource) {
  const formats = new Set();
  for (const location of locations(resource)) {
    for (const value of [location?.download_url, location?.page_url, location?.download_page]) {
      const url = parseUrl(value);
      const format = url ? urlFormat(url) : null;
      if (format) formats.add(format);
    }
  }
  return formats;
}

function resourceUrls(resource) {
  return locations(resource).flatMap((location) => [
    location?.page_url,
    location?.download_page,
    location?.download_url,
  ]);
}

function validYear(value) {
  const year = Number(value);
  return Number.isInteger(year) && year >= 1900 && year <= 2100 ? year : null;
}

/** 只接受已登记的公历年。 */
function calendarYears(resource) {
  const coverage = resource?.coverage ?? {};
  const years = [];
  for (const raw of Array.isArray(coverage.years) ? coverage.years : []) {
    const year = validYear(raw);
    if (year !== null && !years.includes(year)) years.push(year);
  }
  return years.sort((a, b) => b - a);
}

function examField(resource, field, value) {
  const actual = resource?.coverage?.[field];
  if (value !== 'unknown') return actual === value;
  if (actual === 'unknown') return true;
  const examLike =
    normalizeResourceType(resource?.type) === 'exams' ||
    typeof resource?.coverage?.exam_kind === 'string' ||
    typeof resource?.coverage?.exam_form === 'string';
  return (actual === null || actual === undefined || actual === '') && examLike;
}

function solutionState(resource) {
  const flag = resource?.coverage?.has_solutions;
  if (flag === true) return 'yes';
  if (flag === false) return 'no';
  return locations(resource).some((location) => location?.role === 'solution') ? 'yes' : 'unknown';
}

function resourceTerms(resource) {
  const explicit = resource?.term ?? resource?.coverage?.term;
  if (typeof explicit === 'string' && SEASON_VALUES[explicit])
    return new Set([SEASON_VALUES[explicit]]);
  if (Array.isArray(explicit)) {
    const mapped = explicit.map((value) => SEASON_VALUES[value]).filter(Boolean);
    if (mapped.length) return new Set(mapped);
  }
  const text = [resource?.title, resource?.notes, resource?.coverage?.note]
    .filter((value) => typeof value === 'string')
    .join(' ');
  const terms = new Set();
  for (const match of text.matchAll(/(?:19|20)\d{2}\s*年?\s*[-—]?\s*([春夏秋冬])/gu))
    terms.add(match[1]);
  for (const match of text.matchAll(/([春夏秋冬])\s*(?:季|学期)/gu)) terms.add(match[1]);
  for (const match of text.matchAll(
    /([春夏秋冬])\s*(?:期末|期中|小测|测验|考试|试题|试卷|真题|作业|习题|卷)/gu,
  )) {
    terms.add(match[1]);
  }
  // 校历惯例：第一学期为秋季、第二学期为春季、第三学期为夏季。
  for (const match of text.matchAll(/第\s*([一二三])\s*学期/gu)) {
    terms.add({ 一: '秋', 二: '春', 三: '夏' }[match[1]]);
  }
  return terms;
}

function joinText(values) {
  return values
    .filter((value) => typeof value === 'string' && value)
    .map(compact)
    .filter(Boolean)
    .join('\n');
}

function teacherText(resource) {
  const teacher = resource?.coverage?.teacher;
  return joinText([
    ...(Array.isArray(teacher) ? teacher : [teacher]),
    resource?.coverage?.class_label,
    resource?.coverage?.class_name,
    ...(Array.isArray(resource?.authors) ? resource.authors : []),
    resource?.title,
  ]);
}

function sourceText(resource) {
  const hosts = resourceUrls(resource)
    .map(parseUrl)
    .filter(Boolean)
    .map((url) => url.host.toLowerCase());
  return joinText([
    ...(Array.isArray(resource?.source_names) ? resource.source_names : []),
    ...locations(resource).flatMap((location) => [location?.source_id, location?.attribution]),
    ...hosts,
  ]);
}

function contentText(resource) {
  return joinText([
    resource?.title,
    resource?.notes,
    resource?.coverage?.note,
    ...(Array.isArray(resource?.authors) ? resource.authors : []),
  ]);
}

const RESOURCE_TESTS = Object.freeze({
  type: (resource, value) => normalizeResourceType(resource?.type) === normalizeResourceType(value),
  year: (resource, value) => {
    const years = calendarYears(resource);
    if (value === 'unknown') return years.length === 0;
    const wanted = validYear(value);
    return wanted !== null && years.includes(wanted);
  },
  exam_kind: (resource, value) => examField(resource, 'exam_kind', value),
  exam_form: (resource, value) => examField(resource, 'exam_form', value),
  access: (resource, value) =>
    locations(resource).some((location) => (location?.access || 'unknown') === value),
  solution: (resource, value) => solutionState(resource) === value,
  term: (resource, value) => resourceTerms(resource).has(value),
  format: (resource, value) => resourceFormats(resource).has(value),
  teacher: (resource, value) => teacherText(resource).includes(compact(value)),
  source: (resource, value) => sourceText(resource).includes(compact(value)),
  text: (resource, value) => contentText(resource).includes(compact(value)),
  since: (resource, value) => {
    const since = validYear(value);
    return since !== null && calendarYears(resource).some((year) => year >= since);
  },
  direct: (resource, value) =>
    value === '1' && locations(resource).some((l) => isDirectFileUrl(l.download_url)),
  academic: (resource, value) =>
    resource.coverage?.academic_years?.includes(value.replace('—', '-')),
  until: (resource, value) => calendarYears(resource).some((year) => year <= Number(value)),
});

/**
 * 资料是否同时满足全部非空条件；空值、`all` 与未知维度一律忽略（学年、主题等由调用方自行处理）。
 * - year：只命中已确认公历年；`unknown` 表示没有公历年，另用 academic 查询学年；
 * - solution：`yes` 为明确含解答（含登记了配套解答入口的资料），`no` 为明确无解答，`unknown` 为待确认；
 * - term：优先取结构化的学期字段，否则只在标题与说明里找「年份 + 季节」「春季学期」「第 N 学期」等明确写法；
 * - format / direct：由入口 URL 的扩展名与代码托管站判断，不从标题猜测。
 */
export function matchesResource(resource, filters) {
  if (!resource || typeof resource !== 'object') return false;
  const conditions = filters && typeof filters === 'object' ? filters : {};
  if (
    conditions.since &&
    conditions.until &&
    !calendarYears(resource).some(
      (y) => y >= Number(conditions.since) && y <= Number(conditions.until),
    )
  )
    return false;
  if (conditions.access || conditions.direct || conditions.format) {
    if (
      !locations(resource).some((l) =>
        ['access', 'format', 'direct'].every(
          (key) =>
            !conditions[key] ||
            conditions[key] === 'all' ||
            RESOURCE_TESTS[key]({ ...resource, locations: [l] }, conditions[key]),
        ),
      )
    )
      return false;
  }
  for (const [key, raw] of Object.entries(conditions)) {
    if (!Object.hasOwn(RESOURCE_TESTS, key) || ['access', 'format', 'direct'].includes(key))
      continue;
    const test = RESOURCE_TESTS[key];
    if (!test) continue;
    const value =
      typeof raw === 'string'
        ? raw.trim()
        : raw === null || raw === undefined
          ? ''
          : String(raw).trim();
    if (!value || value === 'all') continue;
    if (!test(resource, value)) return false;
  }
  return true;
}

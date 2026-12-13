/**
 * 课程简称与英文缩写表：检索同义词，不是课程等价关系。
 *
 * 键是查询里可能出现的叫法，值是课程名应当以其开头的片段。
 * 整词命中，也允许「数分 B1」这类明确等级。别名不参与课号匹配。
 */

/** 比较用宽松键：NFKC + 小写 + 去掉全部空白与括号；保留 `+`、数字、等级字母与汉字。 */
export function normalizeLooseText(value) {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s()\[\]{}【】〔〕〈〉]+/gu, '');
}

/** 简称 → 课程名开头片段；片段按宽松键比较。 */
export const COURSE_ALIASES = Object.freeze({
  数分: ['数学分析'],
  线代: ['线性代数'],
  高数: ['数学分析', '微积分'],
  概统: ['概率论与数理统计', '概率论', '数理统计'],
  大物: ['大学物理'],
  普物: ['大学物理'],
  普化: ['普通化学'],
  计组: ['计算机组成'],
  计网: ['计算机网络'],
  软工: ['软件工程'],
  数模: ['数学建模'],
  实变: ['实分析'],
  抽代: ['近世代数', '代数结构'],
  抽象代数: ['近世代数'],
  热统: ['热力学与统计物理', '统计力学'],
  模电: ['模拟与数字电路', '模拟集成电路'],
  数电: ['数字电路', '数字逻辑电路', '模拟与数字电路'],
  固物: ['固体物理'],
  分化: ['分析化学'],
  生化: ['生物化学', '化学生物学'],
  分生: ['分子生物学'],
  马原: ['马克思主义基本原理'],
  毛概: ['毛泽东思想'],
  军理: ['军事理论'],
  材力: ['材料力学'],
  自控: ['自动控制'],
  网安: ['网络安全', '信息安全'],
  os: ['操作系统'],
  dsp: ['数字信号处理'],
  nlp: ['自然语言处理'],
  ml: ['机器学习'],
  cv: ['计算机视觉'],
  cg: ['计算机图形学'],
  db: ['数据库'],
  ai: ['人工智能'],
  oop: ['面向对象'],
  iot: ['物联网'],
  crypto: ['密码学'],
  calc: ['微积分'],
  arch: ['计算机体系结构'],
  algo: ['算法'],
});

const aliases = new Map(Object.entries(COURSE_ALIASES));

export function matchCourseAlias(name, query) {
  const level = query.match(/^([\u4e00-\u9fff]+)([abh]\d?\+?|i{1,3})$/u);
  const targets = aliases.get(level ? level[1] : query);
  if (!targets) return false;
  return targets.some((target) => (level ? name === target + level[2] : name.startsWith(target)));
}

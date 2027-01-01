# 开发与数据契约

站点使用 Node.js >= 24、ESM，零第三方运行依赖。站点为原生 HTML / CSS / JS，构建产物为纯静态文件。

协作流程见 [协作流程](workflow.md)，跨轮次待办见 [GitHub Project「也西书架」](https://github.com/users/TwinJades/projects/1)。

## 项目范围与边界

- 目录覆盖 2025 秋、2026 春、2026 夏和 2026 秋官方本科开课，按课号合并；36 个学科标签用于检索，不是官方分类。「暂未收录」只表示本站索引未收录。
- [正式站点](https://twinjades.github.io/USTC_Study_Materials_Navigation/)由 GitHub Actions 从 `main` 发布。只登记稳定原站入口，不托管文件、不保存临时签名、不绕过登录。教材与参考书是补充资料，不等于学校指定教材。
- 首页读取构建生成的轻量索引，课程详情只读取当前课号的数据。页面使用相对路径，兼容子路径部署。

## 目录结构

```
site/                        页面源文件
  index.html                 首页搜索与筛选
  course.html                课程详情（course.html?code=…）
  assets/app.mjs             DOM 渲染与 URL 状态
  assets/search.mjs          纯搜索与筛选函数（浏览器与 Node 测试共用）
  assets/course-search.mjs   增强检索纯函数（课程拼音/错字建议与资料级检索，复用 search 与简称表）
  assets/mode.mjs            简洁 / 详细模式与浅色 / 深色 / 跟随系统主题
  assets/announcements.mjs   公告栏（近期更新与相关项目）
  assets/health-evidence.mjs 外链健康证据分类（构建与前端共用）
  assets/style.css           全站样式
scripts/
  collect-courses.mjs        采集四个固定学期的官方本科开课
  collect-traffic.mjs        采集 GitHub Traffic 与 GoatCounter 统计快照
  archive-traffic.mjs        每日归档已结束 UTC 日的仓库访问计数
  validate.mjs               离线数据验证（支持严格模式）
  build.mjs                  校验 → 分区 → 来源文档 / sources.html / Agent JSON → dist
  serve.mjs                  仅绑定 127.0.0.1:4173 的本地预览服务器
  monitor.mjs                外链健康检查与 GitHub 资料库文件变化监控
  lib/data.mjs               数据加载、枚举、校验、分区与采集共用 API
  lib/link-coverage.mjs      监控记录向站点引用 URL 的覆盖投影
  lib/link-health.mjs        公开 URL 安全预检与 HTTP 检查
  lib/github.mjs             GitHub 只读文件树与 Issue / Contents API 客户端
tests/                       隔离 fixture 的单元、监控与浏览器回归测试
data/                        正式索引与生成分区（见下）
skills/                      Agent 检索 Skill
mcp/                         独立的 Agent MCP 服务
docs/sources-and-search.md   构建生成：来源、检索记录与致谢
.github/workflows/           PR 校验、Pages 部署、周维护与每日流量归档
```

`data/with-resources/`、`data/without-resources/`、`data/agent/`、`docs/sources-and-search.md` 与 `dist/`（含 `dist/sources.html`）由 `npm run build` 生成。构建只增删这些自有目录内的产物，本次未生成的文件会被清理；这些目录请勿手工修改或搬动。

## 代码格式

仓库固定 Prettier 的版本，用它整理手写的 JS、HTML、CSS、YAML、Markdown 和 JSON。用 `npm ci` 安装开发依赖。`npm run format` 会改写文件，`npm run format:check` 只检查。规则是两个空格缩进、LF 换行、文件末尾留一个换行。

`.prettierignore` 排除构建产物、本地数据快照、npm 锁文件和 JSONL 日志。检索日志 `data/research-log.jsonl` 仍是每行一条记录。生成的 Agent JSON 由构建脚本按 UTF-8、两个空格缩进和末尾换行写出，不用手动排版。

## 数据文件

| 文件                        | 结构与约束                                                                                                                                                           |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `data/courses.json`         | `[{code, name}]`，仅此两字段，按 `code` 升序；保留前导零与 `+`                                                                                                       |
| `data/course-metadata.json` | 以课号为键：`{kind, tags, basis_url, basis_note}`；`kind` 为 `common / general / professional`，`tags` 为非空学科 ID 数组                                            |
| `data/tags.json`            | `[{id, label}]`，须匹配 `data.mjs` 内置学科枚举（未使用标签会触发告警），禁止 `other / 其他`                                                                         |
| `data/resources.json`       | 正式资料条目数组，结构与规则见下                                                                                                                                     |
| `data/sources.json`         | `[{id, name, url, maintainer, kind, github, notes}]`；`kind` 为 `repository / website / index / tool / stub / mirror`，`github` 为 `{owner, repo, branch}` 或 `null` |
| `data/research-log.jsonl`   | 每行一条实际检索记录，11 个字段见下                                                                                                                                  |
| `data/monitoring.json`      | `monitoring-data` 分支的当前快照（本地同路径由 `.gitignore` 忽略）；`links` 存逐 URL 检查结果，`repositories` 以 `source_id` 为键存文件基线                          |

资料条目示例：

```json
{
  "id": "稳定字符串",
  "course_codes": ["MATH1001"],
  "type": "exams",
  "title": "2020 期末（含解析）",
  "authors": ["公开署名"],
  "notes": "简要核验摘要",
  "coverage": {
    "years": [2020],
    "exam_kind": "final",
    "exam_form": "original",
    "has_solutions": true,
    "evidence_url": "https://example.org/ustc/math/2020-final#page=1",
    "note": "依据卷面页眉与来源目录核验；仅确认可见年份、卷别与解答有无"
  },
  "locations": [
    {
      "source_id": "source-id",
      "page_url": "https://example.org/ustc/math/2020-final",
      "download_page": null,
      "download_url": null,
      "access": "public",
      "license_note": "仅链接原页面；具体授权以原页面声明为准",
      "attribution": "课程组公开署名（见原页面）"
    }
  ],
  "verified_at": "2026-11-18"
}
```

- `type`：`exams / homework / study / books / projects`。`books` 仅收权利方公开提供、免登录免费获取的完整教材 PDF，须至少登记一个直接 `.pdf` 链接且所有位置均为 `public`。
- `exams` 的 `exam_kind` 为 `midterm / final / mixed / unknown`，`exam_form` 为 `original / recollection / practice / unknown`，`has_solutions` 为 `true / false / null`。小测归 `homework`，保留 `exam_kind: "quiz"`、`exam_form`（枚举值或 `null`）与 `has_solutions`；其余资料（含非小测作业）三项均置 `null`。
- `access`：`public / login / campus / paid / unknown`。可选字段 `locations[].page_kind` 为 `directory / file / page`，分别标明资料目录、文件页面与原始页面；禁止将目录填入 `download_url`。
- 需登录来源（如 `ustc-mooc`）仅导航公开课程页并标 `access: "login"`。评课社区登录附件例外（`source_id: "icourse-club"`、`access: "login"`、`page_kind: "page"`）要求 `page_url` 指向匿名可定位的具体 `#review-` 原帖，`download_url` 与 `download_page` 置 `null`，仅登记原帖地址与可选摘要（禁止保存登录后直链、凭据或文件副本）；若仅按附件名核对，须在 `coverage.note` 中写明。
- `locations[].license_note` 须为非空字符串，`locations[].attribution` 须为字符串（不可为 `null`，留空触发告警）；`coverage.note` 记录核验范围与依据。
- 文件取样摘要对象格式为 `{sha256, bytes, checked_at}`：`sha256` 须为原始文件完整字节的 64 位小写十六进制值，`bytes` 为正整数，`checked_at` 为 `YYYY-MM-DD`；链接变更时须同步删除或重采。可选字段 `locations[].file_snapshot` 用于 `access: "public"` 且有 `download_url` 的条目；`locations[].attachment_snapshots` 为按 `sha256` 升序去重的非空数组，仅用于 `icourse-club` 需登录原帖（`access: "login"`、`page_kind: "page"`、无 `download_url / download_page / file_snapshot / role`、`page_url` 匹配 `https://icourse.club/course/<id>/#review-<id>`）。两者均仅在详情页详细模式展示。
- 作业、习题与小测可选 `exercise_source`（仅写已核实出处）。明确对应、免登录的解答可用 `locations[].role: "solution"`（仅限 `type: "homework"` 且 `access: "public"`），与题面合并为一条资料，同时仍须保留不带该角色的主入口。详情页两种模式均显示配套解答，监控照常检查其 URL。
- `coverage.years` 仅写已确认公历年份；可选 `coverage.academic_years` 用 ASCII `YYYY-YYYY` 记录学年（结束年为开始年 + 1），仅知学年时保持 `years: []`。
- `verified_at` 记录最近一次实际核对原站或资料原件的日期。仅根据已有记录补录开课年、整理字段或改写说明时保留原日期，在 `coverage.note` 注明依据。
- 可选 `coverage.offering_year` 是已核实的开课公历年（1900–2100 的整数）。2024 秋在 2025 年 1 月考试仍为 2024。仅知学年、学期有争议或涵盖多个开课年的资料不填；MCP 的 `year` 只匹配开课年，不使用考试年份代替。
- 去重规则：仅当完整文件 SHA-256 相同且课程、类型与覆盖信息一致时由 `mergeExactMirrors` 合并去重（不同字节的题面、答案与补页分别保留或作为配套入口）。来源优先级依次为集中目录 / 成套仓库 / 专题站、有证据的一手入口、聚合站（如 `feixu`、数理往年试卷站、`guch8017/USTC_CS_EXAM`）。
- 工具、空壳、无增量镜像与受阻项仅入检索记录；校验与构建均拒绝引用 `tool / stub` 来源的正式资料。

检索记录格式（`data/research-log.jsonl`）：

```json
{
  "id": "唯一字符串",
  "date": "2026-11-18",
  "scope": "course",
  "channel": "github",
  "course_codes": ["MATH1001"],
  "source_ids": ["source-id"],
  "query": "实际查询词",
  "url": "https://…",
  "checked_scope": "实际打开的目录、文件或分页范围",
  "outcome": "reviewed",
  "notes": "受阻原因、署名或许可边界"
}
```

- `scope`：`source / course / query`；`channel`：`github / icourse / web / catalog`；`outcome`：`reviewed / no_relevant_result / candidate / duplicate / tool / stub / blocked`。
- 每门课程的 GitHub、评课社区与公开网页路径，各有一条 `reviewed / no_relevant_result / blocked` 记录才算记录齐全；`blocked` 表示受阻，不是零结果。

历史核验记录见 [`data/research-log.jsonl`](../data/research-log.jsonl)，按 ID 前缀查找：`feixu-review-`（我的科大）、`homework-review-`（作业与解答）、`oldindex-`（旧试卷索引）、`ustcgit-`、`ustcguide-`、`ustc-cs4005-huang-`（定向来源核验）。

## 构建与校验

```sh
npm run collect:courses
npm run validate
npm run validate -- --strict-research
npm run validate -- --strict-research --require-monitoring
npm run build
npm run serve
npm test
npm run monitor -- --dry-run
npm run monitor -- --write-local
npm run monitor -- --load-published
npm run monitor -- --publish
```

- `validate`：离线检查重复代码 / ID、悬空引用、未知枚举、必需值空白、类别互斥与学科标签；默认将三路径未齐记为警告，`--strict-research` 升级为错误。
- `build`：先执行非严格校验，通过后生成分区、`docs/sources-and-search.md`、`data/agent/`、页面数据与全部站点文件（输出无构建时间戳，排序稳定）。
- 发布工作流在构建前从 `monitoring-data` 加载快照并执行 `npm run validate -- --strict-research --require-monitoring`；本地与普通 PR 支持离线构建。
- `dist/data/site/index.json` 供首页搜索：列出课号、课名、分类、标签、收录状态、分类型计数与试题公历年份，附全站汇总与访问统计，不含单条资料明细。
- `dist/data/site/resources.json` 供首页「搜资料」按需读取：紧凑的全站资料检索投影（`id`、归属课号 `codes`、类型 `type`、标题 `title`，以及非空的已确认公历年 `years`、卷别 `ek`、含解答标记 `sol` 与署名 `by`），不含入口列表与长说明。首页首屏不请求它，只在进入资料模式后按需获取一次并在当前页面复用；不改变 `data/agent/` 接口。
- `dist/data/site/courses/<文件名>.json` 供详情页：每门课一个独立文件，含该课的资料、所需标签和来源名称、相关外链检查结果及页脚统计。文件名用 `encodeURIComponent` 编码归一化后的课号（NFKC、折叠空白、转小写），经 HTTP 读取时将文件名再编码一次。
- 不再发布旧的 `dist/data/catalog.json`。浏览器使用上述页面文件，外部程序使用下文列出的 `data/agent/` 接口。

## Agent 与程序读取

这些 JSON 都在仓库的 `data/agent/` 下，构建时会复制到 `dist/data/agent/`。不用克隆仓库，也可以从发布站点的 `data/agent/` 读取这些文件。每份文件都有 `schema_version`。

- `index.json`：查全部课号、课名和收录状态。
- [`course-counts.json`](https://twinjades.github.io/USTC_Study_Materials_Navigation/data/agent/course-counts.json)：查各门课有几条资料，只列已有资料的课号。例如 `{"schema_version":1,"counts":{"MATH1006":71}}` 表示 `MATH1006` 有 71 条资料。
- [`course-hashes.json`](https://twinjades.github.io/USTC_Study_Materials_Navigation/data/agent/course-hashes.json)：按原始课号（如 `PHYS1008B+`）列出对应 `courses/<文件名>.json` 完整文件字节的 SHA-256，覆盖全部课程（含 `has_resources: false`）。例如 `{"schema_version":1,"hashes":{"001001":"<64 位小写十六进制>"}}`。清单随构建稳定输出、不含时间戳；即使资料条数不变，题面、来源或附件等任意字节修改也会改变哈希，下游可据此只重新请求新增或哈希变化的课程 JSON。
- `courses/<文件名>.json`：已知课号时，直接读取这门课的正式资料、出处、入口和来源名称。

文件名规则为 `encodeURIComponent(code) + '.json'`（如 `229001.json`、`PHYS1008B%2B.json`）；经 HTTP 读取时路径须再编码一次（如 `PHYS1008B%252B.json`）。`download_url` 仅在确实登记时有值，禁止由 `page_url` 推断拼接；`has_resources: false` 表示暂未收录。

`course-counts.json` 只记录资料条数，不能识别条数不变的内容修改；需要判断单课文件是否变化时使用 `course-hashes.json`。评课社区从 GitHub Pages 一次读取 `course-counts.json`，不再逐门课请求 JSON（[评课社区 #91](https://github.com/USTC-iCourse/ustc-course/pull/91)）。这些文件的公开地址和字段含义不随站内页面拆分而变。

交互指引见 [查找中科大课程资料 Skill](../skills/ustc-course-materials/SKILL.md)。

公开 JSON 可用于按需查询。持续集成、镜像或再发布受保护的索引内容前，请按[许可声明](../LICENSE)申请授权；站点同步发布该声明至 `data/LICENSE.txt`。既有集成按已取得的许可或合作约定执行。

[`mcp/`](../mcp/) 是独立的 stdio 服务，按需读取上述公开 JSON，不参与站点构建。安装见 [MCP 接入说明](yexi-bookshelf-mcp.md)；在仓库根目录运行 `npm --prefix mcp ci` 和 `npm --prefix mcp test` 可验证工具注册及查询。

## 搜索与 URL 参数

`site/assets/search.mjs` 为纯函数模块（无 DOM 与网络依赖）。匹配优先级：精确代码 → 精确名称 → 前缀 → 包含，同级按代码排序；匹配时代码与名称均大小写不敏感，名称经 NFKC 与空白归一化并保留 `A / B / H` 等级后缀。`course.html?code=` 经 `URLSearchParams` 编码，`PHYS1008B+` 以 `%2B` 传输。

筛选维度间取交集（AND），学科标签组内取并集（OR）；资料类型与试题年份须由同一条资料满足。

首页课程搜索在 `filterCourses` 之上调用 `site/assets/course-search.mjs` 的 `searchCourses`：基础 `matchQuery` / `filterCourses` 契约不变（不展开拼音、不做多词匹配），增强层复用同一份 `course-aliases.mjs` 简称表，仅在基础匹配未命中时对拉丁输入补充拼音全拼/首字母匹配（`ü` 与 `v` 互通），并在课程无结果时提供错字建议与「在资料中搜索」恢复入口。资料结果链接到 `course.html?code=…#res-…`（锚点由 `resourceAnchorId` 计算）；若目标卡片被课程页记住的快捷过滤隐藏，课程页会先恢复显示再定位。

`scope` 由首页交互层读写（`courses` 默认且不写入地址栏，`resources` 为资料级检索），不放进 `parseFilters` 返回对象以保持其字段契约稳定。资料模式下：精确课号与 `course-aliases.mjs` 简称限定课程范围（多个课程条件取并集），其余词全部保留为资料文本关键词取交集（匹配标题、卷别标签与署名），因此 `MATH1001 光学` 不会丢「光学」；4 位年份词只匹配已确认公历年（多个年份词取或），「解答 / 答案 / 含解答」筛选含解答或配套解答入口的资料；页面资料类型与试题年份下拉框直接过滤到同一条资料。

| 参数     | 取值                                                                                                           |
| -------- | -------------------------------------------------------------------------------------------------------------- |
| `q`      | 课程代码或名称；资料模式下为课程限定词与资料关键词组合                                                         |
| `page`   | 目录页码，从 1 开始；筛选变更回到第一页                                                                        |
| `kind`   | `all / common / general / professional`                                                                        |
| `tag`    | 可重复；学科 ID                                                                                                |
| `type`   | `all / exams / homework / study / books / projects`；旧 `lectures / notes / open_book / guides` 解析为 `study` |
| `year`   | 仅 `type=exams` 时生效：四位公历年份或 `unknown`                                                               |
| `status` | `all / with / without / none`（`none` 表示两项均未勾选，返回零结果）                                           |
| `scope`  | `courses / resources`，默认 `courses`（首页层管理）                                                            |

未知参数或枚举值忽略，旧 `access` 参数自动从地址栏清理。表单提交写入 `pushState`，输入或勾选使用 `replaceState`。外链仅允许 `http / https`。

## 页面与改版约束

- 首页两种模式的课程卡片保留课号、课名、收录状态、类别、标签、资料计数和已知试题年份。模式切换不改变筛选结果或页码；两项收录状态都取消时，显示恢复指引。
- 网页检索忽略全半角、空格及括号差异，直接匹配后补充常用课程简称和英文缩写。课程页初次不选「仅看含解答」，用户主动选择仍记住。简洁模式优先使用未确认失效的入口；评课社区不同 `#review-` 原帖各自保留。
- 构建生成的 `docs/archive/` 保存来源、课程清单和完整检索记录分片，勿手改。来源页按需读取 `dist/data/archive/` 的清单与匹配记录。
- 课程详情只显示非空分类；没有资料时只显示一个空态。仅核实到学年的资料按学年显示，修正归属或标签时保留原资料 ID。
- 「原始页面」是来源介绍或原帖，「文件页面」是原站文件详情或预览，「打开文件」直达文件但可能由浏览器预览，「前往原站」用于无法确认直达文件的下载页。简洁模式保留首个登记的原始出处和最直接入口（直链优先，其次文件页），同一网址只显示一次。
- 详细模式保留其他入口和核验依据，显示已取样文件的 SHA-256、字节数和取样日期；仅有目录或预览页的入口不显示哈希。配套解答在两种模式均可见。页面展示证据，不加「AI 已审核」徽章。
- 保留键盘操作、焦点提示、窄屏换行和筛选反馈。

## 资料复核

`node scripts/migration-audit.mjs --json` 的 `escalations` 列出证据冲突，`pending` 列出待核对的具体条目及原因，`review_queue` 为其总数。核验后在 `data/review/relations.json` 登记事实、配对或定案。`bindings` 以 `旧条目 ID#入口序号` 绑定实际入口，地址变动时暂停使用该记录并升审。`different_set` 只排除已比对的那一对，不能代替核对同年的其他题卷。教师明确留空用 `teacher: []`；卷面年份与文件名冲突时，`set.exam_year` 须与已登记年份吻合且有正文证据。每批核验过程及后续处置记在 `data/review/batches/`，不写入登录附件直链。

试验重整时，先用 `node scripts/migration-audit.mjs --case-log .task-work/cases.jsonl` 对账旧条目和入口。`--strict` 遇到未解决的证据冲突会失败。`npm run build -- --preview-materials` 只在本地网页预览按套合并及题解入口；原始资料、分区与 Agent 接口仍按旧条目输出。运行 `npm run build` 恢复普通页面。`data/review/` 记录配对、拆分和冲突，`data/evidence/` 按原始 URL 绑定核验结论。对账通过只表示旧记录都有去向，正文核验范围以对应证据为准。

- 旧考试清单与来源索引采用只读对账：凭卷头、正文、课程主页与文件内容确认归属与同卷关系；同卷保留既有资料 ID，本地摘录不作为公开来源。
- 「我的科大」按匿名公开目录分页遍历并按实际路径去重；入库前须核实文件内容、年份、归属与授权（HTTP 200 仅作可访问线索），且仅登记稳定文件页（不存临时签名链接）。
- 目录可访问、文件可读取、课程归属与授权分开核验。评课原帖匿名可定位、附件登录要求与外链巡检分开记录；同帖同类附件合为一条。教师专用答案、限校内发布的文件和来源不明的整书扫描不新增公开入口。
- 优先复核证据缺失、结论冲突或来源变更的旧条目。重点回归：`DMA23M`、`DMA23F`、`DMA24F` 归 `229001`；`001548` 复变函数 B 指向具体文件页；线代 B1 2026 春期末 `2026SLAB1Final.pdf` 保留大小写；Oscar Levin 教材是 `229001` 的补充参考。

## 本地服务器

`scripts/serve.mjs` 仅监听 `127.0.0.1:4173` 服务 `dist/`，只允许 `GET / HEAD`，不列目录、无 SPA 回退，拒绝 `..`、反斜杠、空字节及指向 `dist/` 之外的符号链接。

## 监控

本地用 `node scripts/quality-report.mjs` 查看重复文件、未取样的公开直链、未知访问方式和缺少署名等复核线索。加 `--json` 输出结构化结果；发现线索时退出码为 1，读取失败为 2。该工具不改写资料。

- `--dry-run`（默认）：只读运行，执行真实检查并打印报告，不写入本地或远端。
- `--write-local`：执行真实检查，仅写入本地 `data/monitoring.json`。
- `--load-published`：从 `monitoring-data` 获取并校验快照，剔除已下架来源基线后写入本地；缺失或校验失败时直接退出。
- `--publish`：写入固定 Issue 通知，基于起始文件 SHA 更新 `monitoring-data` 分支并同步本地快照（并发冲突时中止以保留远端更新，仅操作数据分支）。

外链与仓库检测规则：

- **HTTP 检查**：15 秒超时、总并发 4、按实际请求主机每域 1 并发；先 `HEAD`，不支持（`405 / 501`）时改用有限字节 `GET`；最多 5 跳，每跳重新校验公开 `http / https` 并将连接绑定到已校验 DNS 地址。`401 / 403 / 429`、登录跳转、超时、网络错误、5xx 记 `unknown`；`404 / 410` 记 `missing`；正常 2xx 且未识别登录 / 错误页记 `reachable`。
- **证据分类与投影**：`site/assets/health-evidence.mjs` 的 `classifyHealth` 将记录分为 6 类（`unchecked / preflight / no_response / auth / missing / responded`，对应「从未检查」「预检未放行」「请求无响应」「需登录或认证」「确认 404/410」「已响应」）；`scripts/lib/link-coverage.mjs` 将其投影到站点实际引用的 URL（未引用记录单列为历史条目）。若全部 URL 均停在安全预检且既有基线包含最终 HTTP 响应证据，写入模式保留原基线（`publish` 同时跳过 Issue 通知）。
- **GitHub 仓库监控**：仅读取登记的固定 `branch`；head 未变时跳过，变化时按 `path + SHA` 对比完整文件树（遇 `truncated` 逐子树拉取），写入固定 Issue「资料来源变化待核验」，通知分块全部成功后才推进对应基线。

## 测试

`npm test` 运行 `node --test`，基于隔离 fixture 与本地回环服务运行，完全独立于正式数据。`tests/data.test.mjs`、`tests/search.test.mjs`、`tests/monitor.test.mjs`、`tests/traffic-archive.test.mjs` 与 `tests/browser.test.mjs` 分别覆盖数据契约与合并、搜索与模板输出、外链监控、流量归档及双模式 / 公告栏浏览器回归。

- 改资料或数据契约：用 Node.js 24 或以上运行 `npm run validate -- --strict-research`、`npm test` 和 `npm run build`。
- 改界面：构建后用 `npm run serve` 打开实际页面检查。浏览器测试可通过 `CHROME_PATH` 或 `EDGE_PATH` 指定路径；确认实际运行而非跳过。课程页回归覆盖两种模式下题面与配套解答的文件摘要、日期和大小。
- 每轮 `tests/browser.test.mjs` 仅启动一次专用浏览器，连接或进程失败时整轮报错，不自动重启。每个用例创建独立站点和 BrowserContext，用例中的多个标签共用该上下文。新增用例统一使用 `openBrowserEnv`。
- Windows 上统一合并 `--disable-features`，禁用 `AutofillAiWalletPrivatePasses` 与 `AutofillAmbientAutofill`（[Chromium 541310282](https://issues.chromium.org/issues/541310282)、[562403601](https://issues.chromium.org/issues/562403601)）。先用 `node --test tests/browser-session.test.mjs` 检查参数和生命周期，不启动浏览器。首次实际回归仅在专用测试账户或虚拟机中执行，核对进程参数及安全事件 4625；出现失败认证立即停止。`npm test` 也包含真实浏览器测试。

## 部署路径

构建产物全量使用相对路径以兼容 GitHub Pages 项目子路径，并生成 `.nojekyll`；Pages 由 `actions/upload-pages-artifact@v3` 与 `actions/deploy-pages@v4` 部署。

vLab 内测版独立于 GitHub Pages：Node 24 下以 `YEXI_SELF_HOSTED=1` 构建，`npm run serve:vlab` 运行，`YEXI_STATS_DB` 指向发布目录外的绝对 SQLite 路径。`deploy/vlab` 定时同步 `main` 与 `monitoring-data`。每轮 Git 拉取单次限时 60 秒，失败最多重试两次；拉取、校验或构建失败均保留当前版本。

vLab 切换版本后检查首页、脚本、样式、课程数据（含带加号的课号）与 Agent 接口。检查失败则切换回上一个版本并重启，首次发布失败则停止服务。相对上一版，收录课程数或逐课资料总数下降超过 10% 时也会回退；可用 `YEXI_VLAB_MAX_DROP_PERCENT` 调整阈值。

## 访问统计

- **采集入口**：发布工作流在构建前运行 `scripts/collect-traffic.mjs`，优先使用 `TRAFFIC_TOKEN`（回退 `GITHUB_TOKEN`）拉取仓库 Traffic，配置 `GOATCOUNTER_SITE` 后网页上报浏览并同步拉取公开计数。
- **仓库统计快照**：Pages 发布 `data/repo-traffic.json`，仅含仓库昨日、近 14 天浏览量、UTC 昨日日期和采集时间。vLab 同步读取这份公开快照，不需要 GitHub 凭据；快照更新可独立触发 vLab 重建，暂不可用时沿用上一版。与 Pages 之间可能有发布和缓存延迟。
- **展示口径**：仓库与网站日浏览均显示同一个已结束 UTC 昨日并标注日期；接口缺失或计算无效时显示「暂无数据」（仅确认数值为 0 时显示 `0`）。GoatCounter `TOTAL` 查询至次日零点需扣除当日 `00:00 UTC` 小时桶；取数时间以北京时间展示。
- **隐私与上报边界**：构建输入 `data/traffic.local.json` 不入库。Pages 的网站浏览量由 GoatCounter 统计，vLab 的网站浏览量由本站 SQLite 统计，不混算。仅三类页面（`/`、`/course.html`、`/sources.html`）完整加载时上报，跳过查询参数与站内交互状态。
- **历史归档**：每日 `Archive repository traffic` 工作流将已结束 UTC 日的计数与独立访客数写入独立分支 `traffic-history` 的 `traffic-history.json`（独立分支仅含该归档文件，失败时保留既有历史，重抓可刷新窗口内修订值，且不影响 Pages 部署）。

## 收录链接与处理复用申请

- 资料提供者合作是请本站展示其原站链接；读者也可以推荐公开来源。维护者核实链接出处、归属、可用性和重复情况后录入索引；「推荐相关项目」同样只登记公开项目链接。资料文件仍由原站提供，不上传原件或凭据，不将提供链接视为文件转载许可。
- 复用申请只处理本站索引或项目文档，不替原站授权文件。先核对申请的内容、版本和用途是否已获许可；需要另行许可的，维护者协调相应权利人书面确认。只批准有权授权的范围，记录许可及覆盖范围，未获授权的部分不纳入。

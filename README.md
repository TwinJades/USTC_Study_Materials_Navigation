<p align="center">
  <img src="site/assets/logo.png" alt="也西书架 Logo" width="120">
</p>

# 也西书架

原名「中科大本科课程资料导航」，整理中国科学技术大学本科各门课程的公开学习资料——涵盖往年试题与解析、作业小测、讲义笔记、公开教材与大作业，按官方课号索引，直接指向原站入口。

本站只收录原站链接，不接收或托管试卷、讲义、教材等文件原件。点击链接后，在原站查看或下载。

## 也西书架的亮点

- **覆盖全、课号准**：覆盖 2025 秋—2026 秋四个学期 **1,100+** 门官方本科开课，已为 **400+** 门课程收录 **2,700+** 条公开资料，聚合 **160+** 个课程主页、开源仓库、评课社区原帖与「我的科大」公开来源。全站按官方课号精准归档并辅以 36 个学科标签，同名不同层次的课程（如数学分析 B1、大学物理 B+）清晰区分、互不混淆。
- **找试题特别顺手**：资料按「试题与解析、作业与小测、学习资料、教材与参考书、大作业」五类整理；往年试题按年份或学年分组展示，逐条标清期中 / 期末、原卷或回忆版以及是否附带解答，支持在课程页一键勾选「仅看含解答」「仅看免登录」，考前找卷更省时。
- **校内互通 + AI 原生**：已直接接入 USTC 评课社区与「我的科大」，逛评课或查共享目录时可一键跳到对应课程资料页；也可用 [Agent Skill](skills/ustc-course-materials/SKILL.md) 按课名或课号查资料。

## 在哪里用

- **[官方网站（GitHub Pages）](https://twinjades.github.io/USTC_Study_Materials_Navigation/)** / **[镜像站（VPS）](https://yexibookshelf.stoneyu.cn/)**：在线检索全部课程与资料，当前收录统计见站点首页与 [来源、检索记录与致谢](docs/sources-and-search.md)。
- **USTC 评课社区**：在 [USTC 评课社区](https://icourse.club/) 课程列表页（蓝色「课程资料」标签）与课程详情页「课程主页」下方，可直接跳转至对应课程页。
- **「我的科大」网页版**：打开 [「我的科大」网页版](https://wdkd.feixu.site/)，进入「学习 → 课程资料」，点击页面底部的「课程资料导航」即可直达本站。

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/icourse-entry.png" alt="USTC 评课社区课程页（数学分析 B1 · 叶盛）中的也西书架入口">
      <p align="center"><sub>USTC 评课社区课程页（数学分析 B1 · 叶盛）</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="assets/myustc-entry.png" alt="我的科大网页版课程资料页底部的课程资料导航入口">
      <p align="center"><sub>「我的科大」网页版（学习 → 课程资料）</sub></p>
    </td>
  </tr>
</table>

## 怎么用

### 网页端

1. **找课程**：输入课名、课号或常用简称（如「数分 B1」「线代」「OS」「DSP」）。点击「浏览全部」也能看到暂未收录的课程。右上角切到详细模式可按类别、学科和资料情况筛选。
2. **找试题**：在筛选区选择「试题与解析」后可继续按年份筛选；进入课程页可查看具体年份或学年、期中期末、原卷或回忆版以及是否附解答。
3. **查详细出处**：课程页默认简洁模式，保留出处与最直接的可用入口；切到详细模式可查看作者、全部入口、来源说明及已校验文件的 SHA-256 与大小。
4. **访问原站与补充线索**：标有「需登录」的评课社区条目直接跳转到原帖，登录评课社区后即可下载附件；遇到「暂未收录」的课程，表示本站暂未收录这门课的资料，欢迎随时补充。

### 我的书架与考前复习

搜索可以输入简称、拼音或多个课名，也能切换到资料检索。点课程或资料旁的收藏按钮，在「我的书架」里分组、记笔记、跟踪做题进度和导出复习清单。课程页可以按学年和卷别筛选，打开试卷矩阵定位原题。

收藏和笔记只保存在当前浏览器，换设备前请先导出备份。首页可自行开启离线缓存，只保存站内索引和浏览过的课程页，不下载第三方资料。需要跟踪新资料时，可在页脚选择课程订阅。

### 让 AI 帮你查

- 支持 MCP 的客户端：按[也西书架 MCP 安装说明](docs/yexi-bookshelf-mcp.md)接入，直接在对话里按课名或课号查资料。
- 支持 Skill 的客户端：安装或加载[查找中科大课程资料 Skill](skills/ustc-course-materials/SKILL.md)，例如问「帮我找 `MATH1006` 数学分析 B1 的往年期末卷」。
- 脚本或外部工具可按需读取 `data/agent/` 下的静态 JSON 接口，格式见[开发与数据契约](docs/development.md#agent-与程序读取)。

## 交流与贡献

- **中科大在校同学交流群**：QQ 群 `1135099242`，欢迎交流。资料投稿和[问题反馈](https://github.com/TwinJades/USTC_Study_Materials_Navigation/issues/new?template=report-problem.yml)请使用 GitHub。
- **提交资料链接**：欢迎资料提供者[提交原站链接，请本站收录](https://github.com/TwinJades/USTC_Study_Materials_Navigation/issues/new?template=suggest-source.yml)，也欢迎读者推荐公开来源。文件留在原站，请勿上传原件；收录后按你留下的署名致谢。
- **复用本站索引**：需要镜像、转载或持续集成本站受保护的链接索引或项目文档，请先[申请复用授权](https://github.com/TwinJades/USTC_Study_Materials_Navigation/issues/new?template=data-cooperation.yml)。

### 与本项目相关的项目

- [科大校园工作台（dsh-ustc-campus）](https://github.com/TwinJades/dsh-ustc-campus)：DeepSeek Harness（DSH）和词元工坊的非官方校园插件，可在 AI 对话中查也西书架的课程资料，也可查看课表、报名二课、提交作业和预约图书馆。
- [USTC Question Bank](https://github.com/DDNdles/USTC-Question-Bank)：参考也西书架等索引整理的本科课程题库，按课程和知识点组织题目与解析，提供 JSONL 数据。

[napgu](https://github.com/napgu) 为三门课做了期末复习网站，点击课名即可进入：

| 课程                                                        | 复习内容                                                     |
| ----------------------------------------------------------- | ------------------------------------------------------------ |
| [计算机系统概论 H（ICS）](https://ics-review.water555.com/) | 跟着 LC-3 指令逐步推演寄存器变化，做配套练习，回看错题。     |
| [电磁学 C](https://dianci-review.water555.com/)             | 查公式和适用条件，按专题练习 2021—2023 年期末真题。          |
| [数据结构 A](https://ds-review.water555.com/)               | 按重要性和难度选题，结合知识点讲解、历年真题和速记清单复习。 |

也欢迎[推荐相关项目](https://github.com/TwinJades/USTC_Study_Materials_Navigation/issues/new?template=suggest-project.yml)在站内公告栏展示。

## 文档与许可

- [贡献指南](CONTRIBUTING.md)：提交 Issue、发起 PR 与本地校验方式。
- [更新日志](CHANGELOG.md)：各阶段新增资料与功能记录。
- [开发与数据契约](docs/development.md)：项目范围、改版约束、数据字段、构建、监控与统计口径。
- [协作流程](docs/workflow.md)：看板认领、分支、PR 审核与合并规则。
- [来源、检索记录与致谢](docs/sources-and-search.md)：自动生成的全量来源、检索记录与外链状态。

项目代码采用 [MIT 许可](LICENSE)。`data/` 下的链接索引、`docs/` 下的项目文档及其站点发布副本不适用 MIT。查阅、按需查询和分享原站链接照常；批量复制、镜像、转载或持续集成本站受保护的索引编排或原创说明须另获授权。既有有效许可不变；本站不对链接指向的第三方文件授权。[查看许可范围](LICENSE)。

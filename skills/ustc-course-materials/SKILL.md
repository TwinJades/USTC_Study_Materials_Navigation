---
name: ustc-course-materials
description: 查找中国科学技术大学（中科大）本科课程资料、往年试题、作业、讲义笔记、参考书或大作业时使用「也西书架」索引。
---

按以下步骤查询课程资料：

1. 定位课号。已安装也西书架 MCP 时优先调用只读工具 `yexi_bookshelf_search`（只传 `query` 即可）；否则读取 [课程索引](https://twinjades.github.io/USTC_Study_Materials_Navigation/data/agent/index.json)。匹配到多门课程或用户需求不明确时，先用返回的课号向用户确认；`has_resources` 为 `false` 的课程直接告知当前暂未收录。
2. 读取一门课的资料。未安装 MCP 时请求单课 JSON：`https://twinjades.github.io/USTC_Study_Materials_Navigation/data/agent/courses/<文件名>`，其中文件名为 `encodeURIComponent(encodeURIComponent(课号) + '.json')`（例如 `PHYS1008B+` 对应 `PHYS1008B%252B.json`）。
3. 需要收窄范围时，给 `yexi_bookshelf_search` 加可选参数 `year`、`type`、`examKind`。各条件须由同一条资料同时满足；不确定时先不筛选，列出全部再判断。
   - `year` 是开课公历年，不是考试年，也不是学年起始年：2024 秋的期末（考试在 2025 年 1 月）算 2024；2024—2025 学年第二学期算 2025；只登记学年、未写学期的资料没有开课年，不会命中任何 `year`。备注里提到其他试卷的学期不算这条资料的开课年，证据互相冲突或写明无法判定学期的资料同样没有开课年。用户问「某年开课的期末」时用它，不要按考试年自己推算。
   - `type`：`exams / homework / study / books / projects`；`examKind`：`midterm / final / quiz / mixed / unknown`。
4. 找到匹配资料后：若用户需要获取文件且条目含 `download_url`，直接下载到当前工作区并附上原始出处；仅有 `page_url`、需登录或下载失败时，提供原页面链接并说明访问方式。

以上接口用于按需查询；批量复制、镜像、再发布或持续集成受保护的索引内容前，请参阅[数据许可与合作方式](https://twinjades.github.io/USTC_Study_Materials_Navigation/data/LICENSE.txt)。

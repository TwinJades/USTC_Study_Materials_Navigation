# 参与贡献

欢迎推荐课程资料、分享相关项目、反馈问题或提交 Pull Request（PR）。

## 提交 Issue

提交前请先搜索已有 Issue 和 PR，避免重复。由于本仓库完全公开，请只分享公开链接，不要上传资料原件、账号凭据、临时签名链接或包含个人信息的截图。

- [提交资料链接](https://github.com/TwinJades/USTC_Study_Materials_Navigation/issues/new?template=suggest-source.yml)：欢迎资料提供者提交自己在原站发布的链接，也欢迎读者推荐已公开的原站入口。附上课名或课号及简要说明；本站只收录和展示链接，不收文件。
- [推荐相关项目](https://github.com/TwinJades/USTC_Study_Materials_Navigation/issues/new?template=suggest-project.yml)：分享与也西书架有联系的公开项目、工具或题库，说明它与本站的联系。
- [申请复用授权](https://github.com/TwinJades/USTC_Study_Materials_Navigation/issues/new?template=data-cooperation.yml)：如需镜像、转载或持续集成本站受保护的链接索引或项目文档，请说明用途、范围与使用方式。这个入口不受理第三方文件授权，也不是提交资料链接的入口。
- [报告问题](https://github.com/TwinJades/USTC_Study_Materials_Navigation/issues/new?template=report-problem.yml)：反馈页面异常、外链失效或课程归属有误，尽量附上页面链接与复现方式。
- [提出改进建议](https://github.com/TwinJades/USTC_Study_Materials_Navigation/issues/new?template=feature-request.yml)：聊聊使用场景和遇到的不便；若涉及批量收录、数据结构或较大交互改动，建议先开 Issue 沟通方案。

## 提交 PR

1. 从最新 `main` 切出工作分支（外部贡献者可先 Fork 仓库，推到自己的分支后再向本仓 `main` 提 PR）。
2. 每个 PR 聚焦一个主题，说明改动范围与验证结果；完整解决 Issue 时写 `Closes #123`，仅相关则普通引用；界面改动请附简要验证步骤，截图按需提供（注意隐去个人信息）。
3. 修改资料索引时，注明课号、原始链接、归属依据、访问方式与作者署名；按 [开发与数据契约](docs/development.md#数据文件) 修改源文件，再用构建脚本同步生成产物。
4. 用 Node.js 24 或更高版本运行以下命令。第一条安装开发依赖；如果跳过了某项检查，请在 PR 里说明。

   ```sh
   npm ci
   npm run format:check
   npm run validate -- --strict-research
   npm test
   npm run build
   ```

   如果格式检查没通过，运行 `npm run format`，确认改动后再提交。哪些文件会被格式化，见 [代码格式](docs/development.md#代码格式)。

   `npm test` 包含 Chrome / Edge 浏览器回归测试，可用 `CHROME_PATH` 或 `EDGE_PATH` 指定路径。Windows 请先阅读[浏览器测试安全要求](docs/development.md#测试)，在专用账户或虚拟机验证，避免锁定日常账户。本地预览可运行 `npm run serve`。

5. 同步最新 `main`，通过 `PR checks` 和 `Review gate`，解决所有审核讨论。普通（低风险）PR 无需人工批准即可合并；高风险 PR 须贴 `high-risk`，并由两位有写权限的非作者维护者批准当前版本。风险判断见 [协作流程](docs/workflow.md)。

### 链接收录与项目贡献

提交原站链接只用于本站收录、核验和展示；文件留在原站，本站不接收、不托管，也不因收录链接取得复制、分发或转授权文件的权利。

代码贡献采用 MIT。直接为本项目编写的索引说明或项目文档不采用 MIT；提交者保留权利，并允许维护者为本站运营编辑、汇编和发布这些项目内容，不包含对外转授权。[查看许可范围](LICENSE)。

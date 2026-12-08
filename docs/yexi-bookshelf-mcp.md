# 也西书架 MCP

在 Agent 里按课程名或课号查询也西书架的公开课程资料，返回原站链接。不需要科大账号，不下载资料。

## 安装到 Agent

需要 Node.js 22.13 或更高版本。在也西书架仓库根目录运行一次：

```sh
npm --prefix mcp ci
```

在 Agent 的 MCP 设置中添加 **stdio** 服务：命令填 `node`，参数填本仓库 `mcp/server.mjs` 的绝对路径。采用 `mcpServers` 格式的客户端可复制以下配置，替换示例路径：

```json
{
  "mcpServers": {
    "yexi-bookshelf": {
      "command": "node",
      "args": ["D:/path/to/USTC_Study_Materials_Navigation/mcp/server.mjs"]
    }
  }
}
```

启用后可直接问：「去也西书架找数值分析（001046）的期末试卷」。Agent 调用的工具名是 `yexi_bookshelf_search`。有多门候选时，用返回的课号缩小范围。首次查询需要能访问 `twinjades.github.io`。

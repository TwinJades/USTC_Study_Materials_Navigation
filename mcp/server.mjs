import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createBookshelf } from './bookshelf.mjs';
import manifest from './package.json' with { type: 'json' };

const { name, version } = manifest;
const shutdown = new AbortController();
const lookup = createBookshelf(shutdown.signal);
const server = new McpServer({ name, version });
server.server.onclose = () => shutdown.abort();
server.registerTool(
  'yexi_bookshelf_search',
  {
    title: '也西书架课程资料检索',
    description:
      '按课号、课程名或关键词搜索也西书架，返回公开课程资料链接。遇到多门课程时请改用课号。无需登录，不下载资料。',
    inputSchema: z.strictObject({
      query: z.string().trim().min(1).max(200).describe('课程名或课号，例如数值分析、001046'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },
  },
  async ({ query }) => {
    const result = await lookup(query);
    return {
      isError: result.status === 'unavailable',
      content: [{ type: 'text', text: JSON.stringify(result) }],
      structuredContent: result,
    };
  },
);

process.stdin.once('end', () => {
  void server.close();
});
try {
  await server.connect(new StdioServerTransport());
} catch (error) {
  console.error(`${name}: ${error.message}`);
  process.exitCode = 1;
}

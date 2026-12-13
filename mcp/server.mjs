import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createBookshelf, EXAM_KINDS, RESOURCE_TYPES } from './bookshelf.mjs';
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
      '按课号、课程名或关键词搜索也西书架，返回公开课程资料链接。可选 year（开课公历年）、type、examKind 筛选，须由同一条资料同时满足。遇到多门课程时请改用课号。无需登录，不下载资料。',
    inputSchema: z.strictObject({
      query: z.string().trim().min(1).max(200).describe('课程名或课号，例如数值分析、001046'),
      year: z
        .number()
        .int()
        .min(1900)
        .max(2100)
        .optional()
        .describe(
          '开课公历年，例如 2024；不是考试年，也不是学年起始年。未登记开课年的资料不会命中',
        ),
      type: z.enum(RESOURCE_TYPES).optional().describe('资料分类'),
      examKind: z.enum(EXAM_KINDS).optional().describe('考核类型：期中、期末、小测、混合或未知'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },
  },
  async ({ query, year, type, examKind }) => {
    const result = await lookup(query, { year, type, examKind });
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

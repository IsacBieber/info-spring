/**
 * stdio MCP 服务（M13）：用官方 @modelcontextprotocol/sdk 接 `spring mcp`。
 * 每个进程一条连接；工具清单与场景说明见 tools.ts（逐字来自 Agent 接入第 2、4 节）。
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { Store } from "../store/store";
import { McpConnection } from "./server";
import { toolInputSchema } from "./schemas";
import { SERVER_INSTRUCTIONS, TOOLS } from "./tools";

export function buildServer(store: Store): Server {
  const connection = new McpConnection(store);
  const server = new Server(
    { name: "info-spring", version: "1.0.0" },
    { capabilities: { tools: {} }, instructions: SERVER_INSTRUCTIONS },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOLS.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: { type: "object" as const, ...toolInputSchema(tool.name) },
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const result = connection.callTool(name, (args ?? {}) as Record<string, unknown>);
    return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
  });
  return server;
}

/** 启动 stdio MCP 服务（阻塞到连接关闭）。 */
export async function startMcpServer(store: Store): Promise<void> {
  const server = buildServer(store);
  await server.connect(new StdioServerTransport());
}

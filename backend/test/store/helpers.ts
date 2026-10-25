/** 测试用：临时库的开与清，调用上下文，按键取一行视图。 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Library } from "../../src/engine/library";
import type { ViewRow } from "../../src/engine/views";
import type { Entry, OpContext } from "../../src/ops/context";
import { dispatch } from "../../src/server/dispatch";
import { McpConnection } from "../../src/server/mcp";

export function openTempStore(): { store: Library; dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "spring-test-"));
  const store = Library.open(join(dir, "spring.db"));
  return {
    store,
    dir,
    cleanup: () => {
      try {
        store.close();
      } catch {
        // 测试里可能已经关过
      }
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Windows 上刚关掉的库文件可能还被占着一会儿；临时目录留着无妨
      }
    },
  };
}

export function ctxOf(library: Library, options: { actor: string; at: string; entry?: Entry; reviewSession?: string | null }): OpContext {
  return { library, entry: "test", reviewSession: null, ...options };
}

/** 视图里与 match 各列都相等的第一行。 */
export function getRow(library: Library, table: string, match: Readonly<Record<string, string | number>>): ViewRow | null {
  return library.views()[table]?.find((row) => Object.entries(match).every(([key, value]) => row[key] === value)) ?? null;
}

const DEFAULT_AT = "2026-10-26T12:00:00+08:00";

/** Agent 身份的上下文（读操作也用它：读不看身份）。 */
export function asAgent(library: Library, actor = "agent:test", at = DEFAULT_AT): OpContext {
  return ctxOf(library, { actor, at, entry: "mcp" });
}

/** 你本人在网页上的上下文（评审决定、撤回、笔记）。 */
export function asUser(library: Library, at = DEFAULT_AT): OpContext {
  return ctxOf(library, { actor: "user", at, entry: "web" });
}

/** 进程内的 MCP 连接：不经常驻服务，直接调操作表（执行者固定为 actor，同 SPRING_MODEL）。 */
export function mcpOf(library: Library, actor = "agent:reviewer", at = DEFAULT_AT): McpConnection {
  return new McpConnection((call) => dispatch(library, { op: call.op, input: call.input, actor, entry: "mcp", at, reviewSession: call.session ?? null }));
}

/** M9：T-70 服务自动启动/锁、T-71 15 个工具、T-72 场景说明送达、T-73 脚本、T-74 命令行 = MCP。 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpConnection, TOOLS } from "../../src/mcp/server";
import { dispatch, ensureService, readServiceLock, runCli } from "../../src/service/service";
import { baseScenario, SOURCE_TEXT } from "../fixtures/scenario";
import { openTempStore } from "../store/helpers";

const AT = "2026-10-26T13:00:00+08:00";
process.env["SPRING_MODEL"] = "script";

describe("M9 入口与服务", () => {
  test("T-70 只有一个服务；停掉后 stale lock 会被清掉", () => {
    const { store, cleanup } = openTempStore();
    const home = mkdtempSync(join(tmpdir(), "spring-home-"));
    try {
      const first = ensureService(store, home);
      expect(first.started).toBe(true);
      const second = ensureService(store, home);
      expect(second.started).toBe(false);
      expect(second.info).toEqual(first.info);
      expect(readServiceLock(home)).not.toBeNull();
      const port = first.info.port;
      expect(port).toBeGreaterThan(0);
      first.stop();
      expect(readServiceLock(home)).toBeNull();
      writeFileSync(join(home, "service.lock"), JSON.stringify({ pid: 999_999, port: 1, token: "x" }));
      expect(readServiceLock(home)).toBeNull();
    } finally {
      rmSync(home, { recursive: true, force: true });
      cleanup();
    }
  });

  test("T-71 15 个工具，名称齐全", () => {
    expect(TOOLS).toHaveLength(15);
    expect([...TOOLS.map((tool) => tool.name)].sort()).toEqual(
      [
        "commit", "guide", "note", "path", "prepare", "queue", "read", "review_finish", "review_go",
        "review_next", "review_start", "review_status", "review_submit", "search", "trees",
      ].sort(),
    );
    expect(new Set(TOOLS.map((tool) => tool.name)).size).toBe(15);
  });

  test("T-72 场景说明：同一连接第一次给全文，之后给提醒；新连接重新给", () => {
    const { store, cleanup } = openTempStore();
    try {
      const connection = new McpConnection(store);
      // Agent 接入第 3 节：trees / path 第一次被调用时附接续场景的做法
      const first = connection.callTool("trees");
      expect(first.ok).toBe(true);
      expect(first.guide?.scene).toBe("接续");
      expect(first.guide?.first_time).toBe(true);
      expect(first.guide?.text).toContain("接续场景的做法");
      const second = connection.callTool("trees");
      expect(second.guide?.first_time).toBe(false);
      expect(second.guide?.text).not.toContain("接续场景的做法】");
      expect(second.guide?.text).toContain("guide");
      const fresh = new McpConnection(store);
      expect(fresh.callTool("trees").guide?.first_time).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("T-73 场景脚本：prepare → commit，再复核一轮", () => {
    const { store, cleanup } = openTempStore();
    store.appendEvents(baseScenario());
    try {
      const connection = new McpConnection(store);
      const token = store.issueToken(["r1"].map((id) => ({ record_id: id, semantic_version: store.semanticVersion(id) ?? 1 })), AT);
      const prepared = connection.callTool("prepare", { title: "脚本新建", purpose: "脚本目的", key_points: ["脚本结论"] });
      expect(prepared.ok).toBe(true);
      const commitInput = {
        token,
        sources: [{ as: "$s1", kind: "会话", locator: "脚本", text: SOURCE_TEXT }],
        ops: [{
          op: "create",
          as: "$r1",
          parent: "r1",
          title: "脚本新建",
          purpose: "脚本目的",
          key_points: [{ text: "脚本结论", cite: { source: "$s1", quote: "苹果香蕉都好吃" } }],
          detail: "脚本详细内容。",
        }],
      };
      const committed = connection.callTool("commit", commitInput);
      expect(committed.ok).toBe(true);
      const started = connection.callTool("review_start", {});
      expect(started.ok).toBe(true);
      const runId = (started.result as { run?: { run_id?: string } } | undefined)?.run?.run_id ?? "";
      expect(connection.callTool("review_next", { run_id: runId, budget: 100_000 }).ok).toBe(true);
      // B12：复核会话不能直接提交内容改动
      const blocked = connection.callTool("commit", commitInput);
      expect((blocked.errors as Array<{ code: string }>).map((item) => item.code)).toEqual(["REVIEW_SESSION_CANNOT_COMMIT"]);
      expect(connection.callTool("review_status", { run_id: runId }).ok).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("T-74 命令行 = MCP：同一操作输出一致", () => {
    const { store, cleanup } = openTempStore();
    store.appendEvents(baseScenario());
    try {
      const viaCli = runCli(store, ["trees", "{}"]);
      const viaMcp = dispatch(store, "trees", {}, new Date().toISOString(), "mcp");
      const strip = (result: unknown): unknown => {
        const copy = { ...(result as Record<string, unknown>) };
        delete copy["token"];
        return copy;
      };
      expect(JSON.stringify(strip(viaCli.result))).toBe(JSON.stringify(strip(viaMcp.result)));
    } finally {
      cleanup();
    }
  });
});

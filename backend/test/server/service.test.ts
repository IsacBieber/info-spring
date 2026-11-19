/** M9：T-70 服务自动启动/锁、T-71 15 个工具、T-72 场景说明送达、T-73 脚本、T-74 命令行 = MCP。 */
import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { callService } from "../../src/server/client";
import { readServiceLock, startService } from "../../src/server/service";
import { TOOLS } from "../../src/server/tools";
import { baseScenario, SOURCE_TEXT } from "../support/scenario";
import { mcpOf, openTempStore } from "../support/helpers";

const AT = "2026-10-26T13:00:00+08:00";
process.env["SPRING_MODEL"] = "script";

describe("M9 入口与服务", () => {
  test("T-70 一个库只有一个服务；停掉后锁被清掉；进程已不在的旧锁也会被清掉", () => {
    const { store, dir, cleanup } = openTempStore();
    try {
      const first = startService(store, dir);
      expect(first.info.port).toBeGreaterThan(0);
      expect(readServiceLock(dir)).toEqual(first.info);
      expect(() => startService(store, dir)).toThrow("已经有服务在运行");
      first.stop();
      expect(readServiceLock(dir)).toBeNull();
      writeFileSync(join(dir, "service.lock"), JSON.stringify({ pid: 999_999, port: 1, token: "x" }));
      const second = startService(store, dir);
      expect(readServiceLock(dir)).toEqual(second.info);
      second.stop();
    } finally {
      cleanup();
    }
  });

  test("T-71 10 个工具，名称齐全", () => {
    expect(TOOLS).toHaveLength(10);
    expect([...TOOLS.map((tool) => tool.name)].sort()).toEqual(
      ["commit", "guide", "note", "outline", "prepare", "queue", "read", "review", "search", "trees"].sort(),
    );
    expect(new Set(TOOLS.map((tool) => tool.name)).size).toBe(10);
  });

  test("T-72 场景说明：同一连接第一次给全文，之后给提醒；新连接重新给", async () => {
    const { store, cleanup } = openTempStore();
    try {
      const connection = mcpOf(store, "agent:script");
      // Agent 接入第 3 节：trees / path 第一次被调用时附接续场景的做法
      const first = await connection.callTool("trees");
      expect(first.ok).toBe(true);
      expect(first.guide?.scene).toBe("接续");
      expect(first.guide?.first_time).toBe(true);
      expect(first.guide?.text).toContain("接续场景的做法");
      const second = await connection.callTool("trees");
      expect(second.guide?.first_time).toBe(false);
      expect(second.guide?.text).not.toContain("接续场景的做法】");
      expect(second.guide?.text).toContain("guide");
      const fresh = mcpOf(store, "agent:script");
      expect((await fresh.callTool("trees")).guide?.first_time).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("T-73 场景脚本：prepare → commit，再复核一轮", async () => {
    const { store, cleanup } = openTempStore();
    store.appendEvents(baseScenario());
    try {
      const connection = mcpOf(store, "agent:script");
      const token = store.issueToken(["r1"].map((id) => ({ record_id: id, semantic_version: store.semanticVersion(id) ?? 1 })), AT);
      const prepared = await connection.callTool("prepare", { title: "脚本新建", purpose: "脚本目的", key_points: ["脚本结论"] });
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
      const committed = await connection.callTool("commit", commitInput);
      expect(committed.ok).toBe(true);
      // outline(full=true) 吸收了 path；read(context=true) 吸收了 review_go
      const fullTree = await connection.callTool("outline", { root: "r1", full: true });
      expect(fullTree.ok).toBe(true);
      expect(Array.isArray((fullTree.result as { entries?: unknown[] } | undefined)?.entries)).toBe(true);

      const started = await connection.callTool("review", { action: "start" });
      expect(started.ok).toBe(true);
      const runId = (started.result as { run?: { run_id?: string } } | undefined)?.run?.run_id ?? "";
      expect((await connection.callTool("review", { action: "next", run_id: runId, budget: 100_000 })).ok).toBe(true);
      const goCtx = await connection.callTool("read", { ids: ["r2"], context: true, run_id: runId });
      expect(goCtx.ok).toBe(true);
      expect((goCtx.result as { record?: { record_id?: string }; nearby?: unknown[] } | undefined)?.record?.record_id).toBe("r2");
      // B12：复核会话不能直接提交内容改动
      const blocked = await connection.callTool("commit", commitInput);
      expect((blocked.errors as Array<{ code: string }>).map((item) => item.code)).toEqual(["REVIEW_SESSION_CANNOT_COMMIT"]);
      expect((await connection.callTool("review", { action: "status", run_id: runId })).ok).toBe(true);
      expect((await connection.callTool("review", { action: "pause", run_id: runId })).ok).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("T-74 命令行 = MCP：经常驻服务转发，同一操作输出一致", async () => {
    const { store, dir, cleanup } = openTempStore();
    store.appendEvents(baseScenario());
    const service = startService(store, dir);
    try {
      const viaCli = await callService(dir, "cli", { op: "trees", input: {} });
      const viaMcp = await callService(dir, "mcp", { op: "trees", input: {} });
      const strip = (result: unknown): unknown => {
        const copy = { ...(result as Record<string, unknown>) };
        delete copy["token"];
        return copy;
      };
      expect(viaCli.ok).toBe(true);
      expect(JSON.stringify(strip(viaCli.result))).toBe(JSON.stringify(strip(viaMcp.result)));
      const write = await callService(dir, "cli", { op: "decide", input: { proposal_id: "p1", decision: "接受" } });
      expect(write.errors?.[0]?.reason).toContain("网页");
    } finally {
      service.stop();
      cleanup();
    }
  });
});

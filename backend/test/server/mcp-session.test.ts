/** M13/T-99 可自动化部分：工具清单完整、场景说明送达、长返回可分批、换连接能接续。人工清单见 docs/field/T-99-实地测试清单.md。 */
import { describe, expect, test } from "bun:test";
import { TOOLS } from "../../src/server/tools";
import { path } from "../../src/ops/read";
import { baseScenario } from "../support/scenario";
import { asAgent, mcpOf, openTempStore } from "../support/helpers";

const AT = "2026-10-26T16:00:00+08:00";

describe("M13 T-99（可自动化部分）", () => {
  test("工具清单完整：10 个工具、描述非空", () => {
    expect(TOOLS).toHaveLength(10);
    for (const tool of TOOLS) {
      expect(tool.name.length).toBeGreaterThan(0);
      expect(tool.description.length).toBeGreaterThan(0);
    }
  });

  test("场景说明送达：首次全文、之后提醒、新连接重新给", async () => {
    const { store, cleanup } = openTempStore();
    try {
      const connection = mcpOf(store);
      expect((await connection.callTool("review", { action: "start" })).guide?.first_time).toBe(true);
      expect((await connection.callTool("review", { action: "start" })).guide?.first_time).toBe(false);
      expect((await mcpOf(store).callTool("review", { action: "start" })).guide?.first_time).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("长返回可分批：预算小 → next_from 指向下一页；预算大 → 一次读完", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      const small = path(asAgent(store, "agent:test", AT), { root: "r1", from: 0, max_chars: 10 });
      expect(small.entries.length).toBe(1);
      expect(small.next_from).not.toBeNull();
      const rest = path(asAgent(store, "agent:test", AT), { root: "r1", from: small.next_from ?? 0, max_chars: 100_000 });
      expect(rest.entries.length).toBe(2);
      expect(rest.next_from).toBeNull();
    } finally {
      cleanup();
    }
  });

  test("换连接能接续：新连接直接 trees 即可恢复上下文", async () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      const first = mcpOf(store);
      expect((await first.callTool("trees")).ok).toBe(true);
      const second = mcpOf(store);
      const restored = await second.callTool("trees");
      expect(restored.ok).toBe(true);
      const treesResult = restored.result as { trees: Array<{ record_id: string }> };
      expect(treesResult.trees.length).toBe(1);
    } finally {
      cleanup();
    }
  });
});

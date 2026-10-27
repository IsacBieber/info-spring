/** M11 自检/检查点、备份导出、设置、T-42 权重拟合、T-57 精确闭包。 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Library as Store } from "../../src/engine/library";
import { backup, exportAll, fitCandidateWeights, verify } from "../../src/ops/maintenance";
import { decide, undo } from "../../src/ops/queue";
import { start } from "../../src/ops/review";
import { asStoredEvents, baseScenario, generatePEvents } from "../support/scenario";
import { asAgent, asUser, openTempStore } from "../support/helpers";

const AT = "2026-10-26T15:00:00+08:00";

describe("M11 自检、备份与设置", () => {
  test("T-12/T-13 快照：快照 + 之后的事件 = 从头重放；内存被改坏能被自检发现", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      store.snapshot();
      store.appendEvents([
        { type: "content_revised", actor: "agent:test", at: AT, payload: { record_id: "r2", aspect: "title", value: "检查点之后改的" } },
      ]);
      expect(verify(store).ok).toBe(true);
      const record = store.state.records.get("r2");
      if (record === undefined) throw new Error("没有 r2");
      record.semantic = 999;
      const result = verify(store);
      expect(result.ok).toBe(false);
      expect(result.problems.length).toBeGreaterThan(0);
    } finally {
      cleanup();
    }
  });

  test("备份、导出、设置", () => {
    const { store, cleanup } = openTempStore();
    const dir = mkdtempSync(join(tmpdir(), "spring-m11-"));
    try {
      store.appendEvents(baseScenario());
      const backupPath = join(dir, "backup.db");
      backup(store, backupPath);
      expect(existsSync(backupPath)).toBe(true);
      const reopened = Store.open(backupPath);
      expect(reopened.eventCount()).toBe(store.eventCount());
      reopened.close();

      const exportPath = join(dir, "export.json");
      exportAll(store, exportPath, AT);
      const parsed = JSON.parse(readFileSync(exportPath, "utf8")) as { events: unknown[]; sources: unknown[] };
      expect(parsed.events.length).toBe(store.eventCount());
      expect(parsed.sources.length).toBe(1);

      store.ledger.setSetting("library_dir", "/tmp/lib");
      expect(store.ledger.getSetting("library_dir")).toBe("/tmp/lib");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      cleanup();
    }
  });

  test("T-42 候选权重拟合：拟合后留一法命中率不低于初值", () => {
    const { store, cleanup } = openTempStore();
    try {
      const generated = generatePEvents(7, 120);
      store.appendEvents(generated.events);
      const result = fitCandidateWeights(store);
      expect(result.after).toBeGreaterThanOrEqual(result.before);
      expect(store.ledger.getSetting("candidate_weights")).not.toBeNull();
      expect(store.eventCount()).toBe(asStoredEvents(generated.events).length);
    } finally {
      cleanup();
    }
  });

  test("T-57 精确闭包：读写集相交的后续事件要一起撤回", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      const runId = start(asAgent(store), "全库", ["可信"]).run?.run_id ?? "";
      store.appendEvents([
        {
          type: "proposal_submitted",
          actor: "agent:reviewer",
          at: AT,
          payload: {
            proposal_id: "p1",
            run_id: runId,
            target: "r2",
            event: { type: "content_revised", payload: { record_id: "r2", aspect: "title", value: "接受的标题" } },
            base_versions: { r2: 1 },
            summary: "改标题",
            reason: "理由",
            cites: [],
          },
        },
      ]);
      const decided = decide(asUser(store), "p1", "接受");
      expect(decided.ok).toBe(true);
      const events = store.readEvents();
      const acceptedSeq = events[events.length - 1]?.seq ?? 0;
      store.ledger.saveRwset(acceptedSeq, ["r1", "r2"], ["r2"]);
      store.appendEvents([{ type: "content_revised", actor: "agent:test", at: AT, payload: { record_id: "r2", aspect: "purpose", value: "后续改动" } }]);
      const laterSeq = store.eventCount();
      store.ledger.saveRwset(laterSeq, ["r2"], ["r2"]);
      const blocked = undo(asUser(store), decided.decision_id ?? "");
      expect(blocked.ok).toBe(false);
      expect(blocked.errors[0]?.code).toBe("UNDO_BLOCKED");
      const closure = (blocked.errors[0]?.["events"] as number[] | undefined) ?? [];
      expect(closure).toContain(laterSeq);
      expect(undo(asUser(store), decided.decision_id ?? "", closure).ok).toBe(true);
    } finally {
      cleanup();
    }
  });
});

/** M6 复核：T-50 清单与续跑、T-51 分块与重查、T-52 判断验收、T-53 改动提交（G 组检查在 M7）。 */
import { describe, expect, test } from "bun:test";
import type { NewEvent } from "../../../shared/schema/events";
import type { Store } from "../../src/store/store";
import { finish, next, status, start, submit, type JudgmentInput } from "../../src/review/run";
import { baseScenario } from "../fixtures/scenario";
import { openTempStore } from "../store/helpers";

function setup(): { store: Store; cleanup: () => void } {
  const { store, cleanup } = openTempStore();
  store.appendEvents(baseScenario());
  return { store, cleanup };
}

function revision(recordId: string, title: string): NewEvent {
  return {
    type: "content_revised",
    actor: "agent:test",
    at: "2026-10-26T10:00:00+08:00",
    payload: { record_id: recordId, aspect: "title", value: title },
  };
}

function judgments(store: Store, ids: readonly string[]): JudgmentInput[] {
  return ids.map((recordId) => {
    const versions = store.getRow("d_p2_versions", "record_id = ?", [recordId]);
    const row = store.getRow("d_p1_records", "record_id = ?", [recordId]);
    const keyPoints: Array<{ kp_id: string; cite: { source_id: string; quote: string } | null; verdict: "一致" }> = [];
    let uncited: Array<{ sentence_no: number; verdict: "已覆盖" }> = [];
    try {
      const parsed = JSON.parse(String(row?.["key_points"] ?? "[]")) as Array<{ kp_id?: string; cite?: { source_id: string; quote: string } }>;
      for (const keyPoint of parsed) {
        if (typeof keyPoint.kp_id !== "string") continue;
        keyPoints.push({ kp_id: keyPoint.kp_id, cite: keyPoint.cite ?? null, verdict: "一致" });
      }
    } catch {
      // ignore
    }
    if (recordId === "r1") uncited = [{ sentence_no: 2, verdict: "已覆盖" }, { sentence_no: 3, verdict: "已覆盖" }];
    return {
      record_id: recordId,
      content_version: Number(versions?.["content_version"] ?? 1),
      verdict: "一致",
      key_points: keyPoints,
      uncited,
      note: "",
    };
  });
}

describe("M6 复核", () => {
  test("T-50 清单、续跑、同一时间只有一次复核", () => {
    const { store, cleanup } = setup();
    try {
      const first = start(store);
      expect(first.ok).toBe(true);
      expect(first.run?.resumed).toBe(false);
      expect(first.entry?.roots).toEqual(["r1"]);
      expect(first.entry?.orphans).toEqual([]);
      const second = start(store);
      expect(second.run?.run_id).toBe(first.run?.run_id ?? "");
      expect(second.run?.resumed).toBe(true);
      const current = status(store, first.run?.run_id ?? "");
      expect(current.total).toBe(3);
      expect(current.checked).toBe(0);
    } finally {
      cleanup();
    }
  });

  test("T-51 分块：连续、按预算、被改过的记录重新出现", () => {
    const { store, cleanup } = setup();
    try {
      const started = start(store);
      const runId = started.run?.run_id ?? "";
      const order: string[] = [];
      let block = next(store, runId, 20);
      for (let round = 0; round < 6; round += 1) {
        const ids = block.block.map((record) => record.record_id);
        if (ids.length === 0) break;
        order.push(...ids);
        const judged = submit({
          store,
          runId,
          token: block.token,
          judgments: judgments(store, ids),
          model: "reviewer",
        });
        expect(judged.ok).toBe(true);
        block = next(store, runId, 20);
      }
      expect(order).toEqual(["r1", "r2", "r3"]);
      store.appendEvents([revision("r2", "子记录甲（复核中改了）")]);
      const again = next(store, runId, 1_000_000);
      expect(again.block.map((record) => record.record_id)).toContain("r2");
      expect(again.token.length).toBeGreaterThan(0);
    } finally {
      cleanup();
    }
  });

  test("T-52 判断验收：缺方向、同模型、旧令牌、没查完不能结束", () => {
    const { store, cleanup } = setup();
    try {
      const runId = start(store).run?.run_id ?? "";
      const token = next(store, runId, 1_000_000).token;
      const incomplete = submit({ store, runId, token, judgments: [{ ...judgments(store, ["r1"])[0]!, uncited: [] }], model: "reviewer" });
      expect(incomplete.ok).toBe(false);
      expect(incomplete.errors.map((error) => error.code)).toContain("AUDIT_INCOMPLETE");

      const sameModel = submit({ store, runId, token, judgments: judgments(store, ["r1", "r2", "r3"]), model: "test" });
      expect(sameModel.ok).toBe(false);
      expect(sameModel.errors.map((error) => error.code)).toContain("SAME_MODEL");

      store.appendEvents([revision("r2", "子记录甲（又改）")]);
      const stale = submit({ store, runId, token, judgments: judgments(store, ["r2"]), model: "reviewer" });
      expect(stale.ok).toBe(false);
      expect(stale.errors.map((error) => error.code)).toContain("STALE_READ");

      const notDone = finish(store, runId);
      expect(notDone.ok).toBe(false);
      if (!notDone.ok) expect(notDone.errors[0]?.code).toBe("REVIEW_INCOMPLETE");
    } finally {
      cleanup();
    }
  });

  test("T-53 改动提交（队列检查在 M7）：事件入库", () => {
    const { store, cleanup } = setup();
    try {
      const runId = start(store).run?.run_id ?? "";
      const fresh = next(store, runId, 1_000_000);
      const result = submit({
        store,
        runId,
        token: fresh.token,
        judgments: judgments(store, ["r1", "r2", "r3"]),
        proposals: [
          {
            proposal_id: "prop1",
            target: "r2",
            event: { type: "content_revised", payload: { record_id: "r2", aspect: "title", value: "提的新标题" } },
            base_versions: { r2: 1 },
            summary: "把标题改成提的新标题",
            reason: "更准确",
            cites: [],
          },
        ],
        model: "reviewer",
      });
      expect(result.ok).toBe(true);
      expect(result.proposals).toEqual(["prop1"]);
      expect(store.readEvents().some((event) => event.type === "proposal_submitted")).toBe(true);
      const done = finish(store, runId);
      expect(done.ok).toBe(true);
    } finally {
      cleanup();
    }
  });
});

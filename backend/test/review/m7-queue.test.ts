/** M7 评审队列/决定/回滚/时间线（T-54、T-55、T-56、T-58；T-57 精确读集闭包留到 M11）。 */
import { describe, expect, test } from "bun:test";
import type { NewEvent } from "../../../shared/schema/events";
import type { Store } from "../../src/store/store";
import { acceptGroup, decide, queue, timeline, undo } from "../../src/review/queue";
import { start } from "../../src/review/run";
import { baseScenario } from "../fixtures/scenario";
import { openTempStore } from "../store/helpers";

const AT = "2026-10-26T11:00:00+08:00";

interface ProposalSpec {
  id: string;
  target: string;
  eventType: string;
  payload: Record<string, unknown>;
  base?: Record<string, number>;
  overlap?: Record<string, unknown>;
}

function proposalEvent(runId: string, spec: ProposalSpec): NewEvent {
  return {
    type: "proposal_submitted",
    actor: "agent:reviewer",
    at: AT,
    payload: {
      proposal_id: spec.id,
      run_id: runId,
      target: spec.target,
      event: { type: spec.eventType, payload: spec.payload },
      base_versions: spec.base ?? { [spec.target]: 1 },
      summary: `改动 ${spec.id}`,
      reason: "测试理由",
      cites: [],
      ...(spec.overlap === undefined ? {} : { overlap: spec.overlap }),
    },
  };
}

function setup(): { store: Store; cleanup: () => void } {
  const { store, cleanup } = openTempStore();
  store.appendEvents(baseScenario());
  return { store, cleanup };
}

function runIdOf(store: Store): string {
  return start(store).run?.run_id ?? "";
}

describe("M7 评审队列与回滚", () => {
  test("T-54 队列状态：待处理/已接受/已拒绝/需重新检查/依赖被拒/被取代", () => {
    const { store, cleanup } = setup();
    try {
      const runId = runIdOf(store);
      store.appendEvents([
        proposalEvent(runId, { id: "p1", target: "r2", eventType: "content_revised", payload: { record_id: "r2", aspect: "title", value: "新的标题" } }),
        proposalEvent(runId, { id: "p2", target: "r2", eventType: "content_revised", payload: { record_id: "r2", aspect: "purpose", value: "新的目的" } }),
      ]);
      const rejected = decide(store, "p1", "拒绝");
      expect(rejected.ok).toBe(true);
      expect(queue(store).find((view) => view.proposal_id === "p1")?.status).toBe("已拒绝");
      // 被后来的“取代”覆盖
      store.appendEvents([
        proposalEvent(runId, { id: "p3", target: "r2", eventType: "content_revised", payload: { record_id: "r2", aspect: "title", value: "取代的标题" }, overlap: { pending_id: "p2", mode: "取代" } }),
      ]);
      expect(queue(store).find((view) => view.proposal_id === "p2")?.status).toBe("已失效（被取代）");
      // 起始版本过时 → 需重新检查
      store.appendEvents([
        proposalEvent(runId, { id: "p4", target: "r3", eventType: "content_revised", payload: { record_id: "r3", aspect: "title", value: "旧版本上的改动" }, base: { r3: store.semanticVersion("r3") ?? 0 } }),
      ]);
      store.appendEvents([{ type: "content_revised", actor: "agent:test", at: AT, payload: { record_id: "r3", aspect: "title", value: "被直接改" } }]);
      expect(queue(store).find((view) => view.proposal_id === "p4")?.status).toBe("需重新检查");
      // 依赖被拒 → 失效
      store.appendEvents([
        proposalEvent(runId, { id: "p5", target: "r3", eventType: "content_revised", payload: { record_id: "r3", aspect: "title", value: "依赖被拒的改动" }, overlap: { pending_id: "p1", mode: "继续" }, base: { r3: store.semanticVersion("r3") ?? 0 } }),
      ]);
      expect(queue(store).find((view) => view.proposal_id === "p5")?.status).toBe("已失效（依赖被拒）");    } finally {
      cleanup();
    }
  });

  test("T-55 决定：接受依赖、拒绝波及、修改后接受、整组接受、二选一", () => {
    const { store, cleanup } = setup();
    try {
      const runId = runIdOf(store);
      store.appendEvents([
        proposalEvent(runId, { id: "a1", target: "r2", eventType: "content_revised", payload: { record_id: "r2", aspect: "title", value: "接受的新标题" } }),
        proposalEvent(runId, { id: "a2", target: "r3", eventType: "content_revised", payload: { record_id: "r3", aspect: "purpose", value: "依赖的新目的" }, overlap: { pending_id: "a1", mode: "继续" } }),
      ]);
      // 依赖没接受时不能接受
      const blocked = decide(store, "a2", "接受");
      expect(blocked.ok).toBe(false);
      expect(blocked.errors[0]?.code).toBe("DEP_NOT_ACCEPTED");
      // 接受 a1：事件原样追加、via 记改动编号
      const accepted = decide(store, "a1", "接受");
      expect(accepted.ok).toBe(true);
      expect(String(store.getRow("d_p1_records", "record_id = ?", ["r2"])?.["title"])).toBe("接受的新标题");
      expect(store.readEvents().some((event) => event.via === "a1")).toBe(true);

      // 修改后接受：作者记为用户
      const edited = decide(store, "a2", "修改后接受", { editedValue: "用户改的目的" });
      expect(edited.ok).toBe(true);
      const authors = store.dumpTables()["d_p3_authors"] ?? [];
      expect(authors.some((row) => row["record_id"] === "r3" && row["aspect"] === "purpose" && row["author"] === "user")).toBe(true);

      // 整组接受：两个位置变动
      const tokenRun = start(store);
      void tokenRun;
      store.appendEvents([
        proposalEvent(runId, { id: "m1", target: "r2", eventType: "record_moved", payload: { record_id: "r2", new_parent_id: "r3" }, base: { r2: store.semanticVersion("r2") ?? 0 } }),
        proposalEvent(runId, { id: "m2", target: "r3", eventType: "record_moved", payload: { record_id: "r3", new_parent_id: "r1" }, base: { r3: store.semanticVersion("r3") ?? 0 } }),
      ]);
      const group = acceptGroup(store, "位置变动");
      expect(group.ok).toBe(true);
      const queueAfter = queue(store);
      expect(queueAfter.find((view) => view.proposal_id === "m1")?.status).toBe("已接受");

      // 二选一：选“不矛盾” → 撤回矛盾关系
      store.appendEvents([
        {
          type: "relation_added",
          actor: "agent:test",
          at: AT,
          payload: { relation_id: "rel9", type: "矛盾", from: "r2", to: "r3", reason: "测试矛盾" },
        },
      ]);
      store.appendEvents([
        proposalEvent(runId, { id: "c1", target: "r2", eventType: "relation_withdrawn", payload: { relation_id: "rel9", reason: "评审判断不矛盾" }, base: { r2: store.semanticVersion("r2") ?? 0 } }),
      ]);
      const chosen = decide(store, "c1", "二选一", { notContradiction: true });
      expect(chosen.ok).toBe(true);
      expect(store.getRow("d_p7_relations", "relation_id = ?", ["rel9"])).toBeNull();
    } finally {
      cleanup();
    }
  });

  test("T-56 回滚：撤回接受 = 按作废后的日志重放", () => {
    const { store, cleanup } = setup();
    try {
      const runId = runIdOf(store);
      store.appendEvents([
        proposalEvent(runId, { id: "u1", target: "r2", eventType: "content_revised", payload: { record_id: "r2", aspect: "title", value: "会被撤回的标题" } }),
      ]);
      const accepted = decide(store, "u1", "接受");
      expect(accepted.ok).toBe(true);
      expect(String(store.getRow("d_p1_records", "record_id = ?", ["r2"])?.["title"])).toBe("会被撤回的标题");
      const undone = undo(store, accepted.decision_id ?? "");
      expect(undone.ok).toBe(true);
      expect(String(store.getRow("d_p1_records", "record_id = ?", ["r2"])?.["title"])).toBe("子记录甲");
      const report = store.verifyFullReplay();
      expect(report.ok).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("T-57（部分）G18：有后续事件读过同一记录时不能单独撤回", () => {
    const { store, cleanup } = setup();
    try {
      const runId = runIdOf(store);
      store.appendEvents([
        proposalEvent(runId, { id: "w1", target: "r2", eventType: "content_revised", payload: { record_id: "r2", aspect: "title", value: "第一次改" } }),
      ]);
      const accepted = decide(store, "w1", "接受");
      store.appendEvents([{ type: "content_revised", actor: "agent:test", at: AT, payload: { record_id: "r2", aspect: "purpose", value: "后来的改动" } }]);
      const blocked = undo(store, accepted.decision_id ?? "");
      expect(blocked.ok).toBe(false);
      expect(blocked.errors[0]?.code).toBe("UNDO_BLOCKED");
      const closure = (blocked.errors[0]?.["events"] as number[] | undefined) ?? [];
      const okUndo = undo(store, accepted.decision_id ?? "", closure);
      expect(okUndo.ok).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("T-58 时间线（R13）：每次复核一行", () => {
    const { store, cleanup } = setup();
    try {
      const runId = runIdOf(store);
      store.appendEvents([
        proposalEvent(runId, { id: "t1", target: "r2", eventType: "content_revised", payload: { record_id: "r2", aspect: "title", value: "时间线" } }),
      ]);
      const rows = timeline(store);
      expect(rows.length).toBe(1);
      expect(rows[0]?.run_id).toBe(runId);
      expect(rows[0]?.proposals).toBe(1);
      expect(rows[0]?.pending).toBe(1);
    } finally {
      cleanup();
    }
  });
});

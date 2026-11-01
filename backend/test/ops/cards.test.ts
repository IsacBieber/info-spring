/**
 * 按层取（规则总表 E10、C15）：目录、只读要点、按小节编号取正文、进展索引与“可能过时”、检索命中指到小节、写法提醒。
 */
import { describe, expect, test } from "bun:test";
import type { NewEvent } from "../../../shared/schema/events";
import { detailSections, parseProgress } from "../../../shared/text";
import { outline, read, search, trees } from "../../src/ops/read";
import { commit } from "../../src/ops/write";
import { writingAdvice } from "../../src/search/advice";
import type { Library as Store } from "../../src/engine/library";
import { asAgent, openTempStore } from "../support/helpers";

const AT = "2026-11-02T09:00:00+08:00";
const WRITER = "agent:writer";

const LONG_DETAIL = [
  "代理独立：停止并禁用旧面板，两个代理分别以专用用户运行，系统目录只读。",
  "网络与防滥用：入站默认拒绝，只放行 443、28533 与 UDP 8443；出站拒绝私网和云元数据。",
  "## 恢复\n紧急回滚执行 rollback.py，会重开旧面板，仅供应急。",
].join("\n\n");

function record(id: string, parent: string | null, extra: Record<string, unknown> = {}): NewEvent {
  return {
    type: "record_created",
    actor: WRITER,
    at: AT,
    payload: { record_id: id, title: `记录${id}`, purpose: `${id}讲的是什么`, key_points: [{ kp_id: "k1", text: `${id}的结论` }], detail: `${id}的详细内容。`, parent_id: parent, source_ids: [], ...extra } as never,
  };
}

/** R ─ A ─ A1 ─ A11；R ─ B（被 C 取代）；R ─ C；R 的进展链接 A、C。 */
function events(): NewEvent[] {
  return [
    record("R", null, { root_state: { goal: "目标", progress: "现状：A 已完成 [[A]]\n下一步：接着做 C [[C]]", basis: [{ record_id: "A", semantic_version: 1 }, { record_id: "C", semantic_version: 1 }] } }),
    record("A", "R", { detail: LONG_DETAIL }),
    record("A1", "A"),
    record("A11", "A1"),
    record("B", "R"),
    record("C", "R"),
  ];
}

function withStore(body: (store: Store) => void): void {
  const { store, cleanup } = openTempStore();
  try {
    store.appendEvents(events());
    body(store);
  } finally {
    cleanup();
  }
}

describe("正文小节与进展索引的解析", () => {
  test("小节：段首标签、Markdown 标题各成一节", () => {
    expect(detailSections(LONG_DETAIL).map((section) => section.head)).toEqual(["代理独立", "网络与防滥用", "恢复"]);
    expect(detailSections(LONG_DETAIL)[2]?.text).toBe("紧急回滚执行 rollback.py，会重开旧面板，仅供应急。");
  });

  test("没有标签时用第一句当小标题，太长截断", () => {
    const head = detailSections("这是一句很长很长很长很长很长很长很长很长很长很长的开头。后面还有。")[0]?.head ?? "";
    expect(head.endsWith("…")).toBe(true);
    expect(Array.from(head).length).toBe(25);
  });

  test("进展：三种开头、取出链接；有一行不合格式就当旧写法", () => {
    expect(parseProgress("现状：好了 [[r1]]\n- 未决：还没定")).toEqual([
      { kind: "现状", text: "好了 [[r1]]", links: ["r1"] },
      { kind: "未决", text: "还没定", links: [] },
    ]);
    expect(parseProgress("部署完成，下一步看 r12")).toBeNull();
  });
});

describe("目录与按层读", () => {
  test("outline 默认展开两层，更深的折叠成计数；被取代的只留指向", () => {
    withStore((store) => {
      store.appendEvents([{ type: "record_superseded", actor: WRITER, at: AT, payload: { old_id: "B", new_id: "C", children: [] } }]);
      const result = outline(asAgent(store, "agent:test", AT), { root: "R" });
      expect(result.cards.map((card) => [card.record_id, card.depth, card.folded ?? 0])).toEqual([
        ["A", 1, 0],
        ["A1", 2, 1],
        ["B", 1, 0],
        ["C", 1, 0],
      ]);
      const superseded = result.cards.find((card) => card.record_id === "B");
      expect(superseded).toMatchObject({ purpose: "", superseded_by: "C" });
      expect(result.progress).toContain("[[A]]");
      expect(store.tokenReads(result.token)).not.toBeNull();
      expect(outline(asAgent(store, "agent:test", AT), { root: "A1", depth: 1 }).cards.map((card) => card.record_id)).toEqual(["A11"]);
    });
  });

  test("read 要点：没有正文，只有各节的小标题和编号", () => {
    withStore((store) => {
      const view = read(asAgent(store, "agent:test", AT), { ids: ["A"], level: "要点" }).records[0];
      expect(view?.detail).toBeUndefined();
      expect(view?.sections?.map((section) => [section.handle, section.head])).toEqual([
        ["A#1", "代理独立"],
        ["A#2", "网络与防滥用"],
        ["A#3", "恢复"],
      ]);
      expect(view?.key_points.map((point) => point.text)).toEqual(["A的结论"]);
    });
  });

  test("read 小节编号：只取那一节；不存在的节算缺失；不写 level 仍是全文", () => {
    withStore((store) => {
      const result = read(asAgent(store, "agent:test", AT), { ids: ["A#3", "A#9"] });
      expect(result.missing).toEqual(["A#9"]);
      expect(result.records[0]?.section).toEqual({ handle: "A#3", head: "恢复", text: "紧急回滚执行 rollback.py，会重开旧面板，仅供应急。" });
      expect(result.records[0]?.detail).toBeUndefined();
      expect(read(asAgent(store, "agent:test", AT), { ids: ["A"] }).records[0]?.detail).toBe(LONG_DETAIL);
    });
  });

  test("search 命中正文时 open 指到那一节", () => {
    withStore((store) => {
      const hit = search(asAgent(store, "agent:test", AT), { query: "紧急回滚" }).hits.find((item) => item.id === "A");
      expect(hit?.open).toBe("A#3");
    });
  });
});

describe("进展索引：可能过时与写入检查", () => {
  test("链接的记录改过或被取代，trees 标成可能过时", () => {
    withStore((store) => {
      expect(trees(asAgent(store, "agent:test", AT)).trees[0]?.stale).toEqual([]);
      store.appendEvents([{ type: "record_superseded", actor: WRITER, at: AT, payload: { old_id: "C", new_id: "B", children: [] } }]);
      expect(trees(asAgent(store, "agent:test", AT)).trees[0]?.stale).toEqual(["C"]);
    });
  });

  test("现状行没链接、链接没列进依据，一次报全", () => {
    withStore((store) => {
      const ctx = asAgent(store, WRITER, AT);
      const token = read(ctx, { ids: ["R", "A", "C"] }).token;
      const result = commit(ctx, { token, ops: [{ op: "update_root_state", record: "R", goal: "目标", progress: "现状：没有链接\n下一步：做 C [[C]]", basis: [{ record: "A", semantic_version: 1 }] }] });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.errors.map((error) => [error.code, (error as { problems?: string[] }).problems])).toEqual([
        ["PROGRESS_FORMAT", ["现状行没有链接依据记录"]],
        ["PROGRESS_FORMAT", ["链接的 C 没列进 basis"]],
      ]);
    });
  });

  test("同批新建的记录写 [[$r1]]，落库时换成正式编号", () => {
    withStore((store) => {
      const ctx = asAgent(store, WRITER, AT);
      const token = read(ctx, { ids: ["R", "A"] }).token;
      const result = commit(ctx, {
        token,
        ops: [
          { op: "create", as: "$r1", parent: "R", title: "新结论：入站只放行三个端口", purpose: "服务器入站端口的现状", key_points: [{ text: "入站只放行三个端口" }], detail: "入站只放行三个端口。" },
          { op: "update_root_state", record: "R", goal: "目标", progress: "现状：端口已收紧 [[$r1]]", basis: [] },
        ],
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const id = result.created["$r1"];
      expect(store.state.records.get("R")?.progress).toBe(`现状：端口已收紧 [[${id}]]`);
    });
  });
});

describe("写法提醒", () => {
  test("卡面写成“记录……”、长正文只有一节，都会提醒", () => {
    const advice = writingAdvice({ title: "服务器端口收紧", purpose: "记录服务器端口收紧的结论", key_points: ["入站只放行三个端口"], detail: "很长".repeat(300) });
    expect(advice.some((item) => item.includes("卡面"))).toBe(true);
    expect(advice.some((item) => item.includes("只有一节"))).toBe(true);
  });
});

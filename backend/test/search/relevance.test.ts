import { describe, expect, test } from "bun:test";
import { sampleEvents } from "../../../scripts/search-benchmark";
import { highlights } from "../../../shared/search-fragments";
import { createNote, saveNote, trashNote } from "../../src/ops/notes";
import { relatedToNote, search } from "../../src/ops/read";
import { excerpt, searchIndexOf, type VectorSource } from "../../src/search/engine";
import { chunkText, type Unit } from "../../src/search/units";
import { wantsVectors } from "../../src/search/query";
import { asAgent, asUser, openTempStore } from "../support/helpers";

function scenario(run: (store: ReturnType<typeof openTempStore>["store"]) => void) {
  const { store, cleanup } = openTempStore();
  try {
    store.write(sampleEvents());
    run(store);
  } finally { cleanup(); }
}

const blocks = (text: string) => [{ type: "paragraph", content: [{ type: "text", text }] }];
const vector = (score: number) => new Float32Array([score, Math.sqrt(1 - score ** 2)]);
const semantic = (get: (unit: Unit) => number): VectorSource => ({
  query: vector(1), floor: 0.5, vectorOf: unit => vector(get(unit)),
});

describe("精确查找、混合排序与证据", () => {
  test("三种实体同一排序，编号先于同名标题，笔记、原文的标题也可精确命中", () => scenario(store => {
    const ctx = asAgent(store);
    for (const [query, id, match] of [
      ["Ｒ２", "r2", "id"], ["NoTe2", "note2", "id"], ["S2", "s2", "id"],
      ["读书会纪要", "note1", "title"], ["图书借阅告示", "s2", "title"], ["gpu  显存管理", "r13", "title"],
    ] as const) {
      const result = search(ctx, { query });
      expect(result.hits[0]).toMatchObject({ id, match });
      expect(result.hits[0]?.terms).toBeUndefined();
      expect(result.clarify).toBeUndefined();
    }
    expect(search(ctx, { query: "读书会纪要", kind: "record", limit: 1 }).hits.map(h => h.id)).toEqual(["r28"]);
    expect(search(asUser(store), { query: "长日将尽" }).hits[0]?.terms).toContain("长日");
  }));

  test("驼峰、全角、数字、分隔符、缩写和词前缀；错误的具体编号只能是弱匹配", () => scenario(store => {
    const index = searchIndexOf(store);
    for (const [q, id] of [
      ["HTTP client factory", "r7"], ["cacheHitsTotal", "r2"], ["get_user_profile", "r7"],
      ["BT403", "r25"], ["BT-401", "r26"], ["C++", "r20"], ["C#", "r20"], ["C++20", "r20"],
      ["ＨＴＴＰ／２", "r24"], ["XRequestID", "r24"], ["check_cache_state", "note4"], ["ctrl+s", "note5"],
      ["checkcach", "note4"], ["  DbPoolTimeout  ", "r10"],
    ] as const) {
      expect(index.search(store.state, q, { mode: "keyword" }).hits[0]).toMatchObject({ id, mode: "bigram" });
    }
    for (const q of ["BT-999", "HTTP/8", "C++17", "db_lock_count", "123456789"]) {
      expect(index.search(store.state, q).hits.every(h => h.mode === "weak")).toBe(true);
    }
    for (const q of ["BT-403", "C++", "HTTP/2", "getUserProfile", '"原句"', "“原句”"]) expect(wantsVectors(q)).toBe(false);
    expect(wantsVectors("怎么去火车站")).toBe(true);
    expect(wantsVectors("BT-999", "semantic")).toBe(true);
    expect(wantsVectors("有意思的事", "keyword")).toBe(false);
  }));

  test("同一字段里相邻原话才能命中，允许全角标点，不把查询当正则", () => scenario(store => {
    const index = searchIndexOf(store);
    const find = (q: string) => index.search(store.state, q, { vectors: semantic(() => 1) }).hits;
    expect(find("“下次讨论《长日将尽》”")[0]).toMatchObject({ id: "note1", match: "phrase" });
    expect(find('"C++"').map(h => h.id)).toEqual(["r20"]);
    expect(find('"缓存 清理"')).toEqual([]);
    expect(find('"BT403"')).toEqual([]);
    expect(find('"[.*]++"')).toEqual([]);
    expect(find('"暂停借阅资格"')[0]?.terms).toEqual(["暂停借阅资格"]);
  }));

  test("长段跨块、换行、表情和中英文空格，原句仍可查，嵌入正文保留尾部", () => scenario(store => {
    const user = asUser(store);
    const body = "甲".repeat(298) + "春夏交接。\n秋冬交接。 A. B. " + "😀".repeat(210) + " 超长尾章的金丝雀";
    const chunks = chunkText(body);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every(t => t.length <= 360 && !/[\uD800-\uDFFF]/u.test(t))).toBe(true);
    expect(chunks.join("")).toContain("A. B.");
    const created = createNote(user, { folderId: "", title: "文".repeat(220) });
    if (!created.ok) throw Error("创建失败");
    saveNote(user, { noteId: created.id, baseRev: 0, blocks: blocks(body) });
    const result = search(user, { query: '"春夏交接。 秋冬交接。"' });
    expect(result.hits[0]).toMatchObject({ id: created.id, match: "phrase" });
    expect(result.hits[0]?.snippet).toContain("春夏交接。 秋冬交接。");
    const units = searchIndexOf(store).noteUnits(created.id);
    expect(units.at(-1)?.embedText).toContain("超长尾章的金丝雀");
    expect(units.every(u => u.embedText.length <= 470)).toBe(true);
  }));

  test("标题、前缀与内容索引在保存、移入回收站、恢复后同步变更", () => scenario(store => {
    const ctx = asUser(store);
    const lookup = (query: string) => search(ctx, { query, kind: "note" }).hits.map(h => h.id);
    expect(lookup("checkcach")).toContain("note4");
    expect(lookup("发布复盘")).toContain("note4");
    expect(saveNote(ctx, { noteId: "note4", baseRev: 1, title: "冬日随想", blocks: blocks("winterCompass") }).ok).toBe(true);
    expect(lookup("checkcach")).toEqual([]);
    expect(lookup("发布复盘")).not.toContain("note4");
    expect(lookup("wintercom")).toEqual(["note4"]);
    trashNote(ctx, "note4", true);
    expect(lookup("wintercom")).toEqual([]);
    expect(lookup("冬日随想")).toEqual([]);
    expect(lookup("note4")).toEqual([]);
    expect(relatedToNote(ctx, "note4")).toMatchObject({ ok: false });
    trashNote(ctx, "note4", false);
    expect(lookup("冬日随想")).toEqual(["note4"]);
  }));

  test("按类型先筛后排，不受其他类型的前 60 名影响；关键词、语义互相独立", () => scenario(store => {
    const sample = sampleEvents().find(e => e.type === "record_created");
    if (sample?.type !== "record_created") throw Error("缺少记录样本");
    store.write(Array.from({ length: 75 }, (_, i) => ({
      ...sample, payload: { ...sample.payload, record_id: "r" + (100 + i), title: "下次讨论 " + i },
    })));
    const index = searchIndexOf(store);
    const vectors = semantic(u => u.id === "note3" ? 0.7 : u.kind === "record" ? 1 : 0);
    const q = "下次讨论";
    const find = (mode: "hybrid" | "semantic" | "keyword") =>
      index.search(store.state, q, { mode, vectors, kind: "note", limit: 1 }).hits;
    expect(find("keyword")[0]).toMatchObject({ id: "note1", match: "keyword" });
    expect(find("semantic")[0]).toMatchObject({ id: "note3", match: "semantic" });
    expect(find("hybrid")[0]?.id).toBe("note1");
    expect(index.search(store.state, "缓存", { vectors: { ...vectors, vectorOf: () => { throw Error("不应调用"); } }, mode: "keyword" }).hits.length).toBeGreaterThan(0);
    expect(index.search(store.state, q, { mode: "semantic", kind: "note", limit: 1 }).hits).toEqual(find("keyword"));
  }));

  test("语义线索单独标为弱匹配，不抬高判重阈值以下的结果，不使用维度错误的向量", () => scenario(store => {
    const index = searchIndexOf(store);
    const vectors = semantic(u => u.id === "note2" ? 0.485 : 0.15);
    const q = "云雾缭绕山间瀑布";
    expect(index.search(store.state, q, { vectors, mode: "semantic" }).hits).toEqual([]);
    const options = { vectors: { ...vectors, hintFloor: 0.47 } };
    expect(index.search(store.state, q, options).hits[0]).toMatchObject({ id: "note2", mode: "weak", match: "semantic" });
    expect(index.search(store.state, "归档", options).hits.every(h => h.id !== "note2")).toBe(true);
    for (const bad of [[1], [1, 2, 3], [NaN, 0], [Infinity, 0]]) {
      expect(index.search(store.state, q, { vectors: { ...vectors, vectorOf: () => new Float32Array(bad) }, mode: "semantic" }).hits).toEqual([]);
    }
  }));

  test("笔记关联不包含自己、原文或已删除笔记，且不增加事件", () => scenario(store => {
    const index = searchIndexOf(store);
    const vectors = semantic(u => u.kind === "record" ? 0.1 : 0.9);
    const ctx = asUser(store);
    trashNote(ctx, "note2", true);
    const count = store.eventCount();
    const hits = index.related(store.state, "note1", vectors);
    expect(hits.map(h => h.id)).toContain("r28");
    expect(hits.map(h => h.id)).toContain("note3");
    expect(hits.every(h => h.id !== "note1" && h.id !== "note2" && h.kind !== "source")).toBe(true);
    expect(index.related(store.state, "note2", vectors)).toEqual([]);
    expect(relatedToNote(ctx, "note1")).toMatchObject({ semantic: false });
    expect(store.eventCount()).toBe(count);
  }));

  test("语义边缘候选只有互为近邻才补入，单向碰巧相近的不补", () => scenario(store => {
    const index = searchIndexOf(store);
    index.sync(store.state);
    const compare = (competing: boolean) => {
      const query = new Float32Array([1, 0, 0]);
      const near = new Float32Array([0.63, Math.sqrt(1 - 0.63 ** 2), 0]);
      const far = new Float32Array([0, 0, 1]);
      const vectorOf = (unit: Unit) => {
        if (unit.layer === "note" && unit.id === "note3") return query;
        if (unit.layer === "note" && unit.id === "note2") return near;
        if (competing && unit.layer === "note" && unit.id === "note5") return new Float32Array([0, 1, 0]);
        return far;
      };
      const entries = index.allUnits().map(unit => ({ unit, vector: vectorOf(unit) }));
      const vectors: VectorSource = {
        query, floor: 0.6, association: { title: undefined, strong: 0.64 },
        entriesFor: () => entries, vectorOf,
      };
      return index.related(store.state, "note3", vectors).map(hit => hit.id);
    };
    expect(compare(false)).toContain("note2");
    expect(compare(true)).not.toContain("note2");
  }));
});

test("高亮使用原字符串 UTF-16 位置，合并连续片段，跳过无关的前段", () => {
  const text = "😀ＢＴ-４０３ · e\u0301 · oﬃce · <b>账户资料</b>";
  const ranges = highlights(text, ["bt403", "é", "office", "账户", "户资", "资料"]);
  expect(ranges.map(r => text.slice(r.start, r.end))).toEqual(["ＢＴ-４０３", "e\u0301", "oﬃce", "账户资料"]);
  const fragment = excerpt("常用词😀".repeat(60) + "重点答案" + "😀".repeat(70), ["常用词", "重点", "答案"]);
  expect(fragment).toContain("重点答案");
  expect(fragment).not.toMatch(/[\uD800-\uDFFF]/u);
});

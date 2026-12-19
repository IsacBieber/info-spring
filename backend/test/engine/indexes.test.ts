/** 引擎的反向索引 = 从记录和关系直接重算（增量维护不漏不多；快照恢复后也一样）。 */
import { describe, expect, test } from "bun:test";
import { parseEvent } from "../../../shared/schema/event-schemas";
import { bigrams, explainedAbbreviations, normalizeText } from "../../../shared/text";
import { apply } from "../../src/engine/apply";
import { restoreState, serializeState } from "../../src/engine/snapshot";
import { buildTextIndexes, createState, GramIndex, Index, recordText, type LibraryState } from "../../src/engine/state";
import { asStoredEvents } from "../support/scenario";
import { generate } from "../support/generator";
import { openTempStore } from "../support/helpers";

function expectedIndexes(state: LibraryState): Record<string, Array<[string, string[]]>> {
  const build = (fill: (index: Index) => void): Array<[string, string[]]> => {
    const index = new Index();
    fill(index);
    return index.entries();
  };
  const records = [...state.records.values()];
  const relations = [...state.relations.values()];
  return {
    children: build((index) => records.forEach((record) => record.parent !== null && index.add(record.parent, record.id))),
    supportOut: build((index) => relations.filter((relation) => relation.type === "支持").forEach((relation) => index.add(relation.from, relation.id))),
    supportIn: build((index) => relations.filter((relation) => relation.type === "支持").forEach((relation) => index.add(relation.to, relation.id))),
    relationsOf: build((index) => relations.forEach((relation) => (index.add(relation.from, relation.id), index.add(relation.to, relation.id)))),
    contradictionsOf: build((index) => relations.filter((relation) => relation.type === "矛盾").forEach((relation) => (index.add(relation.from, relation.id), index.add(relation.to, relation.id)))),
    basisOf: build((index) => records.forEach((record) => (record.basis ?? []).forEach((ref) => index.add(ref.record_id, record.id)))),
    citers: build((index) => records.forEach((record) => record.keyPoints.forEach((keyPoint) => keyPoint.cite !== undefined && index.add(keyPoint.cite.source_id, record.id)))),
    evidenceChildren: build((index) => records.forEach((record) => record.evidence && record.evidenceParent !== null && index.add(record.evidenceParent, record.id))),
    rangesBySource: build((index) => [...state.quoteRanges.entries()].forEach(([key, range]) => index.add(range.source_id, key))),
    titles: build((index) => records.forEach((record) => record.valid && index.add(normalizeText(record.title), record.id))),
    abbreviations: build((index) => records.forEach((record) => record.valid && explainedAbbreviations(recordText(record)).forEach((abbreviation) => index.add(abbreviation, record.id)))),
    search: build((index) => records.forEach((record) => bigrams(recordText(record)).forEach((gram) => index.add(gram, record.id)))),
  };
}

function actualIndexes(state: LibraryState): Record<string, Array<[string, string[]]>> {
  const names = ["children", "supportOut", "supportIn", "relationsOf", "contradictionsOf", "basisOf", "citers", "evidenceChildren", "rangesBySource", "titles", "abbreviations", "search"] as const;
  return Object.fromEntries(names.map((name) => [name, (state[name] as { entries(): Array<[string, string[]]> }).entries()]));
}

describe("引擎的反向索引", () => {
  test("普通修订按旧实现重建引文区间，连快照中的区间顺序也保持一致", () => {
    const { store, cleanup } = openTempStore();
    const at = "2026-10-27T00:00:00Z";
    const actor = "agent:test";
    try {
      store.appendEvents([
        { type: "source_captured", actor, at, payload: { source_id: "s", kind: "手动", locator: "测试", text: "苹果香蕉", previous_source_id: null } },
        ...["r1", "r2"].map((id) => ({ type: "record_created" as const, actor, at, payload: { record_id: id, title: id, purpose: "测试", parent_id: null, detail: "内容", source_ids: ["s"], key_points: [{ kp_id: "k", text: "结论", cite: { source_id: "s", quote: "苹果" } }] } })),
      ]);
      expect([...store.state.quoteRanges.keys()]).toEqual(["r1:k", "r2:k"]);
      for (const aspect of ["title", "purpose", "detail"]) {
        store.appendEvents([{ type: "content_revised", actor, at, payload: { record_id: "r1", aspect, value: "修订" } }]);
        expect([...store.state.quoteRanges.keys()]).toEqual(["r2:k", "r1:k"]);
        expect([...store.state.rangesBySource.get("s")]).toEqual(["r2:k", "r1:k"]);
      }
      store.snapshot();
      store.reload();
      expect([...store.state.quoteRanges.keys()]).toEqual(["r2:k", "r1:k"]);
    } finally { cleanup(); }
  });

  test("普通文字修订保留引文位置；换引文、新增、删除、失败回滚及快照恢复仍正确", () => {
    const { store, cleanup } = openTempStore();
    const at = "2026-10-27T00:00:00Z";
    const actor = "agent:test";
    try {
      store.appendEvents([
        { type: "source_captured", actor, at, payload: { source_id: "s1", kind: "手动", locator: "一", text: " 甲\n\t乙。", previous_source_id: null } },
        { type: "source_captured", actor, at, payload: { source_id: "s2", kind: "手动", locator: "二", text: "丙😀丁。", previous_source_id: null } },
        { type: "record_created", actor, at, payload: { record_id: "r", title: "记录", purpose: "测试", parent_id: null, detail: "内容", source_ids: ["s1"], key_points: [{ kp_id: "k1", text: "结论", cite: { source_id: "s1", quote: "甲 乙" } }] } },
      ]);
      const initial = { source_id: "s1", start: 1, end: 5, record_id: "r", kp_id: "k1" };
      for (const aspect of ["title", "purpose", "detail"]) {
        store.appendEvents([{ type: "content_revised", actor, at, payload: { record_id: "r", aspect, value: "新文字" } }]);
        expect([...store.state.quoteRanges.values()]).toEqual([initial]);
      }
      store.appendEvents([{ type: "content_revised", actor, at, payload: { record_id: "r", aspect: "key:k1", value: { text: "换引文", cite: { source_id: "s2", quote: "丙😀" } } } }]);
      const changed = { source_id: "s2", start: 0, end: 3, record_id: "r", kp_id: "k1" };
      expect([...store.state.quoteRanges.values()]).toEqual([changed]);
      expect([...store.state.citers.get("s1")]).toEqual([]);
      expect([...store.state.rangesBySource.get("s1")]).toEqual([]);
      expect(() => store.write([{ type: "content_revised", actor, at, payload: { record_id: "r", aspect: "key_remove:k1", value: null } }], { failAfter: "apply" })).toThrow();
      expect([...store.state.quoteRanges.values()]).toEqual([changed]);
      store.appendEvents([{ type: "content_revised", actor, at, payload: { record_id: "r", aspect: "key_add", value: { kp_id: "k2", text: "加引文", cite: { source_id: "s1", quote: "甲 乙" } } } }]);
      expect(store.state.quoteRanges.size).toBe(2);
      store.appendEvents([{ type: "content_revised", actor, at, payload: { record_id: "r", aspect: "key_remove:k1", value: null } }]);
      expect([...store.state.quoteRanges.values()]).toEqual([{ ...initial, kp_id: "k2" }]);
      store.snapshot();
      store.reload();
      expect([...store.state.quoteRanges.values()]).toEqual([{ ...initial, kp_id: "k2" }]);
      expect(actualIndexes(store.state)).toEqual(expectedIndexes(store.state));
      expect(store.verify().ok).toBe(true);
    } finally { cleanup(); }
  });

  test("30 个种子 × 200 条：增量维护的索引 = 直接重算；快照恢复后也相等", () => {
    for (let seed = 1; seed <= 30; seed += 1) {
      const events = generate(seed, 200).events;
      const sources = new Map(events.flatMap((event) => (event.type === "source_captured" ? [[event.payload.source_id, event.payload.text] as const] : [])));
      const state = createState();
      asStoredEvents(events).forEach((stored, index) => {
        const original = events[index];
        apply(state, parseEvent(original?.type === "source_captured" ? { ...stored, payload: { ...stored.payload, text: original.payload.text } } : stored));
      });
      expect(actualIndexes(state)).toEqual(expectedIndexes(state));
      const restored = restoreState(serializeState(state), (id) => sources.get(id) ?? "");
      expect(actualIndexes(restored)).toEqual(actualIndexes(state));

      // 恢复后仍有事件：只在全部套完后建索引，结果也应与增量维护一致。
      const deferred = restoreState(serializeState(state), (id) => sources.get(id) ?? "", { deferTextIndexes: true });
      const lastRecord = [...deferred.records.values()].find((record) => record.valid);
      if (lastRecord === undefined) throw new Error("没有有效记录");
      const revised = parseEvent({ seq: state.seq + 1, id: `tail${seed}`, type: "content_revised", actor: "agent:tail", at: "2026-10-26T00:00:00Z", call_id: null, via: null, payload: { record_id: lastRecord.id, aspect: "title", value: "恢复后的新标题" } });
      apply(state, revised);
      apply(deferred, revised);
      buildTextIndexes(deferred);
      expect(actualIndexes(deferred)).toEqual(actualIndexes(state));
      expect(actualIndexes(deferred)).toEqual(expectedIndexes(deferred));
    }
  });
});

test("流式二元组与原定义一致，恢复时按记录去重，空串不占序号", () => {
  const index = new GramIndex();
  const texts = ["", " \n\t", "一", "😀", "字 字　字 字", "小🍎和 \n 大🍎", "e\u0301 A\u00a0B", "😀😀😀", "甲\ufeff乙\r\n丁"];
  const expected = new Index();
  for (const [i, text] of texts.entries()) {
    const chars = Array.from(normalizeText(text)).filter(c => c.trim().length > 0);
    const old = new Set(chars.length < 2 ? chars : chars.slice(1).map((c, j) => chars[j]! + c));
    expect([...bigrams(text)]).toEqual([...old]);
    index.addText(String(i), text);
    for (const gram of old) expected.add(gram, String(i));
  }
  expect(index.entries()).toEqual(expected.entries());
  expect(index.size).toBe(texts.length - 2);
});

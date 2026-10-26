/** 引擎的反向索引 = 从记录和关系直接重算（增量维护不漏不多；快照恢复后也一样）。 */
import { describe, expect, test } from "bun:test";
import { parseEvent } from "../../../shared/schema/event-schemas";
import { bigrams, explainedAbbreviations, normalizeText } from "../../../shared/text";
import { apply } from "../../src/engine/apply";
import { restoreState, serializeState } from "../../src/engine/snapshot";
import { buildTextIndexes, createState, Index, recordText, type LibraryState } from "../../src/engine/state";
import { asStoredEvents } from "../support/scenario";
import { generate } from "../support/generator";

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

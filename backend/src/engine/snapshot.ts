/**
 * 快照（代码改进方案 3.2）：把内存状态压成一个字段存进账本，启动时从最近的快照接着套事件。
 * 反向索引不存，恢复时从记录和关系重建；原文全文也不存（账本的原文表里有）。
 */
import { gunzipSync, gzipSync } from "node:zlib";
import type { EventOf } from "../../../shared/schema/event-schemas";
import { buildTextIndexes, createState, type FolderState, type LibraryState, type NoteState, type QuoteRange, type RecordState, type Relation } from "./state";

interface SnapshotData {
  readonly version: 1;
  readonly seq: number;
  readonly records: Array<Omit<RecordState, "authors"> & { authors: Array<[string, string]> }>;
  readonly relations: Relation[];
  readonly sources: Array<{ id: string; kind: string; locator: string; previous: string | null }>;
  readonly quoteRanges: Array<[string, QuoteRange]>;
  readonly notes: NoteState[];
  readonly folders: FolderState[];
  readonly review: {
    readonly runs: Array<EventOf<"run_started">>;
    readonly proposals: Array<EventOf<"proposal_submitted">>;
    readonly decisions: Array<EventOf<"review_decided">>;
    readonly undone: string[];
    readonly watch: Array<[string, Array<{ seq: number; via: string | null; position: boolean }>]>;
    /** 目标、单位、看过时的序号；旧快照没有这一项。 */
    readonly seen?: Array<[string, string, number]>;
  };
}

export function serializeState(state: LibraryState): Uint8Array {
  const data: SnapshotData = {
    version: 1,
    seq: state.seq,
    records: [...state.records.values()].map((record) => ({ ...record, authors: [...record.authors.entries()] })),
    relations: [...state.relations.values()],
    sources: [...state.sources.values()].map((source) => ({ id: source.id, kind: source.kind, locator: source.locator, previous: source.previous })),
    quoteRanges: [...state.quoteRanges.entries()],
    notes: [...state.notes.values()],
    folders: [...state.folders.values()],
    review: {
      runs: [...state.review.runs.values()],
      proposals: [...state.review.proposals.values()],
      decisions: state.review.decisions,
      undone: [...state.review.undone],
      watch: [...state.review.watch.entries()],
      seen: [...state.review.seen.entries()].flatMap(([goal, byId]) => [...byId.entries()].map(([id, seq]): [string, string, number] => [goal, id, seq])),
    },
  };
  return gzipSync(Buffer.from(JSON.stringify(data), "utf8"));
}

export function restoreState(blob: Uint8Array, sourceText: (sourceId: string) => string, options: { deferTextIndexes?: boolean } = {}): LibraryState {
  const data = JSON.parse(gunzipSync(blob).toString("utf8")) as SnapshotData;
  if (data.version !== 1) throw new Error(`快照格式 ${String(data.version)} 不认识`);
  const state = createState();
  state.seq = data.seq;
  for (const raw of data.records) {
    const record: RecordState = { ...raw, authors: new Map(raw.authors) };
    state.records.set(record.id, record);
    if (record.parent !== null) state.children.add(record.parent, record.id);
    for (const ref of record.basis ?? []) state.basisOf.add(ref.record_id, record.id);
    for (const keyPoint of record.keyPoints) if (keyPoint.cite !== undefined) state.citers.add(keyPoint.cite.source_id, record.id);
    if (record.evidence && record.evidenceParent !== null) state.evidenceChildren.add(record.evidenceParent, record.id);
  }
  for (const relation of data.relations) {
    state.relations.set(relation.id, relation);
    state.relationsOf.add(relation.from, relation.id);
    state.relationsOf.add(relation.to, relation.id);
    if (relation.type === "支持") {
      state.supportOut.add(relation.from, relation.id);
      state.supportIn.add(relation.to, relation.id);
    }
    if (relation.type === "矛盾") {
      state.contradictionsOf.add(relation.from, relation.id);
      state.contradictionsOf.add(relation.to, relation.id);
    }
  }
  for (const source of data.sources) state.sources.set(source.id, { ...source, text: sourceText(source.id) });
  for (const [key, range] of data.quoteRanges) {
    state.quoteRanges.set(key, range);
    state.rangesBySource.add(range.source_id, key);
  }
  state.textIndexed = false; // 文字索引由调用方在套完之后的事件后一次建好（buildTextIndexes）
  for (const note of data.notes) state.notes.set(note.id, note);
  for (const folder of data.folders) state.folders.set(folder.id, folder);
  for (const run of data.review.runs) state.review.runs.set(run.payload.run_id, run);
  for (const proposal of data.review.proposals) state.review.proposals.set(proposal.payload.proposal_id, proposal);
  state.review.decisions.push(...data.review.decisions);
  for (const id of data.review.undone) state.review.undone.add(id);
  for (const [id, changes] of data.review.watch) state.review.watch.set(id, changes);
  for (const [goal, id, seq] of data.review.seen ?? []) {
    let byId = state.review.seen.get(goal);
    if (byId === undefined) state.review.seen.set(goal, (byId = new Map()));
    byId.set(id, seq);
  }
  if (options.deferTextIndexes !== true) buildTextIndexes(state);
  return state;
}

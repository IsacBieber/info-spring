/**
 * 参考实现（测试方案 4.1，J4）：按定义直接从事件列表算 P1–P9。
 *
 * 规矩：不引用 backend/src 的任何东西，只用 shared/schema 的类型和 shared/text
 * 的引文查找；不建增量结构，每次调用都从头扫一遍事件（慢没关系，测试只用小规模序列）。
 */
import type { StoredEvent } from "../../../shared/schema/events";
import { findQuote } from "../../../shared/text";

export type OracleValue = string | number | null;
export type OracleRow = Record<string, OracleValue>;
export type OracleTables = Record<string, OracleRow[]>;

export interface OracleSource {
  readonly source_id: string;
  readonly text: string;
}

interface OracleKeyPoint {
  readonly kp_id: string;
  readonly text: string;
  readonly cite?: { readonly source_id: string; readonly quote: string };
}

interface OracleRecord {
  title: string;
  purpose: string;
  keyPoints: OracleKeyPoint[];
  detail: string;
  goal: string | null;
  progress: string | null;
  basis: unknown[] | null;
  parentId: string | null;
  semanticVersion: number;
  positionVersion: number;
  contentVersion: number;
  positionSeq: number;
  valid: number;
  supersededBy: string | null;
  marked: number;
  authors: Map<string, string>;
}

const TABLE_ORDER = [
  "d_p1_records",
  "d_p2_versions",
  "d_p3_authors",
  "d_p4_children",
  "d_p5_roots",
  "d_p6_valid",
  "d_p7_relations",
  "d_p8_decisions",
  "d_p9_quote_ranges",
] as const;

function hasRootState(record: OracleRecord): boolean {
  return record.goal !== null || record.progress !== null;
}

function nextKeyPointId(existing: readonly OracleKeyPoint[]): string {
  const used = new Set(existing.map((keyPoint) => keyPoint.kp_id));
  let next = existing.length + 1;
  while (used.has(`k${next}`)) next += 1;
  return `k${next}`;
}

/** 按定义算：输入全部事件与原文，输出九张派生表（行按主键排序，方便逐行比较）。 */
export function computeOracle(events: readonly StoredEvent[], sources: readonly OracleSource[]): OracleTables {
  const records = new Map<string, OracleRecord>();
  const relations = new Map<string, { type: string; from: string; to: string; reason: string; cite: string | null; addedSeq: number }>();

  const bump = (recordId: string, delta: Partial<{ semantic: number; position: number; content: number }>): void => {
    const record = records.get(recordId);
    if (record === undefined) throw new Error(`oracle：记录 ${recordId} 不存在`);
    record.semanticVersion += delta.semantic ?? 0;
    record.positionVersion += delta.position ?? 0;
    record.contentVersion += delta.content ?? 0;
  };

  for (const event of events) {
    const payload = event.payload;
    switch (event.type) {
      case "record_created": {
        const created = payload as {
          record_id: string;
          title: string;
          purpose: string;
          key_points?: OracleKeyPoint[];
          detail: string;
          parent_id: string | null;
          root_state?: { goal: string; progress: string; basis: unknown[] };
        };
        const keyPoints = (created.key_points ?? []).map((keyPoint) => ({ ...keyPoint }));
        const record: OracleRecord = {
          title: created.title,
          purpose: created.purpose,
          keyPoints,
          detail: created.detail,
          goal: created.root_state?.goal ?? null,
          progress: created.root_state?.progress ?? null,
          basis: created.root_state === undefined ? null : created.root_state.basis,
          parentId: created.parent_id,
          semanticVersion: 1,
          positionVersion: 1,
          contentVersion: 1,
          positionSeq: event.seq,
          valid: 1,
          supersededBy: null,
          marked: 0,
          authors: new Map<string, string>(),
        };
        for (const aspect of ["title", "purpose", "detail"]) {
          record.authors.set(aspect, event.actor);
        }
        for (const keyPoint of keyPoints) {
          record.authors.set(`key:${keyPoint.kp_id}`, event.actor);
        }
        if (created.root_state !== undefined) {
          record.authors.set("goal", event.actor);
          record.authors.set("progress", event.actor);
        }
        records.set(created.record_id, record);
        break;
      }
      case "content_revised": {
        const revised = payload as { record_id: string; aspect: string; value?: unknown };
        const record = records.get(revised.record_id);
        if (record === undefined) throw new Error(`oracle：修订的记录不存在 ${revised.record_id}`);
        record.semanticVersion += 1;
        record.contentVersion += 1;
        if (revised.aspect === "title" || revised.aspect === "purpose" || revised.aspect === "detail") {
          const value = typeof revised.value === "string" ? revised.value : "";
          if (revised.aspect === "title") record.title = value;
          else if (revised.aspect === "purpose") record.purpose = value;
          else record.detail = value;
          record.authors.set(revised.aspect, event.actor);
        } else if (revised.aspect.startsWith("key:")) {
          const kpId = revised.aspect.slice(4);
          const index = record.keyPoints.findIndex((keyPoint) => keyPoint.kp_id === kpId);
          if (index < 0) throw new Error(`oracle：关键结论不存在 ${kpId}`);
          const old = record.keyPoints[index];
          if (old === undefined) throw new Error("oracle：关键结论缺失");
          let updated: OracleKeyPoint;
          if (typeof revised.value === "string") {
            updated = { ...old, text: revised.value };
          } else if (revised.value !== null && typeof revised.value === "object") {
            const patch = revised.value as { text?: string; cite?: OracleKeyPoint["cite"] };
            updated = {
              kp_id: old.kp_id,
              text: patch.text ?? old.text,
              ...(patch.cite === undefined ? (old.cite === undefined ? {} : { cite: old.cite }) : { cite: patch.cite }),
            };
          } else {
            updated = old;
          }
          record.keyPoints[index] = updated;
          record.authors.set(revised.aspect, event.actor);
        } else if (revised.aspect === "key_add") {
          const patch = (revised.value ?? {}) as { kp_id?: string; text?: string; cite?: OracleKeyPoint["cite"] };
          const used = new Set(record.keyPoints.map((keyPoint) => keyPoint.kp_id));
          const kpId = patch.kp_id === undefined || used.has(patch.kp_id) ? nextKeyPointId(record.keyPoints) : patch.kp_id;
          const added: OracleKeyPoint = {
            kp_id: kpId,
            text: patch.text ?? "",
            ...(patch.cite === undefined ? {} : { cite: patch.cite }),
          };
          record.keyPoints.push(added);
          record.authors.set(`key:${kpId}`, event.actor);
        } else if (revised.aspect.startsWith("key_remove:")) {
          const kpId = revised.aspect.slice("key_remove:".length);
          record.keyPoints = record.keyPoints.filter((keyPoint) => keyPoint.kp_id !== kpId);
          record.authors.delete(`key:${kpId}`);
        } else {
          throw new Error(`oracle：不认识的修订位置 ${revised.aspect}`);
        }
        break;
      }
      case "record_moved": {
        const moved = payload as { record_id: string; new_parent_id: string | null };
        const record = records.get(moved.record_id);
        if (record === undefined) throw new Error(`oracle：移动的记录不存在 ${moved.record_id}`);
        record.parentId = moved.new_parent_id;
        record.positionVersion += 1;
        record.positionSeq = event.seq;
        break;
      }
      case "relation_added": {
        const relation = payload as { relation_id: string; type: string; from: string; to: string; reason: string; cite?: unknown };
        let from = relation.from;
        let to = relation.to;
        if ((relation.type === "矛盾" || relation.type === "相关") && from > to) {
          const swap = from;
          from = to;
          to = swap;
        }
        relations.set(relation.relation_id, {
          type: relation.type,
          from,
          to,
          reason: relation.reason,
          cite: relation.cite === undefined ? null : JSON.stringify(relation.cite),
          addedSeq: event.seq,
        });
        bump(relation.from, { semantic: 1 });
        bump(relation.to, { semantic: 1 });
        break;
      }
      case "relation_withdrawn": {
        const relationId = (payload as { relation_id: string }).relation_id;
        const relation = relations.get(relationId);
        if (relation === undefined) throw new Error(`oracle：撤回的关系不存在 ${relationId}`);
        bump(relation.from, { semantic: 1 });
        bump(relation.to, { semantic: 1 });
        relations.delete(relationId);
        break;
      }
      case "decision_marked":
      case "decision_unmarked": {
        const recordId = (payload as { record_id: string }).record_id;
        const record = records.get(recordId);
        if (record === undefined) throw new Error(`oracle：标记决定的记录不存在 ${recordId}`);
        record.marked = event.type === "decision_marked" ? 1 : 0;
        record.semanticVersion += 1;
        break;
      }
      case "root_state_updated": {
        const updated = payload as { record_id: string; goal: string; progress: string; basis: unknown[] };
        const record = records.get(updated.record_id);
        if (record === undefined) throw new Error(`oracle：更新现状的记录不存在 ${updated.record_id}`);
        record.goal = updated.goal;
        record.progress = updated.progress;
        record.basis = updated.basis;
        record.authors.set("goal", event.actor);
        record.authors.set("progress", event.actor);
        record.semanticVersion += 1;
        record.contentVersion += 1;
        break;
      }
      case "record_superseded": {
        const superseded = payload as { old_id: string; new_id: string };
        const old = records.get(superseded.old_id);
        if (old === undefined) throw new Error(`oracle：被取代的记录不存在 ${superseded.old_id}`);
        old.valid = 0;
        old.supersededBy = superseded.new_id;
        old.semanticVersion += 1;
        bump(superseded.new_id, { semantic: 1 });
        break;
      }
      default:
        break; // 其余事件不影响 P1–P9
    }
  }

  // 全量定义：P5 从最终的父子结构往上走到根；P9 从最终的关键结论重查引文。
  const rootOf = (recordId: string, seen = new Set<string>()): string | null => {
    const record = records.get(recordId);
    if (record === undefined) return null;
    if (seen.has(recordId)) return null;
    seen.add(recordId);
    if (record.parentId === null) {
      return hasRootState(record) ? recordId : null;
    }
    return rootOf(record.parentId, seen);
  };

  const p1: OracleRow[] = [];
  const p2: OracleRow[] = [];
  const p3: OracleRow[] = [];
  const p4: OracleRow[] = [];
  const p5: OracleRow[] = [];
  const p6: OracleRow[] = [];
  const p7: OracleRow[] = [];
  const p8: OracleRow[] = [];
  const p9: OracleRow[] = [];

  const sourceById = new Map(sources.map((source) => [source.source_id, source.text]));

  for (const [recordId, record] of records) {
    const rootId = record.parentId === null
      ? (hasRootState(record) ? recordId : null)
      : rootOf(record.parentId);
    const isRoot = record.parentId === null && hasRootState(record) ? 1 : 0;
    p1.push({
      record_id: recordId,
      title: record.title,
      purpose: record.purpose,
      key_points: JSON.stringify(record.keyPoints),
      detail: record.detail,
      goal: record.goal,
      progress: record.progress,
      basis: record.basis === null ? null : JSON.stringify(record.basis),
      parent_id: record.parentId,
      is_root: isRoot,
    });
    p2.push({
      record_id: recordId,
      semantic_version: record.semanticVersion,
      position_version: record.positionVersion,
      content_version: record.contentVersion,
    });
    for (const [aspect, author] of record.authors) {
      p3.push({ record_id: recordId, aspect, author });
    }
    if (record.parentId !== null) {
      p4.push({
        child_id: recordId,
        parent_id: record.parentId,
        added_seq: record.positionSeq,
      });
    }
    p5.push({ record_id: recordId, root_id: rootId });
    p6.push({ record_id: recordId, valid: record.valid, superseded_by: record.supersededBy });
    // 被取代的记录：区间移除（事件与派生值 3.2：取代时被取代记录的区间移除）。
    if (record.valid !== 0) {
      for (const keyPoint of record.keyPoints) {
        if (keyPoint.cite === undefined) continue;
        const sourceText = sourceById.get(keyPoint.cite.source_id);
        if (sourceText === undefined) continue;
        const found = findQuote(sourceText, keyPoint.cite.quote);
        if (found.kind !== "found") continue;
        p9.push({
          id: `${recordId}:${keyPoint.kp_id}`,
          source_id: keyPoint.cite.source_id,
          start: found.originalStart,
          end: found.originalEnd,
          record_id: recordId,
          kp_id: keyPoint.kp_id,
        });
      }
    }
    p8.push({ record_id: recordId, marked: record.marked });
  }
  for (const [relationId, relation] of relations) {
    p7.push({
      relation_id: relationId,
      type: relation.type,
      from_id: relation.from,
      to_id: relation.to,
      reason: relation.reason,
      cite: relation.cite,
      added_seq: relation.addedSeq,
    });
  }

  const sortRows = (rows: OracleRow[], keyColumn: string): OracleRow[] =>
    rows.sort((left, right) => String(left[keyColumn] ?? "").localeCompare(String(right[keyColumn] ?? "")));

  const tables: OracleTables = {
    d_p1_records: sortRows(p1, "record_id"),
    d_p2_versions: sortRows(p2, "record_id"),
    d_p3_authors: sortRows(p3, "record_id"),
    d_p4_children: sortRows(p4, "child_id"),
    d_p5_roots: sortRows(p5, "record_id"),
    d_p6_valid: sortRows(p6, "record_id"),
    d_p7_relations: sortRows(p7, "relation_id"),
    d_p8_decisions: sortRows(p8, "record_id"),
    d_p9_quote_ranges: sortRows(p9, "id"),
  };
  for (const table of TABLE_ORDER) {
    if (!(table in tables)) throw new Error(`oracle：漏了 ${table}`);
  }
  return tables;
}

/**
 * 基础投影 P1–P9（事件与派生值 3.2）：在写入的同一个事务里增量维护。
 *
 * 每个 applyProjection 只读当前派生表、只改受影响的行；行变化记在 ctx.hashOps 里，
 * 由 store 在投影之后统一折算进 d_hash（4.4）。
 *
 * 状态类 S1–S6 不在这里（M3）。
 */
import type { Database } from "bun:sqlite";
import type {
  Cite,
  KeyPoint,
  RecordCreatedPayload,
  RootState,
  StoredEvent,
} from "../../../../shared/schema/events";
import { findQuote } from "../../../../shared/text";
import type { HashOp, SqlValue, TableMeta, TableRow } from "../../store/hash";

export const P1: TableMeta = {
  name: "d_p1_records",
  columns: [
    "record_id",
    "title",
    "purpose",
    "key_points",
    "detail",
    "goal",
    "progress",
    "basis",
    "parent_id",
    "is_root",
  ],
  pkColumns: ["record_id"],
};

export const P2: TableMeta = {
  name: "d_p2_versions",
  columns: ["record_id", "semantic_version", "position_version", "content_version"],
  pkColumns: ["record_id"],
};

export const P3: TableMeta = {
  name: "d_p3_authors",
  columns: ["record_id", "aspect", "author"],
  pkColumns: ["record_id", "aspect"],
};

export const P4: TableMeta = {
  name: "d_p4_children",
  columns: ["child_id", "parent_id", "added_seq"],
  pkColumns: ["child_id"],
};

export const P5: TableMeta = {
  name: "d_p5_roots",
  columns: ["record_id", "root_id"],
  pkColumns: ["record_id"],
};

export const P6: TableMeta = {
  name: "d_p6_valid",
  columns: ["record_id", "valid", "superseded_by"],
  pkColumns: ["record_id"],
};

export const P7: TableMeta = {
  name: "d_p7_relations",
  columns: ["relation_id", "type", "from_id", "to_id", "reason", "cite", "added_seq"],
  pkColumns: ["relation_id"],
};

export const P8: TableMeta = {
  name: "d_p8_decisions",
  columns: ["record_id", "marked"],
  pkColumns: ["record_id"],
};

export const P9: TableMeta = {
  name: "d_p9_quote_ranges",
  columns: ["id", "source_id", "start", "end", "record_id", "kp_id"],
  pkColumns: ["id"],
};

/** P1–P9 全部基础投影表（摘要、重放比较都按这个顺序）。 */
export const P_TABLES: readonly TableMeta[] = [P1, P2, P3, P4, P5, P6, P7, P8, P9];

export interface ProjectionContext {
  readonly db: Database;
  readonly hashOps: HashOp[];
  /** 本条事件写投影时留下的临时信息（例如被撤回关系的两端），供状态类使用。 */
  readonly notes: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// 行读写小工具（所有改动都记进 hashOps）
// ---------------------------------------------------------------------------

function pkWhere(meta: TableMeta): string {
  return meta.pkColumns.map((column) => `${column} = ?`).join(" AND ");
}

function pkValues(meta: TableMeta, row: TableRow): SqlValue[] {
  return meta.pkColumns.map((column) => row[column] ?? null);
}

export function getRowByPk(ctx: ProjectionContext, meta: TableMeta, row: TableRow): TableRow | null {
  const found = ctx.db
    .query(`SELECT * FROM ${meta.name} WHERE ${pkWhere(meta)}`)
    .get(...pkValues(meta, row)) as TableRow | null;
  return found ?? null;
}

/** 写一行（不存在则插入，存在则替换），并把行变化记进 hashOps。 */
export function putRow(ctx: ProjectionContext, meta: TableMeta, row: TableRow): void {
  const oldRow = getRowByPk(ctx, meta, row);
  ctx.hashOps.push({ meta, oldRow, newRow: row });
  const columns = meta.columns;
  const placeholders = columns.map(() => "?").join(", ");
  ctx.db
    .query(`INSERT OR REPLACE INTO ${meta.name} (${columns.join(", ")}) VALUES (${placeholders})`)
    .run(...columns.map((column) => row[column] ?? null));
}

/** 删掉满足条件的行，并把行变化记进 hashOps。 */
export function deleteRows(
  ctx: ProjectionContext,
  meta: TableMeta,
  where: string,
  params: readonly SqlValue[],
): void {
  const rows = ctx.db.query(`SELECT * FROM ${meta.name} WHERE ${where}`).all(...params) as TableRow[];
  for (const row of rows) {
    ctx.hashOps.push({ meta, oldRow: row, newRow: null });
    ctx.db.query(`DELETE FROM ${meta.name} WHERE ${pkWhere(meta)}`).run(...pkValues(meta, row));
  }
}

function bumpVersions(
  ctx: ProjectionContext,
  recordId: string,
  delta: { semantic?: number; position?: number; content?: number },
): void {
  const row = getRowByPk(ctx, P1, { record_id: recordId });
  if (row === null) throw new Error(`派生表里没有记录 ${recordId}（事件的前提不成立）`);
  const versions = getRowByPk(ctx, P2, { record_id: recordId });
  if (versions === null) throw new Error(`派生表里没有 ${recordId} 的版本号`);
  putRow(ctx, P2, {
    record_id: recordId,
    semantic_version: Number(versions["semantic_version"] ?? 0) + (delta.semantic ?? 0),
    position_version: Number(versions["position_version"] ?? 0) + (delta.position ?? 0),
    content_version: Number(versions["content_version"] ?? 0) + (delta.content ?? 0),
  });
}

function rootIdOf(ctx: ProjectionContext, recordId: string): string | null {
  const row = getRowByPk(ctx, P5, { record_id: recordId });
  if (row === null) throw new Error(`派生表里没有 ${recordId} 的树编号`);
  const rootId = row["root_id"];
  return typeof rootId === "string" ? rootId : null;
}

function parseKeyPoints(text: SqlValue): KeyPoint[] {
  if (typeof text !== "string") return [];
  const parsed: unknown = JSON.parse(text);
  return Array.isArray(parsed) ? (parsed as KeyPoint[]) : [];
}

function setAuthors(
  ctx: ProjectionContext,
  recordId: string,
  aspects: readonly string[],
  author: string,
): void {
  for (const aspect of aspects) {
    putRow(ctx, P3, { record_id: recordId, aspect, author });
  }
}

/** 一行记录在 P1 里的根现状是否存在（有目标/进展即视为有）。 */
function hasRootState(row: TableRow): boolean {
  return (row["goal"] ?? null) !== null || (row["progress"] ?? null) !== null;
}

// ---------------------------------------------------------------------------
// P9：引文区间
// ---------------------------------------------------------------------------

function sourceTextOf(ctx: ProjectionContext, sourceId: string): string | null {
  const row = ctx.db.query("SELECT text FROM sources WHERE source_id = ?").get(sourceId) as
    | { text: string }
    | null;
  return row?.text ?? null;
}

/** 按当前关键结论重算一条记录的引文区间（规则总表 2.5 的原位查找）。 */
export function recomputeRecordQuoteRanges(ctx: ProjectionContext, recordId: string): void {
  deleteRows(ctx, P9, "record_id = ?", [recordId]);
  const record = getRowByPk(ctx, P1, { record_id: recordId });
  if (record === null) return;
  for (const keyPoint of parseKeyPoints(record["key_points"] ?? null)) {
    const cite: Cite | undefined = keyPoint.cite;
    if (cite === undefined) continue;
    const text = sourceTextOf(ctx, cite.source_id);
    if (text === null) continue;
    const found = findQuote(text, cite.quote);
    if (found.kind !== "found") continue;
    putRow(ctx, P9, {
      id: `${recordId}:${keyPoint.kp_id}`,
      source_id: cite.source_id,
      start: found.originalStart,
      end: found.originalEnd,
      record_id: recordId,
      kp_id: keyPoint.kp_id,
    });
  }
}

// ---------------------------------------------------------------------------
// 按事件更新 P1–P9
// ---------------------------------------------------------------------------

/** 把一条事件套用到基础投影上（P1–P9）。 */
export function applyProjection(ctx: ProjectionContext, event: StoredEvent): void {
  const payload = event.payload;
  switch (event.type) {
    case "source_captured":
      // 原文行在写入事务里已经插好（sources 表）；这里没有派生值。
      return;

    case "record_created": {
      const created = payload as unknown as RecordCreatedPayload;
      const rootState: RootState | undefined = created.root_state;
      const isRoot = created.parent_id === null && rootState !== undefined ? 1 : 0;
      putRow(ctx, P1, {
        record_id: created.record_id,
        title: created.title,
        purpose: created.purpose,
        key_points: JSON.stringify(created.key_points),
        detail: created.detail,
        goal: rootState?.goal ?? null,
        progress: rootState?.progress ?? null,
        basis: rootState === undefined ? null : JSON.stringify(rootState.basis),
        parent_id: created.parent_id,
        is_root: isRoot,
      });
      putRow(ctx, P2, {
        record_id: created.record_id,
        semantic_version: 1,
        position_version: 1,
        content_version: 1,
      });
      const aspects = ["title", "purpose", "detail", ...created.key_points.map((keyPoint) => `key:${keyPoint.kp_id}`)];
      if (rootState !== undefined) aspects.push("goal", "progress");
      setAuthors(ctx, created.record_id, aspects, event.actor);
      putRow(ctx, P6, { record_id: created.record_id, valid: 1, superseded_by: null });
      putRow(ctx, P8, { record_id: created.record_id, marked: 0 });
      if (created.parent_id !== null) {
        putRow(ctx, P4, {
          child_id: created.record_id,
          parent_id: created.parent_id,
          added_seq: event.seq,
        });
      }
      putRow(ctx, P5, {
        record_id: created.record_id,
        root_id: isRoot === 1 ? created.record_id : created.parent_id === null ? null : rootIdOf(ctx, created.parent_id),
      });
      recomputeRecordQuoteRanges(ctx, created.record_id);
      return;
    }

    case "content_revised": {
      const revised = payload as { record_id?: unknown; aspect?: unknown; value?: unknown };
      const recordId = String(revised.record_id ?? "");
      const aspect = String(revised.aspect ?? "");
      const record = getRowByPk(ctx, P1, { record_id: recordId });
      if (record === null) throw new Error(`修订的记录不存在：${recordId}`);
      const keyPoints = parseKeyPoints(record["key_points"] ?? null);
      let touchedKeys = false;

      if (aspect === "title" || aspect === "purpose" || aspect === "detail") {
        putRow(ctx, P1, { ...record, [aspect]: String(revised.value ?? "") });
        setAuthors(ctx, recordId, [aspect], event.actor);
      } else if (aspect.startsWith("key:")) {
        const kpId = aspect.slice("key:".length);
        const index = keyPoints.findIndex((keyPoint) => keyPoint.kp_id === kpId);
        if (index < 0) throw new Error(`找不到关键结论 ${kpId}`);
        const updated = reviseKeyPoint(keyPoints[index] as KeyPoint, revised.value);
        keyPoints[index] = updated;
        putRow(ctx, P1, { ...record, key_points: JSON.stringify(keyPoints) });
        setAuthors(ctx, recordId, [aspect], event.actor);
        touchedKeys = true;
      } else if (aspect === "key_add") {
        const added = addKeyPoint(keyPoints, revised.value);
        keyPoints.push(added);
        putRow(ctx, P1, { ...record, key_points: JSON.stringify(keyPoints) });
        setAuthors(ctx, recordId, [`key:${added.kp_id}`], event.actor);
        touchedKeys = true;
      } else if (aspect.startsWith("key_remove:")) {
        const kpId = aspect.slice("key_remove:".length);
        const remaining = keyPoints.filter((keyPoint) => keyPoint.kp_id !== kpId);
        putRow(ctx, P1, { ...record, key_points: JSON.stringify(remaining) });
        deleteRows(ctx, P3, "record_id = ? AND aspect = ?", [recordId, `key:${kpId}`]);
        touchedKeys = true;
      } else {
        throw new Error(`不认识的修订位置：${aspect}`);
      }

      bumpVersions(ctx, recordId, { semantic: 1, content: 1 });
      if (touchedKeys) recomputeRecordQuoteRanges(ctx, recordId);
      return;
    }

    case "record_moved": {
      const moved = payload as { record_id?: unknown; new_parent_id?: unknown };
      const recordId = String(moved.record_id ?? "");
      const newParent = moved.new_parent_id === null || moved.new_parent_id === undefined
        ? null
        : String(moved.new_parent_id);
      const record = getRowByPk(ctx, P1, { record_id: recordId });
      if (record === null) throw new Error(`移动的记录不存在：${recordId}`);
      ctx.notes["oldParentId"] = record["parent_id"];
      // 成环检查（规则 B7）：从新父节点沿父指针往上走，路径上不能有自己。
      {
        let cursor = newParent;
        const seen = new Set<string>();
        while (cursor !== null && !seen.has(cursor)) {
          if (cursor === recordId) throw new Error("CYCLE：不能把记录移到自己的后代下");
          seen.add(cursor);
          const parentRow = getRowByPk(ctx, P1, { record_id: cursor });
          const next = parentRow === null ? null : parentRow["parent_id"];
          cursor = typeof next === "string" ? next : null;
        }
      }
      const isRoot = newParent === null && hasRootState(record) ? 1 : 0;
      putRow(ctx, P1, { ...record, parent_id: newParent, is_root: isRoot });
      if (newParent === null) {
        deleteRows(ctx, P4, "child_id = ?", [recordId]);
      } else {
        putRow(ctx, P4, { child_id: recordId, parent_id: newParent, added_seq: event.seq });
      }
      bumpVersions(ctx, recordId, { position: 1 });

      // P5：把整棵子树的 root_id 改成新树（4.3）。
      const subtree = ctx.db
        .query(
          "WITH RECURSIVE sub(id) AS (" +
            "SELECT record_id FROM d_p1_records WHERE record_id = ? " +
            "UNION ALL SELECT c.child_id FROM d_p4_children c JOIN sub s ON c.parent_id = s.id" +
            ") SELECT id FROM sub",
        )
        .all(recordId) as { id: string }[];
      const newRootId =
        isRoot === 1 ? recordId : newParent === null ? null : rootIdOf(ctx, newParent);
      for (const node of subtree) {
        putRow(ctx, P5, { record_id: node.id, root_id: newRootId });
      }
      return;
    }

    case "record_superseded": {
      const superseded = payload as { old_id?: unknown; new_id?: unknown };
      const oldId = String(superseded.old_id ?? "");
      const newId = String(superseded.new_id ?? "");
      bumpVersions(ctx, oldId, { semantic: 1 });
      bumpVersions(ctx, newId, { semantic: 1 });
      putRow(ctx, P6, { record_id: oldId, valid: 0, superseded_by: newId });
      deleteRows(ctx, P9, "record_id = ?", [oldId]);
      return;
    }

    case "relation_added": {
      const relation = payload as {
        relation_id?: unknown;
        type?: unknown;
        from?: unknown;
        to?: unknown;
        reason?: unknown;
        cite?: unknown;
      };
      const type = String(relation.type ?? "");
      let from = String(relation.from ?? "");
      let to = String(relation.to ?? "");
      if ((type === "矛盾" || type === "相关") && from > to) {
        const swap = from;
        from = to;
        to = swap;
      }
      putRow(ctx, P7, {
        relation_id: String(relation.relation_id ?? ""),
        type,
        from_id: from,
        to_id: to,
        reason: String(relation.reason ?? ""),
        cite: relation.cite === undefined || relation.cite === null ? null : JSON.stringify(relation.cite),
        added_seq: event.seq,
      });
      bumpVersions(ctx, from, { semantic: 1 });
      bumpVersions(ctx, to, { semantic: 1 });
      return;
    }

    case "relation_withdrawn": {
      const relationId = String((payload as { relation_id?: unknown }).relation_id ?? "");
      const relation = getRowByPk(ctx, P7, { relation_id: relationId });
      if (relation === null) throw new Error(`撤回的关系不存在：${relationId}`);
      ctx.notes["removedRelation"] = {
        relation_id: relationId,
        type: relation["type"],
        from_id: relation["from_id"],
        to_id: relation["to_id"],
      };
      bumpVersions(ctx, String(relation["from_id"] ?? ""), { semantic: 1 });
      bumpVersions(ctx, String(relation["to_id"] ?? ""), { semantic: 1 });
      deleteRows(ctx, P7, "relation_id = ?", [relationId]);
      return;
    }

    case "decision_marked": {
      const recordId = String((payload as { record_id?: unknown }).record_id ?? "");
      putRow(ctx, P8, { record_id: recordId, marked: 1 });
      bumpVersions(ctx, recordId, { semantic: 1 });
      return;
    }

    case "decision_unmarked": {
      const recordId = String((payload as { record_id?: unknown }).record_id ?? "");
      putRow(ctx, P8, { record_id: recordId, marked: 0 });
      bumpVersions(ctx, recordId, { semantic: 1 });
      return;
    }

    case "root_state_updated": {
      const updated = payload as { record_id?: unknown; goal?: unknown; progress?: unknown; basis?: unknown };
      const recordId = String(updated.record_id ?? "");
      const record = getRowByPk(ctx, P1, { record_id: recordId });
      if (record === null) throw new Error(`更新现状的记录不存在：${recordId}`);
      putRow(ctx, P1, {
        ...record,
        goal: String(updated.goal ?? ""),
        progress: String(updated.progress ?? ""),
        basis: JSON.stringify(updated.basis ?? []),
        is_root: record["parent_id"] === null ? 1 : (record["is_root"] ?? 0),
      });
      setAuthors(ctx, recordId, ["goal", "progress"], event.actor);
      bumpVersions(ctx, recordId, { semantic: 1, content: 1 });
      return;
    }

    case "judgment_recorded":
    case "run_started":
    case "proposal_submitted":
    case "review_decided":
    case "review_undone":
    case "note_created":
    case "note_saved":
    case "note_moved":
    case "folder_created":
    case "folder_renamed":
    case "folder_moved":
    case "note_trashed":
    case "note_restored":
      // 这些事件不影响 P1–P9（状态类、评审队列、笔记在别的模块）。
      return;
    default: {
      const exhaustive: never = event.type;
      throw new Error(`没有处理的事件类型：${String(exhaustive)}`);
    }
  }
}

/** 修订一条关键结论：value 可以是新文字，也可以是 { text?, cite? }。 */
function reviseKeyPoint(keyPoint: KeyPoint, value: unknown): KeyPoint {
  if (typeof value === "string") return { ...keyPoint, text: value };
  if (value !== null && typeof value === "object") {
    const patch = value as { text?: unknown; cite?: unknown };
    return {
      kp_id: keyPoint.kp_id,
      text: patch.text === undefined ? keyPoint.text : String(patch.text),
      ...(patch.cite === undefined ? {} : { cite: patch.cite as Cite }),
    };
  }
  return keyPoint;
}

/** 加一条关键结论：value 是 { kp_id?, text, cite? }；没给 kp_id 就顺延。 */
function addKeyPoint(keyPoints: readonly KeyPoint[], value: unknown): KeyPoint {
  const patch = (value !== null && typeof value === "object" ? value : {}) as {
    kp_id?: unknown;
    text?: unknown;
    cite?: unknown;
  };
  const proposed = patch.kp_id === undefined ? null : String(patch.kp_id);
  const existing = new Set(keyPoints.map((keyPoint) => keyPoint.kp_id));
  let kpId = proposed;
  if (kpId === null || existing.has(kpId)) {
    let next = keyPoints.length + 1;
    while (existing.has(`k${next}`)) next += 1;
    kpId = `k${next}`;
  }
  const keyPoint: KeyPoint = {
    kp_id: kpId,
    text: String(patch.text ?? ""),
    ...(patch.cite === undefined ? {} : { cite: patch.cite as Cite }),
  };
  return keyPoint;
}


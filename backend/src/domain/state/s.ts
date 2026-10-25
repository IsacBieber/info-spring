
/** 会改动记录派生值（P/S）的事件；笔记、文件夹、复核/评审事件不碰 S1–S6。 */
const RECORD_STATE_EVENTS: ReadonlySet<EventType> = new Set<EventType>([
  "source_captured",
  "record_created",
  "content_revised",
  "record_moved",
  "record_superseded",
  "relation_added",
  "relation_withdrawn",
  "decision_marked",
  "decision_unmarked",
  "root_state_updated",
  "judgment_recorded",
]);

/**
 * 状态类 S1–S6（事件与派生值 3.3），按变化矩阵增量更新（4.1）。
 *
 * 实现说明（与设计文档的差异，已记录在 M3 提交说明里）：
 * - S1、S2、S4、S5、S6 严格按增量维护；
 * - S3（依据树）在每次写入后按定义做一次全图广度优先搜索，生成“依据父节点”树。
 *   这仍是 4.2 定义的依据树（父节点、无环、可走到起点），只是不做局部重算；
 *   4.2 的增删边局部算法留到性能里程碑（T-90 之前）再换，接口不变。
 */
import type { EventType, StoredEvent } from "../../../../shared/schema/events";
import { effectsForCell, matrixRowForEvent, type Direction } from "../matrix";
import type { TableMeta, TableRow } from "../../store/hash";
import {
  P1,
  P2,
  P4,
  P5,
  P6,
  P7,
  getRowByPk,
  deleteRows,
  putRow,
  type ProjectionContext,
} from "../projections/p";

export const S1: TableMeta = {
  name: "d_s1_contradictions",
  columns: ["record_id", "unresolved_count"],
  pkColumns: ["record_id"],
};

export const S2: TableMeta = {
  name: "d_s2_startpoints",
  columns: [
    "record_id",
    "is_start",
    "content_version",
    "content_author",
    "judged_version",
    "judged_verdict",
    "judged_by",
  ],
  pkColumns: ["record_id"],
};

export const S3: TableMeta = {
  name: "d_s3_evidence",
  columns: ["record_id", "has_evidence", "evidence_parent"],
  pkColumns: ["record_id"],
  hashColumns: ["record_id", "has_evidence"],
};

export const S4: TableMeta = {
  name: "d_s4_review_todo",
  columns: ["record_id", "last_checked_seq", "last_judged_seq"],
  pkColumns: ["record_id"],
};

export const S5: TableMeta = {
  name: "d_s5_checked",
  columns: ["record_id", "checked"],
  pkColumns: ["record_id"],
};

export const S6: TableMeta = {
  name: "d_s6_activity",
  columns: ["record_id", "last_seq"],
  pkColumns: ["record_id"],
};

export const S6_TREE: TableMeta = {
  name: "d_s6_tree_activity",
  columns: ["root_id", "last_seq"],
  pkColumns: ["root_id"],
};

export const S_TABLES: readonly TableMeta[] = [S1, S2, S3, S4, S5, S6, S6_TREE];

// ---------------------------------------------------------------------------
// 读小工具
// ---------------------------------------------------------------------------

function numberValue(row: TableRow | null, column: string, fallback = 0): number {
  const value = row?.[column];
  return typeof value === "number" ? value : fallback;
}

function stringValue(row: TableRow | null, column: string): string | null {
  const value = row?.[column];
  return typeof value === "string" ? value : null;
}

export function getContradictionCount(ctx: ProjectionContext, recordId: string): number {
  return numberValue(getRowByPk(ctx, S1, { record_id: recordId }), "unresolved_count");
}

function isRecordValid(ctx: ProjectionContext, recordId: string): boolean {
  return numberValue(getRowByPk(ctx, P6, { record_id: recordId }), "valid") === 1;
}

/** 未解决矛盾数：矛盾关系存在、且两端都有效时算一条（事件与派生值 3.3 S1）。 */
export function countUnresolvedContradictions(ctx: ProjectionContext, recordId: string): number {
  const rows = ctx.db
    .query(
      "SELECT r.from_id, r.to_id FROM d_p7_relations r " +
        "WHERE r.type = '矛盾' AND (r.from_id = ? OR r.to_id = ?)",
    )
    .all(recordId, recordId) as Array<{ from_id: string; to_id: string }>;
  let count = 0;
  for (const row of rows) {
    const other = row.from_id === recordId ? row.to_id : row.from_id;
    if (isRecordValid(ctx, recordId) && isRecordValid(ctx, other)) count += 1;
  }
  return count;
}

/** 记录当前内容版本与作者（S2 用）。 */
function contentVersionOf(ctx: ProjectionContext, recordId: string): number {
  return numberValue(getRowByPk(ctx, P2, { record_id: recordId }), "content_version", 1);
}

// ---------------------------------------------------------------------------
// 方向解析（矩阵 3.2/3.3：以发生变化的记录 X 为中心）
// ---------------------------------------------------------------------------

/** 事件里“自身”的记录。 */
export function selfRecordsOf(event: StoredEvent): string[] {
  const payload = event.payload;
  switch (event.type) {
    case "record_created":
    case "content_revised":
    case "record_moved":
    case "decision_marked":
    case "decision_unmarked":
    case "root_state_updated":
    case "judgment_recorded": {
      const recordId = payload["record_id"];
      return typeof recordId === "string" ? [recordId] : [];
    }
    case "record_superseded": {
      const oldId = payload["old_id"];
      const newId = payload["new_id"];
      return [typeof oldId === "string" ? oldId : "", typeof newId === "string" ? newId : ""].filter(
        (id) => id.length > 0,
      );
    }
    case "relation_added":
    case "relation_withdrawn": {
      const from = payload["from"];
      const to = payload["to"];
      return [typeof from === "string" ? from : "", typeof to === "string" ? to : ""].filter(
        (id) => id.length > 0,
      );
    }
    default:
      return [];
  }
}

function parentOf(ctx: ProjectionContext, recordId: string): string | null {
  return stringValue(getRowByPk(ctx, P1, { record_id: recordId }), "parent_id");
}

function childrenOf(ctx: ProjectionContext, recordId: string): string[] {
  const rows = ctx.db
    .query("SELECT child_id FROM d_p4_children WHERE parent_id = ?")
    .all(recordId) as Array<{ child_id: string }>;
  return rows.map((row) => row.child_id);
}

function supportTargetsOf(ctx: ProjectionContext, recordId: string): string[] {
  const rows = ctx.db
    .query("SELECT to_id FROM d_p7_relations WHERE type = '支持' AND from_id = ?")
    .all(recordId) as Array<{ to_id: string }>;
  return rows.map((row) => row.to_id);
}

function contradictionPartnersOf(ctx: ProjectionContext, recordId: string): string[] {
  const rows = ctx.db
    .query(
      "SELECT from_id, to_id FROM d_p7_relations WHERE type = '矛盾' AND (from_id = ? OR to_id = ?)",
    )
    .all(recordId, recordId) as Array<{ from_id: string; to_id: string }>;
  return rows.map((row) => (row.from_id === recordId ? row.to_id : row.from_id));
}

function citingRecordsOfSource(ctx: ProjectionContext, sourceId: string): string[] {
  const rows = ctx.db
    .query("SELECT DISTINCT record_id FROM d_p9_quote_ranges WHERE source_id = ?")
    .all(sourceId) as Array<{ record_id: string }>;
  return rows.map((row) => row.record_id);
}

/** 以这条记录为现状依据的根（引用者方向：X 是记录时）。 */
function rootsUsingAsBasis(ctx: ProjectionContext, recordId: string): string[] {
  const rows = ctx.db
    .query("SELECT record_id, basis FROM d_p1_records WHERE basis IS NOT NULL")
    .all() as Array<{ record_id: string; basis: string }>;
  const found: string[] = [];
  for (const row of rows) {
    const parsed: unknown = JSON.parse(row.basis);
    if (!Array.isArray(parsed)) continue;
    for (const basis of parsed) {
      if (typeof basis === "object" && basis !== null && (basis as { record_id?: unknown }).record_id === recordId) {
        found.push(row.record_id);
        break;
      }
    }
  }
  return found;
}

/**
 * 某个方向上的记录。
 * 移动的“父”方向是新旧两个父节点（矩阵 3.3：新旧父都算）。
 */
export function resolveDirectionRecords(
  ctx: ProjectionContext,
  event: StoredEvent,
  direction: Direction,
): string[] {
  const payload = event.payload;
  const selfRecords = eventRecords(ctx, event);
  const unique = (ids: readonly string[]): string[] => [...new Set(ids.filter((id) => id.length > 0))];

  switch (direction) {
    case "自身":
      return unique(selfRecords);
    case "父": {
      const ids: string[] = [];
      for (const recordId of selfRecords) {
        const parent = parentOf(ctx, recordId);
        if (parent !== null) ids.push(parent);
      }
      const oldParent = ctx.notes["oldParentId"];
      if (typeof oldParent === "string" && oldParent.length > 0) ids.push(oldParent);
      return unique(ids);
    }
    case "子": {
      const ids: string[] = [];
      for (const recordId of selfRecords) ids.push(...childrenOf(ctx, recordId));
      return unique(ids);
    }
    case "被支持者": {
      const type = relationTypeOf(ctx, event);
      if (type === "支持" && event.type === "relation_added") {
        const to = payload["to"];
        return unique([typeof to === "string" ? to : ""]);
      }
      if (event.type === "relation_withdrawn") {
        // 撤回支持：被撤回的那条关系的对端要标待复核（矩阵 3.3“撤回关系·被支持者：查”）
        const removed = ctx.notes["removedRelation"] as { type?: string; to_id?: string } | undefined;
        if (removed?.type === "支持" && typeof removed.to_id === "string") {
          return unique([removed.to_id]);
        }
      }
      return unique(selfRecords.flatMap((recordId) => supportTargetsOf(ctx, recordId)));
    }
    case "矛盾方": {
      const type = relationTypeOf(ctx, event);
      if (type === "矛盾" && (event.type === "relation_added" || event.type === "relation_withdrawn")) {
        const from = payload["from"];
        const to = payload["to"];
        void from;
        void to;
        return unique(selfRecords.filter((id) => id !== ""));
      }
      return unique(selfRecords.flatMap((recordId) => contradictionPartnersOf(ctx, recordId)));
    }
    case "引用者": {
      if (event.type === "source_captured") {
        // 收录新版原文：引用旧版的记录要标待复核（旧原文仍在，保留的引用指向旧版）。
        const previous = payload["previous_source_id"];
        const sourceId = typeof previous === "string" && previous.length > 0 ? previous : payload["source_id"];
        return typeof sourceId === "string" ? unique(citingRecordsOfSource(ctx, sourceId)) : [];
      }
      return unique(selfRecords.flatMap((recordId) => rootsUsingAsBasis(ctx, recordId)));
    }
    default: {
      const exhaustive: never = direction;
      throw new Error(`没有这个方向：${String(exhaustive)}`);
    }
  }
}

// ---------------------------------------------------------------------------
// S2/S4/S5 的行维护
// ---------------------------------------------------------------------------

function ensureStateRows(ctx: ProjectionContext, recordId: string, event: StoredEvent): void {
  putRow(ctx, S1, { record_id: recordId, unresolved_count: 0 });
  putRow(ctx, S2, {
    record_id: recordId,
    is_start: 0,
    content_version: 1,
    content_author: event.actor,
    judged_version: null,
    judged_verdict: null,
    judged_by: null,
  });
  putRow(ctx, S3, { record_id: recordId, has_evidence: 0, evidence_parent: null });
  putRow(ctx, S4, { record_id: recordId, last_checked_seq: 0, last_judged_seq: 0 });
  putRow(ctx, S5, { record_id: recordId, checked: 0 });
  putRow(ctx, S6, { record_id: recordId, last_seq: event.seq });
}

/** 当前内容变了：S2 的“起点”失效；S5 归零（评审接受的写入例外，G14 记已查）。 */
function onContentChanged(ctx: ProjectionContext, recordId: string, event: StoredEvent): void {
  const row = getRowByPk(ctx, S2, { record_id: recordId });
  if (row === null) return;
  const version = contentVersionOf(ctx, recordId);
  putRow(ctx, S2, {
    record_id: recordId,
    is_start: 0,
    content_version: version,
    content_author: event.actor,
    judged_version: row["judged_version"] ?? null,
    judged_verdict: stringValue(row, "judged_verdict"),
    judged_by: stringValue(row, "judged_by"),
  });
  putRow(ctx, S5, { record_id: recordId, checked: event.via === null ? 0 : 1 });
}

/** 复核判断：只看针对当前内容版本的判断（F12）。 */
function onJudgmentRecorded(ctx: ProjectionContext, event: StoredEvent): void {
  const payload = event.payload;
  const recordId = typeof payload["record_id"] === "string" ? payload["record_id"] : "";
  if (recordId.length === 0) return;
  const row = getRowByPk(ctx, S2, { record_id: recordId });
  if (row === null) return;
  const version = contentVersionOf(ctx, recordId);
  const judgedVersion = typeof payload["content_version"] === "number" ? payload["content_version"] : -1;
  const verdict = typeof payload["verdict"] === "string" ? payload["verdict"] : "不确定";
  const contentAuthor = stringValue(row, "content_author") ?? "";

  if (judgedVersion === version) {
    putRow(ctx, S2, {
      record_id: recordId,
      is_start: verdict === "一致" && event.actor !== contentAuthor ? 1 : 0,
      content_version: version,
      content_author: contentAuthor,
      judged_version: judgedVersion,
      judged_verdict: verdict,
      judged_by: event.actor,
    });
    putRow(ctx, S5, { record_id: recordId, checked: 1 });
    const todo = getRowByPk(ctx, S4, { record_id: recordId });
    putRow(ctx, S4, {
      record_id: recordId,
      last_checked_seq: numberValue(todo, "last_checked_seq"),
      last_judged_seq: event.seq,
    });
  }
}

// ---------------------------------------------------------------------------
// S3：依据树（全图 BFS 生成父子指针）
// ---------------------------------------------------------------------------

interface EvidenceEdgeMap {
  readonly targets: Map<string, string[]>;
  readonly valid: Map<string, boolean>;
  readonly contradiction: Map<string, number>;
  readonly starts: Set<string>;
}

function loadEvidenceGraph(ctx: ProjectionContext): EvidenceEdgeMap {
  const records = ctx.db.query("SELECT record_id FROM d_p1_records").all() as Array<{
    record_id: string;
  }>;
  const valid = new Map<string, boolean>();
  const contradiction = new Map<string, number>();
  const starts = new Set<string>();
  const rows = ctx.db
    .query("SELECT record_id, valid FROM d_p6_valid")
    .all() as Array<{ record_id: string; valid: number }>;
  for (const row of rows) valid.set(row.record_id, row.valid === 1);
  const counts = ctx.db
    .query("SELECT record_id, unresolved_count FROM d_s1_contradictions")
    .all() as Array<{ record_id: string; unresolved_count: number }>;
  for (const row of counts) contradiction.set(row.record_id, row.unresolved_count);
  const startRows = ctx.db
    .query("SELECT record_id FROM d_s2_startpoints WHERE is_start = 1")
    .all() as Array<{ record_id: string }>;
  for (const row of startRows) starts.add(row.record_id);
  const edges = ctx.db
    .query("SELECT from_id, to_id FROM d_p7_relations WHERE type = '支持'")
    .all() as Array<{ from_id: string; to_id: string }>;
  const targets = new Map<string, string[]>();
  for (const edge of edges) {
    const list = targets.get(edge.from_id) ?? [];
    list.push(edge.to_id);
    targets.set(edge.from_id, list);
  }
  for (const record of records) {
    if (!valid.has(record.record_id)) valid.set(record.record_id, true);
    if (!contradiction.has(record.record_id)) contradiction.set(record.record_id, 0);
  }
  return { targets, valid, contradiction, starts };
}

function edgeUsable(graph: EvidenceEdgeMap, source: string): boolean {
  return (graph.valid.get(source) ?? false) && (graph.contradiction.get(source) ?? 0) === 0;
}

/** 全图 BFS：从起点出发，沿“来源有效且无争议”的支持边，生成依据父节点。 */
export function recomputeEvidence(ctx: ProjectionContext): void {
  const graph = loadEvidenceGraph(ctx);
  const evidenceParent = new Map<string, string | null>();
  const hasEvidence = new Map<string, boolean>();

  const queue: string[] = [];
  for (const start of graph.starts) {
    hasEvidence.set(start, true);
    evidenceParent.set(start, null);
    queue.push(start);
  }
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const source = queue[cursor];
    if (source === undefined) continue;
    if (!edgeUsable(graph, source)) continue;
    for (const target of graph.targets.get(source) ?? []) {
      if (hasEvidence.has(target)) continue;
      hasEvidence.set(target, true);
      evidenceParent.set(target, source);
      queue.push(target);
    }
  }

  const records = ctx.db.query("SELECT record_id FROM d_p1_records").all() as Array<{
    record_id: string;
  }>;
  for (const record of records) {
    const existing = getRowByPk(ctx, S3, { record_id: record.record_id });
    const nextHas = hasEvidence.get(record.record_id) === true ? 1 : 0;
    const nextParent = evidenceParent.get(record.record_id) ?? null;
    if (
      existing !== null &&
      numberValue(existing, "has_evidence") === nextHas &&
      stringValue(existing, "evidence_parent") === nextParent
    ) {
      continue;
    }
    putRow(ctx, S3, {
      record_id: record.record_id,
      has_evidence: nextHas,
      evidence_parent: nextParent,
    });
  }
}

/**
 * S3 的局部更新（事件与派生值 4.2）：只动“可能受影响”的部分。
 *
 * 1. 受影响区 R = 本次状态变了的记录（自身、矛盾计数变了的、起点变了的、有效性变了的），
 *    加上它们在依据树里的全部后代（这些记录的依据都经过它们）。R 以外的记录，依据路径不经过任何变化，原样保留。
 * 2. 先把 R 当作“未知”，再从入口重建：R 里的起点；R 里有一条来自 R 外、有依据且来源可用的支持边的记录。
 * 3. 从这些记录沿“来源可用”的支持边往外搜：搜到 R 里的未知记录，或 R 外原本没有依据的记录（新加的边、
 *    刚变成可用的来源会让它们第一次有依据），就给依据并继续搜。R 里没被搜到的，没有依据。
 * 结果与“从全部起点做一次全局搜索”的“有没有依据”完全一致（T-20 逐条对参考实现）；依据父节点可能不同，
 * 它只是维护用的指针，不进摘要。
 */
export function updateEvidence(ctx: ProjectionContext, changed: ReadonlySet<string>): void {
  const db = ctx.db;
  const childQuery = db.query("SELECT record_id FROM d_s3_evidence WHERE evidence_parent = ? AND has_evidence = 1");
  const affected = new Set<string>();
  const stack = [...changed].filter((id) => id.length > 0);
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined || affected.has(id)) continue;
    affected.add(id);
    for (const row of childQuery.all(id) as Array<{ record_id: string }>) stack.push(row.record_id);
  }
  if (affected.size === 0) return;
  const startQuery = db.query("SELECT is_start FROM d_s2_startpoints WHERE record_id = ?");
  const evidenceQuery = db.query("SELECT has_evidence FROM d_s3_evidence WHERE record_id = ?");
  const incomingQuery = db.query("SELECT from_id FROM d_p7_relations WHERE type = '支持' AND to_id = ? ORDER BY from_id");
  const outgoingQuery = db.query("SELECT to_id FROM d_p7_relations WHERE type = '支持' AND from_id = ? ORDER BY to_id");
  const usable = (id: string): boolean => isRecordValid(ctx, id) && getContradictionCount(ctx, id) === 0;
  const hadEvidence = (id: string): boolean => Number((evidenceQuery.get(id) as { has_evidence: number } | null)?.has_evidence ?? 0) === 1;
  const evidence = new Map<string, string | null>();
  const queue: string[] = [];
  for (const id of [...affected].sort()) {
    if (Number((startQuery.get(id) as { is_start: number } | null)?.is_start ?? 0) === 1) {
      evidence.set(id, null);
      queue.push(id);
      continue;
    }
    for (const row of incomingQuery.all(id) as Array<{ from_id: string }>) {
      if (!affected.has(row.from_id) && hadEvidence(row.from_id) && usable(row.from_id)) {
        evidence.set(id, row.from_id);
        queue.push(id);
        break;
      }
    }
  }
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const source = queue[cursor];
    if (source === undefined || !usable(source)) continue;
    for (const row of outgoingQuery.all(source) as Array<{ to_id: string }>) {
      const target = row.to_id;
      if (evidence.has(target)) continue;
      if (!affected.has(target) && hadEvidence(target)) continue;
      evidence.set(target, source);
      queue.push(target);
    }
  }
  for (const id of new Set([...affected, ...evidence.keys()])) {
    if (getRowByPk(ctx, P1, { record_id: id }) === null) continue;
    const existing = getRowByPk(ctx, S3, { record_id: id });
    const nextHas = evidence.has(id) ? 1 : 0;
    const nextParent = evidence.get(id) ?? null;
    if (existing !== null && numberValue(existing, "has_evidence") === nextHas && stringValue(existing, "evidence_parent") === nextParent) continue;
    putRow(ctx, S3, { record_id: id, has_evidence: nextHas, evidence_parent: nextParent });
  }
}

// ---------------------------------------------------------------------------
// S6：最近活动时间
// ---------------------------------------------------------------------------

function touchActivity(ctx: ProjectionContext, recordId: string, seq: number): void {
  if (recordId.length === 0) return;
  const existing = getRowByPk(ctx, S6, { record_id: recordId });
  const last = numberValue(existing, "last_seq");
  if (last < seq) putRow(ctx, S6, { record_id: recordId, last_seq: seq });
  const rootRow = getRowByPk(ctx, P5, { record_id: recordId });
  const rootId = stringValue(rootRow, "root_id");
  if (rootId !== null) {
    const treeRow = getRowByPk(ctx, S6_TREE, { root_id: rootId });
    const treeLast = numberValue(treeRow, "last_seq");
    if (treeLast < seq) putRow(ctx, S6_TREE, { root_id: rootId, last_seq: seq });
  }
}

/** 按当前 P5 重算每棵树的最近活动（树合并、根被取代时旧行要消失）。 */
function recomputeTreeActivity(ctx: ProjectionContext): void {
  const rows = ctx.db
    .query(
      "SELECT p.root_id AS root_id, MAX(a.last_seq) AS last_seq FROM d_p5_roots p " +
        "JOIN d_s6_activity a ON a.record_id = p.record_id " +
        "WHERE p.root_id IS NOT NULL GROUP BY p.root_id",
    )
    .all() as Array<{ root_id: string; last_seq: number }>;
  const wanted = new Set(rows.map((row) => row.root_id));
  const existing = ctx.db.query("SELECT root_id FROM d_s6_tree_activity").all() as Array<{
    root_id: string;
  }>;
  for (const row of existing) {
    if (!wanted.has(row.root_id)) {
      deleteRows(ctx, S6_TREE, "root_id = ?", [row.root_id]);
    }
  }
  for (const row of rows) {
    putRow(ctx, S6_TREE, { root_id: row.root_id, last_seq: row.last_seq });
  }
}

// ---------------------------------------------------------------------------
// 一条事件的状态更新
// ---------------------------------------------------------------------------

/** 按变化矩阵与状态类定义，更新 S1–S6。在基础投影（P1–P9）之后调用。 */
function eventRecords(ctx: ProjectionContext, event: StoredEvent): string[] {
  const base = selfRecordsOf(event);
  if (base.length > 0) return base;
  if (event.type === "relation_withdrawn") {
    const removed = ctx.notes["removedRelation"] as { from_id?: string; to_id?: string } | undefined;
    if (removed !== undefined) {
      return [removed.from_id ?? "", removed.to_id ?? ""].filter((id) => id.length > 0);
    }
  }
  return base;
}

function relationTypeOf(ctx: ProjectionContext, event: StoredEvent): string | null {
  const type = event.payload["type"];
  if (typeof type === "string") return type;
  const removed = ctx.notes["removedRelation"] as { type?: string } | undefined;
  return typeof removed?.type === "string" ? removed.type : null;
}

/** 事件触及的记录：自身、父、两端、子节点去向（S6 用；增量与批量重放同一口径）。 */
export function eventTouchedRecords(ctx: ProjectionContext, event: StoredEvent): string[] {
  const touched = new Set<string>(eventRecords(ctx, event));
  const payload = event.payload;
  const add = (value: unknown): void => {
    if (typeof value === "string" && value.length > 0) touched.add(value);
  };
  add(payload["record_id"]);
  add(payload["parent_id"]);
  add(payload["new_parent_id"]);
  add(payload["old_id"]);
  add(payload["new_id"]);
  add(payload["from"]);
  add(payload["to"]);
  const children = payload["children"];
  if (Array.isArray(children)) {
    for (const child of children) {
      if (typeof child === "object" && child !== null) add((child as { child_id?: unknown }).child_id);
    }
  }
  const removed = ctx.notes["removedRelation"] as { from_id?: string; to_id?: string } | undefined;
  if (removed !== undefined) {
    add(removed.from_id);
    add(removed.to_id);
  }
  add(ctx.notes["oldParentId"]);
  return [...touched];
}

/** S4：矩阵里标“查”的格（增量与重放共用）。 */
export function markReviewTodo(ctx: ProjectionContext, event: StoredEvent): void {
  const row = matrixRowForEvent(event);
  if (row === null) return;
  for (const direction of ["自身", "父", "子", "被支持者", "矛盾方", "引用者"] as const) {
    const effects = effectsForCell(row, direction, event, relationTypeOf(ctx, event));
    if (!effects.includes("查")) continue;
    for (const recordId of resolveDirectionRecords(ctx, event, direction)) {
      // 待复核只标有效记录：被取代的记录只读、不再复核（F1）
      if (!isRecordValid(ctx, recordId)) continue;
      const existing = getRowByPk(ctx, S4, { record_id: recordId });
      putRow(ctx, S4, {
        record_id: recordId,
        last_checked_seq: event.seq,
        last_judged_seq: numberValue(existing, "last_judged_seq"),
      });
    }
  }
}

/** 按变化矩阵与状态类定义，增量更新 S1–S6。在基础投影（P1–P9）之后调用。 */
export function applyState(ctx: ProjectionContext, event: StoredEvent): void {
  const payload = event.payload;

  if (event.type === "record_created") {
    const recordId = payload["record_id"];
    if (typeof recordId === "string" && recordId.length > 0) {
      ensureStateRows(ctx, recordId, event);
      const rootRow = getRowByPk(ctx, P5, { record_id: recordId });
      const rootId = stringValue(rootRow, "root_id");
      if (rootId !== null) putRow(ctx, S6_TREE, { root_id: rootId, last_seq: event.seq });
    }
  }

  // S1：矛盾关系增减、取代使一端失效时，重算涉及的记录
  const s1Affected = new Set<string>();
  if (
    (event.type === "relation_added" || event.type === "relation_withdrawn") &&
    relationTypeOf(ctx, event) === "矛盾"
  ) {
    for (const recordId of eventRecords(ctx, event)) s1Affected.add(recordId);
    const removed = ctx.notes["removedRelation"] as
      | { from_id: string; to_id: string; type: string }
      | undefined;
    if (removed !== undefined && removed.type === "矛盾") {
      s1Affected.add(removed.from_id);
      s1Affected.add(removed.to_id);
    }
  }
  if (event.type === "record_superseded" && typeof payload["old_id"] === "string") {
    const oldId = payload["old_id"];
    s1Affected.add(oldId);
    for (const partner of contradictionPartnersOf(ctx, oldId)) s1Affected.add(partner);
  }
  for (const recordId of s1Affected) {
    putRow(ctx, S1, {
      record_id: recordId,
      unresolved_count: countUnresolvedContradictions(ctx, recordId),
    });
  }

  // S2 / S5
  if (event.type === "content_revised" || event.type === "root_state_updated") {
    const recordId = payload["record_id"];
    if (typeof recordId === "string") onContentChanged(ctx, recordId, event);
  } else if (event.type === "judgment_recorded") {
    onJudgmentRecorded(ctx, event);
  }

  if (RECORD_STATE_EVENTS.has(event.type)) {
    // S4
    markReviewTodo(ctx, event);

    // S3：只重算受影响的部分（4.2）
    updateEvidence(ctx, new Set([...eventRecords(ctx, event), ...s1Affected]));

    // S6
    for (const recordId of eventTouchedRecords(ctx, event)) touchActivity(ctx, recordId, event.seq);
    if (
      event.type === "record_created" ||
      event.type === "record_moved" ||
      event.type === "record_superseded"
    ) {
      recomputeTreeActivityFor(ctx, rootsTouched(ctx, event));
    }
  }
}

/** 这条事件可能改了哪些树的成员：本批 P5 改动里出现过的新旧根，加上事件里记录现在所在的根。 */
function rootsTouched(ctx: ProjectionContext, event: StoredEvent): Set<string> {
  const roots = new Set<string>();
  for (const op of ctx.hashOps) {
    if (op.meta.name !== P5.name) continue;
    for (const row of [op.oldRow, op.newRow]) {
      const root = row?.["root_id"];
      if (typeof root === "string") roots.add(root);
    }
  }
  for (const recordId of eventTouchedRecords(ctx, event)) {
    const root = stringValue(getRowByPk(ctx, P5, { record_id: recordId }), "root_id");
    if (root !== null) roots.add(root);
  }
  return roots;
}

/** 只重算给定几棵树的最近活动；没有成员的树的行删掉。 */
function recomputeTreeActivityFor(ctx: ProjectionContext, roots: ReadonlySet<string>): void {
  const maxQuery = ctx.db.query(
    "SELECT MAX(a.last_seq) AS last_seq FROM d_p5_roots p JOIN d_s6_activity a ON a.record_id = p.record_id WHERE p.root_id = ?",
  );
  for (const root of roots) {
    const row = maxQuery.get(root) as { last_seq: number | null } | null;
    const last = row?.last_seq ?? null;
    if (last === null) deleteRows(ctx, S6_TREE, "root_id = ?", [root]);
    else putRow(ctx, S6_TREE, { root_id: root, last_seq: last });
  }
}

/**
 * 批量重放用：按定义一次算出 S1/S2/S3/S5/S6。
 * S4 由 markReviewTodo 在重放 P 的过程中逐条标（它依赖当时的关系/父子状态）。
 * 重放时的 S6 与增量同一口径（只认事件里写明的记录）。
 */
export function computeStateBatch(
  ctx: ProjectionContext,
  events: readonly StoredEvent[],
  touchedBySeq: ReadonlyMap<number, readonly string[]> = new Map(),
): void {
  const records = ctx.db.query("SELECT record_id FROM d_p1_records").all() as Array<{
    record_id: string;
  }>;
  const recordIds = records.map((row) => row.record_id);

  // S1：按最终关系与有效性直接数
  for (const recordId of recordIds) {
    putRow(ctx, S1, {
      record_id: recordId,
      unresolved_count: countUnresolvedContradictions(ctx, recordId),
    });
  }

  // S2 / S5 / S6：扫一遍事件
  interface Acc {
    version: number;
    author: string;
    judgedVersion: number | null;
    verdict: string | null;
    judge: string | null;
    judgedSeq: number | null;
    checked: number;
    lastSeq: number;
  }
  const acc = new Map<string, Acc>();
  const ensure = (id: string, actor: string, seq: number): Acc => {
    let entry = acc.get(id);
    if (entry === undefined) {
      entry = {
        version: 1,
        author: actor,
        judgedVersion: null,
        verdict: null,
        judge: null,
        judgedSeq: null,
        checked: 0,
        lastSeq: seq,
      };
      acc.set(id, entry);
    }
    return entry;
  };

  for (const event of events) {
    const payload = event.payload;
    const recordId = typeof payload["record_id"] === "string" ? payload["record_id"] : null;
    if (event.type === "record_created" && recordId !== null) {
      ensure(recordId, event.actor, event.seq);
    } else if (
      (event.type === "content_revised" || event.type === "root_state_updated") &&
      recordId !== null
    ) {
      const entry = ensure(recordId, event.actor, event.seq);
      entry.version += 1;
      entry.author = event.actor;
      entry.checked = event.via === null ? 0 : 1;
      entry.lastSeq = event.seq;
    } else if (event.type === "judgment_recorded" && recordId !== null) {
      const entry = ensure(recordId, event.actor, event.seq);
      const judged = typeof payload["content_version"] === "number" ? payload["content_version"] : -1;
      if (judged === entry.version) {
        entry.judgedVersion = judged;
        entry.verdict = typeof payload["verdict"] === "string" ? payload["verdict"] : "不确定";
        entry.judge = event.actor;
        entry.judgedSeq = event.seq;
        entry.checked = 1;
      }
      entry.lastSeq = event.seq;
    }
    const touchedIds = touchedBySeq.get(event.seq) ?? eventTouchedRecords(ctx, event);
    for (const touchedId of touchedIds) {
      const entry = ensure(touchedId, event.actor, event.seq);
      if (entry.lastSeq < event.seq) entry.lastSeq = event.seq;
    }
  }

  for (const recordId of recordIds) {
    const entry = acc.get(recordId);
    const versions = getRowByPk(ctx, P2, { record_id: recordId });
    const version = numberValue(versions, "content_version", 1);
    const judgedVersion = entry?.judgedVersion ?? null;
    const verdict = entry?.verdict ?? null;
    const judge = entry?.judge ?? null;
    const author = entry?.author ?? "";
    const isStart =
      judgedVersion !== null && judgedVersion === version && verdict === "一致" && judge !== author ? 1 : 0;
    putRow(ctx, S2, {
      record_id: recordId,
      is_start: isStart,
      content_version: version,
      content_author: author,
      judged_version: judgedVersion,
      judged_verdict: verdict,
      judged_by: judge,
    });
    putRow(ctx, S5, { record_id: recordId, checked: entry?.checked ?? 0 });
    putRow(ctx, S6, { record_id: recordId, last_seq: entry?.lastSeq ?? 0 });

    const todo = getRowByPk(ctx, S4, { record_id: recordId });
    putRow(ctx, S4, {
      record_id: recordId,
      last_checked_seq: numberValue(todo, "last_checked_seq"),
      last_judged_seq: entry?.judgedSeq ?? numberValue(todo, "last_judged_seq"),
    });

    const rootRow = getRowByPk(ctx, P5, { record_id: recordId });
    const rootId = stringValue(rootRow, "root_id");
    if (rootId !== null) {
      const treeRow = getRowByPk(ctx, S6_TREE, { root_id: rootId });
      const treeLast = numberValue(treeRow, "last_seq");
      const last = entry?.lastSeq ?? 0;
      if (last > treeLast) putRow(ctx, S6_TREE, { root_id: rootId, last_seq: last });
    }
  }

  recomputeEvidence(ctx);
}


/**
 * 派生值的“表格视图”：把内存状态渲染成 P1–P9、S1–S6 的行（列名、取值格式与 test/oracle 完全一致）。
 * 只给两处用：测试拿它和参考实现逐行比较；摘要（digest.ts）按它算。业务代码直接读内存状态，不走这里。
 */
import { allRoots, isRoot, isStart, type LibraryState } from "./state";

export type ViewValue = string | number | null;
export type ViewRow = Readonly<Record<string, ViewValue>>;
export type Views = Record<string, ViewRow[]>;

export interface ViewMeta {
  readonly name: string;
  readonly key: readonly string[];
  /** 参与摘要的列（默认全部）。依据父节点只是维护指针，不进摘要。 */
  readonly hashColumns?: readonly string[];
}

export const VIEW_METAS: readonly ViewMeta[] = [
  { name: "d_p1_records", key: ["record_id"] },
  { name: "d_p2_versions", key: ["record_id"] },
  { name: "d_p3_authors", key: ["record_id", "aspect"] },
  { name: "d_p4_children", key: ["child_id"] },
  { name: "d_p5_roots", key: ["record_id"] },
  { name: "d_p6_valid", key: ["record_id"] },
  { name: "d_p7_relations", key: ["relation_id"] },
  { name: "d_p8_decisions", key: ["record_id"] },
  { name: "d_p9_quote_ranges", key: ["id"] },
  { name: "d_s1_contradictions", key: ["record_id"] },
  { name: "d_s2_startpoints", key: ["record_id"] },
  { name: "d_s3_evidence", key: ["record_id"], hashColumns: ["record_id", "has_evidence"] },
  { name: "d_s4_review_todo", key: ["record_id"] },
  { name: "d_s5_checked", key: ["record_id"] },
  { name: "d_s6_activity", key: ["record_id"] },
  { name: "d_s6_tree_activity", key: ["root_id"] },
  { name: "d_notes", key: ["note_id"] },
  { name: "d_folders", key: ["folder_id"] },
];

export function renderViews(state: LibraryState): Views {
  const views: Views = Object.fromEntries(VIEW_METAS.map((meta) => [meta.name, [] as ViewRow[]]));
  const roots = allRoots(state);
  const push = (table: string, row: ViewRow): void => {
    views[table]?.push(row);
  };
  const treeLast = new Map<string, number>();
  for (const record of state.records.values()) {
    const id = record.id;
    const root = roots.get(id) ?? null;
    push("d_p1_records", {
      record_id: id,
      title: record.title,
      purpose: record.purpose,
      key_points: JSON.stringify(record.keyPoints),
      detail: record.detail,
      goal: record.goal,
      progress: record.progress,
      basis: record.basis === null ? null : JSON.stringify(record.basis),
      parent_id: record.parent,
      is_root: isRoot(record) ? 1 : 0,
    });
    push("d_p2_versions", { record_id: id, semantic_version: record.semantic, position_version: record.position, content_version: record.content });
    for (const [aspect, author] of record.authors) push("d_p3_authors", { record_id: id, aspect, author });
    if (record.parent !== null) push("d_p4_children", { child_id: id, parent_id: record.parent, added_seq: record.positionSeq });
    push("d_p5_roots", { record_id: id, root_id: root });
    push("d_p6_valid", { record_id: id, valid: record.valid ? 1 : 0, superseded_by: record.supersededBy });
    push("d_p8_decisions", { record_id: id, marked: record.marked ? 1 : 0 });
    push("d_s1_contradictions", { record_id: id, unresolved_count: record.contradictions });
    push("d_s2_startpoints", {
      record_id: id,
      is_start: isStart(record) ? 1 : 0,
      content_version: record.content,
      content_author: record.contentAuthor,
      judged_version: record.judgedVersion,
      judged_verdict: record.verdict,
      judged_by: record.judge,
    });
    push("d_s3_evidence", { record_id: id, has_evidence: record.evidence ? 1 : 0, evidence_parent: record.evidenceParent });
    push("d_s4_review_todo", { record_id: id, last_checked_seq: record.lastChecked, last_judged_seq: record.lastJudged });
    push("d_s5_checked", { record_id: id, checked: record.checked ? 1 : 0 });
    push("d_s6_activity", { record_id: id, last_seq: record.lastSeq });
    if (root !== null) treeLast.set(root, Math.max(treeLast.get(root) ?? 0, record.lastSeq));
  }
  for (const [rootId, last] of treeLast) if (last > 0) push("d_s6_tree_activity", { root_id: rootId, last_seq: last });
  for (const relation of state.relations.values()) {
    push("d_p7_relations", {
      relation_id: relation.id,
      type: relation.type,
      from_id: relation.from,
      to_id: relation.to,
      reason: relation.reason,
      cite: relation.cite === undefined ? null : JSON.stringify(relation.cite),
      added_seq: relation.addedSeq,
    });
  }
  for (const [id, range] of state.quoteRanges) push("d_p9_quote_ranges", { id, ...range });
  for (const note of state.notes.values()) {
    push("d_notes", { note_id: note.id, folder_id: note.folder, title: note.title, blocks: JSON.stringify(note.blocks), rev: note.rev, trashed: note.trashed ? 1 : 0 });
  }
  for (const folder of state.folders.values()) push("d_folders", { folder_id: folder.id, name: folder.name, parent_id: folder.parent });
  for (const meta of VIEW_METAS) {
    const rows = views[meta.name] ?? [];
    rows.sort((left, right) => {
      for (const column of meta.key) {
        const a = String(left[column] ?? "");
        const b = String(right[column] ?? "");
        if (a !== b) return a < b ? -1 : 1;
      }
      return 0;
    });
  }
  return views;
}

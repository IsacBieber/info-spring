/** 把检查通过的操作变成要写的事件（取代时，去向为“移到新记录”的子节点各追加一条移动）。 */
import type { NewEvent } from "../../../shared/schema/events";
import type { ResolvedRequest } from "../rules/plan";

export interface EventMeta {
  readonly actor: string;
  readonly at: string;
  readonly callId?: string;
  readonly via?: string;
}

export function eventsFromPlans(
  resolved: ResolvedRequest,
  meta: EventMeta,
  skipped: ReadonlySet<number> = new Set(),
  answersByOp: ReadonlyMap<number, string> = new Map(),
  existingSources: ReadonlySet<string> = new Set(),
): NewEvent[] {
  const base = { actor: meta.actor, at: meta.at, ...(meta.callId === undefined ? {} : { callId: meta.callId }), ...(meta.via === undefined ? {} : { via: meta.via }) };
  const events: NewEvent[] = [];
  for (const source of resolved.sourcePlans) {
    if (existingSources.has(source.id)) continue; // A2：同一段文字只存一份
    events.push({
      type: "source_captured",
      ...base,
      payload: { source_id: source.id, kind: source.kind as "会话" | "文件" | "网址" | "手动", locator: source.locator, text: source.text, previous_source_id: source.previous_source_id },
    });
  }
  resolved.ops.forEach((op, index) => {
    if (skipped.has(index)) return;
    const answer = answersByOp.get(index);
    const withAnswer = answer === undefined ? {} : { answer };
    switch (op.op) {
      case "create":
        events.push({
          type: "record_created",
          ...base,
          payload: {
            record_id: op.recordId,
            title: op.title,
            purpose: op.purpose,
            key_points: op.keyPoints.map((keyPoint) => ({ kp_id: keyPoint.kp_id, text: keyPoint.text, ...(keyPoint.cite === undefined ? {} : { cite: keyPoint.cite }) })),
            detail: op.detail,
            parent_id: op.parentId,
            source_ids: op.sourceIds,
            ...(op.rootState === null ? {} : { root_state: { goal: op.rootState.goal, progress: op.rootState.progress, basis: [...op.rootState.basis] } }),
            ...(op.dupNotes.length === 0 ? {} : { dup_notes: op.dupNotes.map((note) => ({ ...note })) }),
            ...withAnswer,
          },
        });
        break;
      case "revise":
        events.push({ type: "content_revised", ...base, payload: { record_id: op.recordId, aspect: op.aspect, value: op.value as never, ...withAnswer } });
        break;
      case "move":
        events.push({ type: "record_moved", ...base, payload: { record_id: op.recordId, new_parent_id: op.newParentId, ...withAnswer } });
        break;
      case "supersede":
        events.push({ type: "record_superseded", ...base, payload: { old_id: op.oldId, new_id: op.newId, children: op.children.map((child) => ({ ...child })), ...withAnswer } });
        for (const child of op.children) {
          if (child.to === "new") events.push({ type: "record_moved", ...base, payload: { record_id: child.child_id, new_parent_id: op.newId, ...withAnswer } });
        }
        break;
      case "relate":
        events.push({
          type: "relation_added",
          ...base,
          payload: { relation_id: op.relationId, type: op.type, from: op.from, to: op.to, reason: op.reason, ...(op.cite === null ? {} : { cite: op.cite }), ...withAnswer },
        });
        break;
      case "unrelate":
        events.push({ type: "relation_withdrawn", ...base, payload: { relation_id: op.relationId, reason: op.reason } });
        break;
      case "mark_decision":
        events.push(op.marked ? { type: "decision_marked", ...base, payload: { record_id: op.recordId } } : { type: "decision_unmarked", ...base, payload: { record_id: op.recordId, ...withAnswer } });
        break;
      case "update_root_state":
        events.push({ type: "root_state_updated", ...base, payload: { record_id: op.recordId, goal: op.goal, progress: op.progress, basis: [...op.basis] } });
        break;
      default: {
        const exhaustive: never = op;
        throw new Error(`不认识的操作：${JSON.stringify(exhaustive)}`);
      }
    }
  });
  return events;
}

/** 本批改到的记录（回执用）。 */
export function changedRecords(resolved: ResolvedRequest, skipped: ReadonlySet<number>): string[] {
  const changed = new Set<string>();
  resolved.ops.forEach((op, index) => {
    if (skipped.has(index)) return;
    if (op.op === "supersede") {
      changed.add(op.oldId);
      changed.add(op.newId);
    } else if (op.op === "relate") {
      changed.add(op.from);
      changed.add(op.to);
    } else if (op.op !== "unrelate") {
      changed.add(op.recordId);
    }
  });
  return [...changed];
}

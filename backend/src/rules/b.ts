/**
 * B 组：每次写入的通用检查（规则总表 B 组）。按编号依次检查，前一条不过就停。
 * B1 结构（zod）和 B2/B3 幂等在提交入口做；B10（同批新建可互相引用）由 CheckContext.exists 体现。
 */
import { normalizeText } from "../../../shared/text";
import type { CheckContext } from "./context";
import type { PlannedOp } from "./plan";
import type { Finding, Rule } from "./registry";

/** 一个操作要碰到的已有记录（要改的、要挂到其下的、要连关系的、要引用的）。 */
function touchedRecords(ctx: CheckContext, op: PlannedOp): Array<{ id: string; at: string }> {
  switch (op.op) {
    case "create":
      return op.parentId === null ? [] : [{ id: op.parentId, at: "parent" }];
    case "revise":
    case "mark_decision":
      return [{ id: op.recordId, at: "" }];
    case "move":
      return [{ id: op.recordId, at: "" }, ...(op.newParentId === null ? [] : [{ id: op.newParentId, at: "parent" }])];
    case "supersede":
      return [{ id: op.oldId, at: "" }, { id: op.newId, at: "new" }, ...op.children.map((child) => ({ id: child.child_id, at: "children" }))];
    case "relate":
      return [{ id: op.from, at: "" }, { id: op.to, at: "to" }];
    case "unrelate": {
      const relation = ctx.state.relations.get(op.relationId);
      return relation === undefined ? [] : [{ id: relation.from, at: "" }, { id: relation.to, at: "" }];
    }
    case "update_root_state":
      return [{ id: op.recordId, at: "" }, ...op.basis.map((basis) => ({ id: basis.record_id, at: "basis" }))];
  }
}

function existingRefs(ctx: CheckContext): Array<{ id: string; at: string }> {
  return ctx.ops.flatMap((op, index) =>
    touchedRecords(ctx, op)
      .filter((ref) => !ctx.isNew(ref.id) && ctx.state.records.has(ref.id))
      .map((ref) => ({ id: ref.id, at: ref.at === "" ? `ops[${index}]` : `ops[${index}].${ref.at}` })),
  );
}

/** B4：写之前必须读过。 */
const B4: Rule = {
  id: "B4",
  group: "B",
  check(ctx) {
    return existingRefs(ctx).flatMap((ref): Finding[] => {
      ctx.record(ref.id);
      return ctx.options.tokenReads.has(ref.id) ? [] : [{ kind: "error", code: "NOT_READ", at: ref.at, extras: { record: ref.id } }];
    });
  },
};

/** B5：读的不能是旧版（关系变了也算变）。 */
const B5: Rule = {
  id: "B5",
  group: "B",
  check(ctx) {
    return existingRefs(ctx).flatMap((ref): Finding[] =>
      ctx.options.tokenReads.get(ref.id) === ctx.state.records.get(ref.id)?.semantic ? [] : [{ kind: "error", code: "STALE_READ", at: ref.at, extras: { record: ref.id } }],
    );
  },
};

function nextKpId(used: ReadonlySet<string>): string {
  let next = 1;
  while (used.has(`k${next}`)) next += 1;
  return `k${next}`;
}

/** B6：引用的记录、原文、父节点、关系、待修订的关键结论都存在。 */
const B6: Rule = {
  id: "B6",
  group: "B",
  check(ctx) {
    const findings: Finding[] = [];
    const kpSets = new Map<string, Set<string>>();
    const kpIdsOf = (id: string): Set<string> | null => {
      const cached = kpSets.get(id);
      if (cached !== undefined) return cached;
      const created = ctx.created.get(id);
      if (created !== undefined) {
        const set = new Set(created.keyPoints.map((kp) => kp.kp_id));
        kpSets.set(id, set);
        return set;
      }
      const existing = ctx.state.records.get(id);
      if (existing !== undefined) {
        const set = new Set(existing.keyPoints.map((kp) => kp.kp_id));
        kpSets.set(id, set);
        return set;
      }
      return null;
    };
    const missingRecord = (id: string, at: string): void => {
      if (!ctx.exists(id)) findings.push({ kind: "error", code: "NOT_FOUND", at, extras: { record: id } });
    };
    const missingSource = (id: string | undefined, at: string): void => {
      if (id !== undefined && ctx.sourceText(id) === null) findings.push({ kind: "error", code: "NOT_FOUND", at, extras: { source: id } });
    };
    ctx.ops.forEach((op, index) => {
      const at = `ops[${index}]`;
      switch (op.op) {
        case "create":
          if (op.parentId !== null) missingRecord(op.parentId, `${at}.parent`);
          for (const keyPoint of op.keyPoints) missingSource(keyPoint.cite?.source_id, `${at}.key_points`);
          break;
        case "revise": {
          missingRecord(op.recordId, at);
          const cite = (op.value as { cite?: { source_id?: string } } | null)?.cite;
          missingSource(cite?.source_id, `${at}.value.cite`);
          const kpIds = kpIdsOf(op.recordId);
          if (kpIds !== null) {
            if (op.aspect === "key_add") {
              const requested = (op.value as { kp_id?: unknown } | null)?.kp_id;
              const kpId = typeof requested === "string" && requested.length > 0 && !kpIds.has(requested) ? requested : nextKpId(kpIds);
              kpIds.add(kpId);
            } else if (op.aspect.startsWith("key:") || op.aspect.startsWith("key_remove:")) {
              const kpId = op.aspect.slice(op.aspect.indexOf(":") + 1);
              if (!kpIds.has(kpId)) {
                findings.push({
                  kind: "error",
                  code: "NOT_FOUND",
                  at: `${at}.aspect`,
                  extras: { record: op.recordId, key_point: kpId, detail: `记录 ${op.recordId} 里没有关键结论 ${kpId}` },
                });
              } else if (op.aspect.startsWith("key_remove:")) {
                kpIds.delete(kpId);
              }
            }
          }
          break;
        }
        case "move":
          missingRecord(op.recordId, at);
          if (op.newParentId !== null) missingRecord(op.newParentId, `${at}.parent`);
          break;
        case "supersede":
          missingRecord(op.oldId, at);
          missingRecord(op.newId, `${at}.new`);
          break;
        case "relate":
          missingRecord(op.from, at);
          missingRecord(op.to, `${at}.to`);
          missingSource(op.cite?.source_id, `${at}.cite`);
          break;
        case "unrelate":
          if (!ctx.state.relations.has(op.relationId)) findings.push({ kind: "error", code: "NOT_FOUND", at, extras: { relation: op.relationId } });
          break;
        case "mark_decision":
        case "update_root_state":
          missingRecord(op.recordId, at);
          break;
      }
    });
    ctx.request.sourcePlans.forEach((source, index) => {
      if (source.previous_source_id !== null) missingSource(source.previous_source_id, `sources[${index}].previous`);
    });
    return findings;
  },
};

/** B7：移动不成环（按当前父子关系叠上本批的移动）。 */
const B7: Rule = {
  id: "B7",
  group: "B",
  check(ctx) {
    const nextParent = new Map<string, string | null>();
    for (const op of ctx.ops) if (op.op === "move") nextParent.set(op.recordId, op.newParentId);
    return ctx.ops.flatMap((op, index): Finding[] => {
      if (op.op !== "move") return [];
      const seen = new Set<string>([op.recordId]);
      for (let cursor = op.newParentId; cursor !== null; cursor = nextParent.has(cursor) ? (nextParent.get(cursor) ?? null) : ctx.parentOf(cursor)) {
        if (seen.has(cursor)) return [{ kind: "error", code: "CYCLE", at: `ops[${index}]` }];
        seen.add(cursor);
        ctx.record(cursor); // 成环检查走过的父指针也是读集（2.3 ②）
      }
      return [];
    });
  },
};

/** B8：不能修订、移动、连关系到已被取代的记录。 */
const B8: Rule = {
  id: "B8",
  group: "B",
  check(ctx) {
    return ctx.ops.flatMap((op, index): Finding[] => {
      const ids =
        op.op === "revise" || op.op === "move" || op.op === "mark_decision" || op.op === "update_root_state"
          ? [op.recordId]
          : op.op === "supersede"
            ? [op.oldId, op.newId]
            : op.op === "relate"
              ? [op.from, op.to]
              : [];
      return ids
        .filter((id) => !ctx.isNew(id) && ctx.state.records.get(id)?.valid === false)
        .map((id): Finding => ({ kind: "error", code: "TARGET_SUPERSEDED", at: `ops[${index}]`, extras: { record: id, superseded_by: ctx.state.records.get(id)?.supersededBy ?? null } }));
    });
  },
};

/** B9：记录不能和自己连关系。 */
const B9: Rule = {
  id: "B9",
  group: "B",
  check(ctx) {
    return ctx.ops.flatMap((op, index): Finding[] => (op.op === "relate" && op.from === op.to ? [{ kind: "error", code: "SELF_RELATION", at: `ops[${index}]` }] : []));
  },
};

/** 一个操作有没有实际变化（B11）。 */
function noEffect(ctx: CheckContext, op: PlannedOp): boolean {
  switch (op.op) {
    case "revise": {
      const record = ctx.state.records.get(op.recordId);
      if (record === undefined || typeof op.value !== "string") return false;
      if (op.aspect === "title" || op.aspect === "purpose" || op.aspect === "detail") return normalizeText(record[op.aspect]) === normalizeText(op.value);
      return false;
    }
    case "move":
      return ctx.state.records.has(op.recordId) && ctx.parentOf(op.recordId) === op.newParentId;
    case "mark_decision":
      return ctx.state.records.get(op.recordId)?.marked === op.marked;
    case "relate": {
      // 矛盾、相关没有方向，存的时候两端按编号排过序
      const undirected = op.type === "矛盾" || op.type === "相关";
      const [from, to] = undirected && op.from > op.to ? [op.to, op.from] : [op.from, op.to];
      return [...ctx.state.relationsOf.get(op.from)].some((id) => {
        const relation = ctx.state.relations.get(id);
        return relation?.type === op.type && relation.from === from && relation.to === to;
      });
    }
    default:
      return false;
  }
}

/** B11：不产生实际变化的操作直接丢弃（不进历史也不进队列）。 */
const B11: Rule = {
  id: "B11",
  group: "B",
  check(ctx) {
    return ctx.ops.flatMap((op, index): Finding[] => (noEffect(ctx, op) ? [{ kind: "skip", opIndex: index }] : []));
  },
};

/** B12：复核会话不能直接提交内容改动，只能提出改动。 */
const B12: Rule = {
  id: "B12",
  group: "B",
  check(ctx) {
    const run = ctx.options.reviewSession ?? null;
    return run === null ? [] : [{ kind: "error", code: "REVIEW_SESSION_CANNOT_COMMIT", at: "ops", extras: { run_id: run } }];
  },
};

// B12 排最前：复核会话里提交，先告诉它“这里不能直接写”，比报一串别的错有用
export const B_RULES: readonly Rule[] = [B12, B4, B5, B6, B7, B8, B9, B11];

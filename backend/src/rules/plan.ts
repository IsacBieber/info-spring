/**
 * 请求展开：临时名 → 正式编号，source 文本 → 内容哈希编号（实现方案 4.4），
 * 并按提交顺序把 op 变成“待检查、待写事件”的结构。
 *
 * 这一步只做结构展开，不做规则检查（规则在 rules/）。
 */
import { createHash } from "node:crypto";
import type {
  Cite,
  KeyPoint,
  RootState,
} from "../../../shared/schema/events";
import type { CommitRequest, Op, SourceInput } from "../../../shared/schema/requests";

export interface SourcePlan {
  readonly id: string;
  readonly kind: string;
  readonly locator: string;
  readonly text: string;
  readonly previous_source_id: string | null;
  readonly tempName: string;
}

/** 展开后的引用：source_id 已换成正式编号。 */
export interface PlannedCite {
  readonly source_id: string;
  readonly quote: string;
}

export interface PlannedKeyPoint {
  readonly kp_id: string;
  readonly text: string;
  readonly cite?: PlannedCite;
}

export interface PlannedRootState {
  readonly goal: string;
  readonly progress: string;
  readonly basis: ReadonlyArray<{ record_id: string; semantic_version: number }>;
}

interface PlanBase {
  readonly at: string;
  readonly actor: string;
  readonly answer?: string;
}

export interface CreatePlan extends PlanBase {
  readonly op: "create";
  readonly recordId: string;
  readonly tempName: string | null;
  readonly parentId: string | null;
  readonly title: string;
  readonly purpose: string;
  readonly keyPoints: PlannedKeyPoint[];
  readonly detail: string;
  readonly rootState: PlannedRootState | null;
  readonly sourceIds: string[];
  readonly dupNotes: ReadonlyArray<{ record_id: string; note: string }>;
}

export interface RevisePlan extends PlanBase {
  readonly op: "revise";
  readonly recordId: string;
  readonly aspect: string;
  readonly value: unknown;
}

export interface MovePlan extends PlanBase {
  readonly op: "move";
  readonly recordId: string;
  readonly newParentId: string | null;
}

export interface SupersedePlan extends PlanBase {
  readonly op: "supersede";
  readonly oldId: string;
  readonly newId: string;
  readonly children: ReadonlyArray<{ child_id: string; to: "new" | "stay" }>;
}

export interface RelatePlan extends PlanBase {
  readonly op: "relate";
  readonly relationId: string;
  readonly type: "支持" | "矛盾" | "引用" | "相关";
  readonly from: string;
  readonly to: string;
  readonly reason: string;
  readonly cite: PlannedCite | null;
}

export interface UnrelatePlan extends PlanBase {
  readonly op: "unrelate";
  readonly relationId: string;
  readonly reason: string;
}

export interface MarkDecisionPlan extends PlanBase {
  readonly op: "mark_decision";
  readonly recordId: string;
  readonly marked: boolean;
}

export interface UpdateRootStatePlan extends PlanBase {
  readonly op: "update_root_state";
  readonly recordId: string;
  readonly goal: string;
  readonly progress: string;
  readonly basis: ReadonlyArray<{ record_id: string; semantic_version: number }>;
}

export type PlannedOp =
  | CreatePlan
  | RevisePlan
  | MovePlan
  | SupersedePlan
  | RelatePlan
  | UnrelatePlan
  | MarkDecisionPlan
  | UpdateRootStatePlan;

export interface ResolvedRequest {
  readonly actor: string;
  readonly at: string;
  readonly sourcePlans: readonly SourcePlan[];
  readonly ops: readonly PlannedOp[];
  /** 临时名 → 正式记录编号（回执用）。 */
  readonly createdByTemp: ReadonlyMap<string, string>;
}

/** 内容哈希前 16 位十六进制（实现方案 4.4：原文编号）。 */
export function contentHashId(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);
}

function resolveCite(cite: unknown, sourceByTemp: ReadonlyMap<string, string>): PlannedCite {
  const input = cite as { source?: unknown; quote?: unknown };
  const sourceRef = typeof input.source === "string" ? input.source : "";
  const quote = typeof input.quote === "string" ? input.quote : "";
  // 临时名换成本批原文的编号；不是临时名的就是已收录原文的编号，存在与否由 B6 查。
  if (sourceRef.startsWith("$")) {
    const sourceId = sourceByTemp.get(sourceRef);
    if (sourceId === undefined) throw new Error(`FORMAT_INVALID：引文引用了不存在的原文 ${sourceRef}`);
    return { source_id: sourceId, quote };
  }
  return { source_id: sourceRef, quote };
}

function resolveKeyPoints(
  keyPoints: ReadonlyArray<{ text: string; cite?: { source: string; quote: string } | undefined }>,
  sourceByTemp: ReadonlyMap<string, string>,
  prefixKpId: boolean,
): PlannedKeyPoint[] {
  return keyPoints.map((keyPoint, index) => ({
    kp_id: prefixKpId ? `k${index + 1}` : `k${index + 1}`,
    text: keyPoint.text,
    ...(keyPoint.cite === undefined ? {} : { cite: resolveCite(keyPoint.cite, sourceByTemp) }),
  }));
}

function resolveBasis(
  basis: ReadonlyArray<{ record: string; semantic_version: number }>,
  recordByTemp: ReadonlyMap<string, string>,
): Array<{ record_id: string; semantic_version: number }> {
  return basis.map((item) => {
    const recordId = recordByTemp.get(item.record) ?? item.record;
    return { record_id: recordId, semantic_version: item.semantic_version };
  });
}

export interface ResolveOptions {
  readonly actor: string;
  readonly at: string;
  readonly allocateRecordId: () => string;
  readonly allocateRelationId: () => string;
  /** 同一批里 create 的临时名（`$r1`）在展开时就分配正式编号。 */
}

/**
 * 展开请求。同一批里：
 * - sources 先分配编号（内容哈希，同一段文字只存一份）；
 * - create 边分配正式记录编号，后面的 op 可以用 `$r1` 引用；
 * - relate/unrelate 的关系编号由程序分配。
 */
export function resolveRequest(request: CommitRequest, options: ResolveOptions): ResolvedRequest {
  const sourcePlans: SourcePlan[] = [];
  const sourceByTemp = new Map<string, string>();
  for (const source of request.sources) {
    const id = contentHashId(source.text);
    sourceByTemp.set(source.as, id);
    sourcePlans.push({
      id,
      kind: source.kind,
      locator: source.locator,
      text: source.text,
      previous_source_id: source.previous ?? null,
      tempName: source.as,
    });
  }

  const recordByTemp = new Map<string, string>();
  const createdByTemp = new Map<string, string>();
  const resolveRecord = (reference: string): string => recordByTemp.get(reference) ?? reference;
  /** 进展里链接同批新建的记录写 [[$r1]]，落库前换成正式编号。 */
  const resolveLinks = (text: string): string => text.replace(/\[\[(\$[^[\]\s]+)\]\]/gu, (whole, temp: string) => (recordByTemp.has(temp) ? `[[${resolveRecord(temp)}]]` : whole));

  const ops: PlannedOp[] = [];
  for (const op of request.ops) {
    const base = { at: options.at, actor: options.actor };
    switch (op.op) {
      case "create": {
        const recordId = options.allocateRecordId();
        if (op.as !== undefined) {
          recordByTemp.set(op.as, recordId);
          createdByTemp.set(op.as, recordId);
        }
        const parentId = op.parent === undefined || op.parent === null ? null : resolveRecord(op.parent);
        const keyPoints = resolveKeyPoints(op.key_points, sourceByTemp, true);
        const sourceIds = [...new Set(keyPoints.flatMap((keyPoint) => (keyPoint.cite === undefined ? [] : [keyPoint.cite.source_id])))];
        const rootState: PlannedRootState | null =
          op.root_state === undefined
            ? null
            : {
                goal: op.root_state.goal,
                progress: resolveLinks(op.root_state.progress),
                basis: resolveBasis(op.root_state.basis, recordByTemp),
              };
        ops.push({
          ...base,
          op: "create",
          recordId,
          tempName: op.as ?? null,
          parentId,
          title: op.title,
          purpose: op.purpose,
          keyPoints,
          detail: op.detail,
          rootState,
          sourceIds,
          dupNotes: (op.dup_notes ?? []).map((note) => ({ record_id: note.record, note: note.note })),
        });
        break;
      }
      case "revise": {
        ops.push({
          ...base,
          op: "revise",
          recordId: resolveRecord(op.target),
          aspect: op.aspect,
          value:
            op.value !== null && typeof op.value === "object" && op.value.cite !== undefined
              ? { ...op.value, cite: resolveCite(op.value.cite, sourceByTemp) }
              : op.value,
        });
        break;
      }
      case "move": {
        ops.push({
          ...base,
          op: "move",
          recordId: resolveRecord(op.target),
          newParentId: op.parent === null ? null : resolveRecord(op.parent),
        });
        break;
      }
      case "supersede": {
        ops.push({
          ...base,
          op: "supersede",
          oldId: resolveRecord(op.old),
          newId: resolveRecord(op.new),
          children: op.children.map((child) => ({ child_id: resolveRecord(child.child), to: child.to })),
        });
        break;
      }
      case "relate": {
        ops.push({
          ...base,
          op: "relate",
          relationId: options.allocateRelationId(),
          type: op.type,
          from: resolveRecord(op.from),
          to: resolveRecord(op.to),
          reason: op.reason,
          cite: op.cite === undefined ? null : resolveCite(op.cite, sourceByTemp),
        });
        break;
      }
      case "unrelate": {
        ops.push({
          ...base,
          op: "unrelate",
          relationId: resolveRecord(op.relation),
          reason: op.reason,
        });
        break;
      }
      case "mark_decision":
      case "unmark_decision": {
        ops.push({
          ...base,
          op: "mark_decision",
          recordId: resolveRecord(op.record),
          marked: op.op === "mark_decision",
        });
        break;
      }
      case "update_root_state": {
        ops.push({
          ...base,
          op: "update_root_state",
          recordId: resolveRecord(op.record),
          goal: op.goal,
          progress: resolveLinks(op.progress),
          basis: resolveBasis(op.basis, recordByTemp),
        });
        break;
      }
      default: {
        const exhaustive: never = op;
        throw new Error(`不认识的 op：${JSON.stringify(exhaustive)}`);
      }
    }
  }

  return { actor: options.actor, at: options.at, sourcePlans, ops, createdByTemp };
}

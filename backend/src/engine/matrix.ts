/**
 * 变化矩阵（信息分类与变化矩阵 3.3；规则总表 J1）。
 *
 * 11 行 × 6 个方向 = 66 格。行 = 10 行记录事件（标记与取消决定合为一行）+ 评审接受改动；
 * 最后一行的 5 个方向格没有单独效果，按改动内的记录事件取（矩阵 3.3 表下注）。
 *
 * 每格给出的效果是“无 / 算 / 查 / 并 / 问”之一；带条件的格（关系类型、是否覆盖人写的
 * 内容等）在 note 里写明条件，判定规则在规则总表 B–D 组（M4 的写入检查用）。
 */
import type { EventType, StoredEvent } from "../../../shared/schema/events";

export type Direction = "自身" | "父" | "子" | "被支持者" | "矛盾方" | "引用者";

export const DIRECTIONS: readonly Direction[] = ["自身", "父", "子", "被支持者", "矛盾方", "引用者"];

/** 矩阵里的效果（规则总表 2.1 的五种处理里，矩阵只用到这五种）。 */
export type MatrixEffect = "无" | "算" | "查" | "并" | "问";

export interface CellSpec {
  readonly effects: readonly MatrixEffect[];
  /** 触发“并/问”的规则编号（如 ①、ⓐ）或备注。 */
  readonly note?: string;
  /** 关系事件：按关系类型给效果（没列出的类型为“无”）。 */
  readonly byRelation?: Partial<Record<"支持" | "矛盾" | "引用" | "相关", readonly MatrixEffect[]>>;
  /** true = 评审接受改动那一行：效果按改动内的记录事件取。 */
  readonly delegated?: true;
}

export type MatrixRowKey =
  | "source_captured"
  | "record_created"
  | "content_revised"
  | "record_moved"
  | "record_superseded"
  | "relation_added"
  | "relation_withdrawn"
  | "decision_marked"
  | "judgment_recorded"
  | "root_state_updated"
  | "review_accept";

const NONE: CellSpec = { effects: ["无"] };
const SELF_COMPUTE: CellSpec = { effects: ["算"] };
const SELF_CHECK: CellSpec = { effects: ["查"] };

/**
 * 66 格。来源：信息分类与变化矩阵 3.3（逐格照抄）。
 * 最后一行的 5 个方向格是“按改动内的记录事件取效果”，所以标 delegated；
 * 自身格的“起始版本后被改过则并 ②”属于写入检查（D2/G11），在 M4 处理。
 */
export const MATRIX: Readonly<Record<MatrixRowKey, Readonly<Record<Direction, CellSpec>>>> = {
  source_captured: {
    自身: SELF_COMPUTE,
    父: NONE,
    子: NONE,
    被支持者: NONE,
    矛盾方: NONE,
    引用者: SELF_CHECK,
  },
  record_created: {
    自身: { effects: ["算", "问"], note: "没有父节点（新开树或游离）则问 ⓓ" },
    父: SELF_COMPUTE,
    子: NONE,
    被支持者: NONE,
    矛盾方: NONE,
    引用者: NONE,
  },
  content_revised: {
    自身: { effects: ["算", "问"], note: "Agent 覆盖你亲手改过的内容则问 ⓐ" },
    父: SELF_COMPUTE,
    子: NONE,
    被支持者: SELF_CHECK,
    矛盾方: SELF_CHECK,
    引用者: SELF_CHECK,
  },
  record_moved: {
    自身: { effects: ["算", "问"], note: "根移到别处下、或移成没有父节点则问 ⓓ" },
    父: { effects: ["算"], note: "新旧父都算" },
    子: { effects: ["算"], note: "移到另一棵树时，整棵子树所在的树跟着变（P5）" },
    被支持者: NONE,
    矛盾方: NONE,
    引用者: NONE,
  },
  record_superseded: {
    自身: { effects: ["算", "问"], note: "被取代的是你的决定则问 ⓑ" },
    父: SELF_COMPUTE,
    子: { effects: ["并"], note: "须说明子节点去向 ①" },
    被支持者: SELF_CHECK,
    矛盾方: SELF_COMPUTE,
    引用者: SELF_CHECK,
  },
  relation_added: {
    自身: SELF_COMPUTE,
    父: NONE,
    子: NONE,
    被支持者: { effects: ["算"], note: "支持：被支持者的依据重算；矛盾：自身变成有争议，它支持的记录依据重算", byRelation: { 支持: ["算"], 矛盾: ["算"] } },
    矛盾方: { effects: ["算", "问"], note: "仅矛盾关系；双方都是你确认过的记录则问 ⓒ", byRelation: { 矛盾: ["算", "问"] } },
    引用者: NONE,
  },
  relation_withdrawn: {
    自身: SELF_COMPUTE,
    父: NONE,
    子: NONE,
    被支持者: { effects: ["查"], note: "撤回支持：查；撤回矛盾：自身不再有争议，它支持的记录依据重算", byRelation: { 支持: ["查"], 矛盾: ["算"] } },
    矛盾方: { effects: ["算"], note: "仅撤回矛盾（矛盾：算）", byRelation: { 矛盾: ["算"] } },
    引用者: NONE,
  },
  decision_marked: {
    自身: { effects: ["算", "问"], note: "取消决定标记时问 ⓑ（与取消决定合为一行）" },
    父: NONE,
    子: NONE,
    被支持者: NONE,
    矛盾方: NONE,
    引用者: NONE,
  },
  judgment_recorded: {
    自身: SELF_COMPUTE,
    父: NONE,
    子: NONE,
    被支持者: { effects: ["查"], note: "判为有误时查；其余判断改变自身是否为起点，它支持的记录依据重算" },
    矛盾方: NONE,
    引用者: NONE,
  },
  root_state_updated: {
    自身: { effects: ["算", "问"], note: "Agent 覆盖你写的目标或进展则问 ⓐ" },
    父: NONE,
    子: NONE,
    被支持者: NONE,
    矛盾方: NONE,
    引用者: NONE,
  },
  review_accept: {
    自身: { effects: [], delegated: true, note: "依改动所含事件逐条套用本表；起始版本后被改过则并 ②" },
    父: { effects: [], delegated: true },
    子: { effects: [], delegated: true },
    被支持者: { effects: [], delegated: true },
    矛盾方: { effects: [], delegated: true },
    引用者: { effects: [], delegated: true },
  },
};

export const MATRIX_ROWS: readonly MatrixRowKey[] = [
  "source_captured",
  "record_created",
  "content_revised",
  "record_moved",
  "record_superseded",
  "relation_added",
  "relation_withdrawn",
  "decision_marked",
  "judgment_recorded",
  "root_state_updated",
  "review_accept",
];

export interface MatrixCell {
  readonly row: MatrixRowKey;
  readonly direction: Direction;
  readonly spec: CellSpec;
}

/** 全部 66 格（J1/T-22 遍历用；最后一行的 delegated 也算一格）。 */
export function matrixCells(): MatrixCell[] {
  const cells: MatrixCell[] = [];
  for (const row of MATRIX_ROWS) {
    for (const direction of DIRECTIONS) {
      cells.push({ row, direction, spec: MATRIX[row][direction] });
    }
  }
  return cells;
}

/** 事件对应的矩阵行；source_captured 只有“收录新版原文”（带 previous_source_id）才走这一行。 */
export function matrixRowForEvent(event: StoredEvent): MatrixRowKey | null {
  switch (event.type) {
    case "source_captured": {
      const previous = event.payload["previous_source_id"];
      return typeof previous === "string" && previous.length > 0 ? "source_captured" : null;
    }
    case "record_created":
    case "content_revised":
    case "record_moved":
    case "record_superseded":
    case "relation_added":
    case "relation_withdrawn":
    case "judgment_recorded":
    case "root_state_updated":
      return event.type;
    case "decision_marked":
    case "decision_unmarked":
      return "decision_marked";
    default:
      return null;
  }
}

/** 这一格对这条事件生效的效果（关系类型、判为有误等条件在这里过滤）。 */
export function effectsForCell(
  row: MatrixRowKey,
  direction: Direction,
  event: StoredEvent,
  relationTypeOverride?: string | null,
): readonly MatrixEffect[] {
  const spec = MATRIX[row][direction];
  if (spec.delegated === true) return []; // 由 acceptedEvent 逐条套用
  if (spec.byRelation !== undefined) {
    const type = (relationTypeOverride ?? String(event.payload["type"] ?? "")) as keyof NonNullable<CellSpec["byRelation"]>;
    return spec.byRelation[type] ?? ["无"];
  }
  if (row === "judgment_recorded" && direction === "被支持者") {
    return event.payload["verdict"] === "有误" ? ["查"] : ["算"];
  }
  return spec.effects;
}

/** 所有事件类型在矩阵里有几行；测试用（J3：新增事件类型必须补行）。 */
export function matrixEventTypeCoverage(eventTypes: readonly EventType[]): {
  covered: EventType[];
  uncovered: EventType[];
} {
  const covered: EventType[] = [];
  const uncovered: EventType[] = [];
  for (const type of eventTypes) {
    const fake = { type, payload: {} } as StoredEvent;
    const row = matrixRowForEvent({ ...fake, seq: 0, id: "", actor: "", call_id: null, via: null, at: "" });
    if (row !== null) covered.push(type);
    else uncovered.push(type);
  }
  return { covered, uncovered };
}


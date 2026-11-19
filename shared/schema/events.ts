/**
 * 事件的结构定义（事件与派生值第 2 节）。
 *
 * 这里只有 TypeScript 类型，没有校验：结构校验（zod）在 M4 的提交流水线里加，
 * 因为 M4 才需要把“结构不对”变成 FORMAT_INVALID。
 *
 * 文档没写死、M2 按下面这样实现的地方（M4 做校验时若与规则总表冲突再改）：
 * - 修订的 `value`：title / purpose / detail / key:<kp_id> 用字符串；
 *   key_add 用 { kp_id?, text, cite? }；key_remove:<kp_id> 忽略 value。
 * - 引文统一写成 { source_id, quote }（规则总表 2.5：{原文编号, 引用的那段文字}）。
 */

/** 执行者：`user`，或 `agent:<模型名>`（规则总表 2.3）。 */
export type Actor = string;

/** 一份原文里的引文：原文编号 + 逐字引用的那段文字（规则总表 2.5）。 */
export interface Cite {
  readonly source_id: string;
  readonly quote: string;
}

/** 关键结论（事件与派生值 2.2：kp_id 稳定，程序分配）。 */
export interface KeyPoint {
  readonly kp_id: string;
  readonly text: string;
  readonly cite?: Cite;
}

/** 根的依据引用：记录 + 那一版的语义版本（事件与派生值 2.2 root_state_updated）。 */
export interface BasisRef {
  readonly record_id: string;
  readonly semantic_version: number;
}

/** 根的现状。 */
export interface RootState {
  readonly goal: string;
  readonly progress: string;
  readonly basis: readonly BasisRef[];
}

/** source_captured 的输入多带一个 `text`（原文全文存原文表，事件本身只记编号）。 */
export interface SourceCapturedPayload {
  readonly source_id: string;
  readonly kind: "会话" | "文件" | "网址" | "手动";
  readonly locator: string;
  readonly text: string;
  readonly previous_source_id: string | null;
}

export interface RecordCreatedPayload {
  readonly record_id: string;
  readonly title: string;
  readonly purpose: string;
  readonly key_points: readonly KeyPoint[];
  readonly detail: string;
  readonly parent_id: string | null;
  readonly source_ids: readonly string[];
  readonly root_state?: RootState;
  readonly dup_notes?: readonly Record<string, unknown>[];
  readonly answer?: string;
}

/** 修订的新值；具体形状见文件头注释。 */
export type RevisedValue =
  | string
  | { readonly kp_id?: string; readonly text?: string; readonly cite?: Cite }
  | null;

export interface ContentRevisedPayload {
  readonly record_id: string;
  readonly aspect: string;
  readonly value: RevisedValue;
  readonly answer?: string;
}

export interface RecordMovedPayload {
  readonly record_id: string;
  readonly new_parent_id: string | null;
  readonly answer?: string;
}

export interface SupersededChildMove {
  readonly child_id: string;
  readonly to: "new" | "stay";
}

export interface RecordSupersededPayload {
  readonly old_id: string;
  readonly new_id: string;
  readonly children: readonly SupersededChildMove[];
  readonly answer?: string;
}

export type RelationType = "支持" | "矛盾" | "引用" | "相关";

export interface RelationAddedPayload {
  readonly relation_id: string;
  readonly type: RelationType;
  readonly from: string;
  readonly to: string;
  readonly reason: string;
  readonly cite?: Cite;
  readonly answer?: string;
}

export interface RelationWithdrawnPayload {
  readonly relation_id: string;
  readonly reason: string;
}

export interface DecisionMarkedPayload {
  readonly record_id: string;
}

export interface DecisionUnmarkedPayload {
  readonly record_id: string;
  readonly answer?: string;
}

export interface RootStateUpdatedPayload {
  readonly record_id: string;
  readonly goal: string;
  readonly progress: string;
  readonly basis: readonly BasisRef[];
}

export type JudgmentVerdict = "一致" | "有误" | "不确定";

export interface JudgmentRecordedPayload {
  readonly record_id: string;
  readonly content_version: number;
  readonly run_id: string;
  readonly verdict: JudgmentVerdict;
  readonly key_points: readonly {
    readonly kp_id: string;
    readonly cite: Cite | null;
    readonly verdict: JudgmentVerdict;
  }[];
  readonly uncited: readonly {
    readonly sentence_no: number;
    readonly verdict: "已覆盖" | "不重要" | "遗漏";
  }[];
  readonly note: string;
}

/** 复核目标（规则总表 F13）：可信＝对照原文查对错；好找＝看得懂、搜得到；好读成体系＝树的结构与去重。 */
export const REVIEW_GOALS = ["可信", "好找", "好读成体系"] as const;
export type ReviewGoal = (typeof REVIEW_GOALS)[number];

/** 复核与评审事件（5 种）。 */
export interface RunStartedPayload {
  readonly run_id: string;
  readonly scope: readonly string[] | "全库";
  readonly base_seq: number;
  /** 这一轮要做的目标，按顺序做；旧的复核没有这个字段，按 ["可信"]。 */
  readonly goals?: readonly ReviewGoal[];
}

/** 好找、好读成体系两个目标里“看过”的单位（记录，或树根）。 */
export interface ReviewSeenPayload {
  readonly run_id: string;
  readonly goal: ReviewGoal;
  readonly ids: readonly string[];
}

export interface ProposalSubmittedPayload {
  readonly proposal_id: string;
  readonly run_id: string;
  readonly target: string;
  readonly event: { readonly type: string; readonly payload: Record<string, unknown> };
  readonly events?: ReadonlyArray<{ readonly type: string; readonly payload: Record<string, unknown> }>;
  readonly base_versions: Record<string, number>;
  readonly summary: string;
  readonly reason: string;
  readonly cites: readonly Cite[];
  readonly sentence_map?: readonly Record<string, unknown>[];
  readonly overlap?: Record<string, unknown>;
  /** 提出它的复核目标；旧改动没有，按“可信”。 */
  readonly goal?: ReviewGoal;
}

export interface ReviewDecidedPayload {
  readonly proposal_id: string;
  readonly decision: "接受" | "拒绝" | "修改后接受" | "二选一";
  readonly comment?: string;
  readonly edited_value?: string;
  readonly kept_record?: string;
  /** 低风险复核改动自动生效（可随时按 G18 撤回）。 */
  readonly auto?: boolean;
}

export interface ReviewUndonePayload {
  readonly decision_id: string;
}

/** 笔记与文件夹事件（8 种）。M2 只保证能存能重放。 */
export interface NoteCreatedPayload {
  readonly note_id: string;
  readonly folder_id: string;
  readonly title: string;
}

export interface NoteSavedPayload {
  readonly note_id: string;
  readonly base_rev: number;
  readonly blocks: readonly unknown[];
}

export interface NoteMovedPayload {
  readonly note_id: string;
  readonly folder_id: string;
}

export interface FolderCreatedPayload {
  readonly folder_id: string;
  readonly name: string;
  readonly parent_id: string | null;
}

export interface FolderRenamedPayload {
  readonly folder_id: string;
  readonly name: string;
}

export interface FolderMovedPayload {
  readonly folder_id: string;
  readonly parent_id: string | null;
}

export interface NoteTrashedPayload {
  readonly note_id: string;
}

export interface NoteRestoredPayload {
  readonly note_id: string;
}

/** 删文件夹：里面的笔记和子文件夹上移一级（不随文件夹消失）。 */
export interface FolderDeletedPayload {
  readonly folder_id: string;
}

/** 事件类型 → payload 的对照（事件与派生值 2.2–2.4 的 23 种，加删文件夹、复核看过，共 25 种）。 */
export interface EventPayloads {
  source_captured: SourceCapturedPayload;
  record_created: RecordCreatedPayload;
  content_revised: ContentRevisedPayload;
  record_moved: RecordMovedPayload;
  record_superseded: RecordSupersededPayload;
  relation_added: RelationAddedPayload;
  relation_withdrawn: RelationWithdrawnPayload;
  decision_marked: DecisionMarkedPayload;
  decision_unmarked: DecisionUnmarkedPayload;
  root_state_updated: RootStateUpdatedPayload;
  judgment_recorded: JudgmentRecordedPayload;
  run_started: RunStartedPayload;
  review_seen: ReviewSeenPayload;
  proposal_submitted: ProposalSubmittedPayload;
  review_decided: ReviewDecidedPayload;
  review_undone: ReviewUndonePayload;
  note_created: NoteCreatedPayload;
  note_saved: NoteSavedPayload;
  note_moved: NoteMovedPayload;
  folder_created: FolderCreatedPayload;
  folder_renamed: FolderRenamedPayload;
  folder_moved: FolderMovedPayload;
  folder_deleted: FolderDeletedPayload;
  note_trashed: NoteTrashedPayload;
  note_restored: NoteRestoredPayload;
}

export type EventType = keyof EventPayloads;

/** 程序分配的事件编号格式（事件与派生值 2.1：编号一律由程序分配）。 */
export function eventIdForSeq(seq: number): string {
  return `ev_${seq}`;
}

/** 一条待写入的事件（seq 由程序分配，不在输入里）。 */
export type NewEvent = {
  [Type in EventType]: {
    readonly type: Type;
    readonly actor: Actor;
    readonly at: string;
    readonly payload: EventPayloads[Type];
    readonly callId?: string | null;
    readonly via?: string | null;
    /** 只用于测试与迁移：允许显式指定事件编号。 */
    readonly id?: string;
  };
}[EventType];

/** 已存下的事件（从 events 表读出来的样子）。 */
export interface StoredEvent {
  readonly seq: number;
  readonly id: string;
  readonly type: EventType;
  readonly actor: Actor;
  readonly call_id: string | null;
  readonly via: string | null;
  readonly at: string;
  /** 事件与派生值 2.1：payload 是 JSON。source_captured 的原文全文在原文表，不在 payload 里。 */
  readonly payload: Record<string, unknown>;
}

/** 记录事件的类型（不含复核、笔记）。 */
export const RECORD_EVENT_TYPES = [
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
] as const satisfies readonly EventType[];

/** 全部 25 种事件类型（事件与派生值 2.2–2.4，加删文件夹、复核看过）。 */
export const ALL_EVENT_TYPES = [
  ...RECORD_EVENT_TYPES,
  "run_started",
  "review_seen",
  "proposal_submitted",
  "review_decided",
  "review_undone",
  "note_created",
  "note_saved",
  "note_moved",
  "folder_created",
  "folder_renamed",
  "folder_moved",
  "folder_deleted",
  "note_trashed",
  "note_restored",
] as const satisfies readonly EventType[];

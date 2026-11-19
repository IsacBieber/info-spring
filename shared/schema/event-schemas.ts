/**
 * 事件的 zod 定义（事件与派生值第 2 节）。读出来的事件先过这里，变成带类型的联合，
 * 引擎按 `type` 穷尽处理，不再按字符串取字段。
 *
 * 用宽松对象（多出来的字段原样保留）：事件只追加、永不改，以后加字段时旧事件照样能读。
 */
import { z } from "zod";
import { REVIEW_GOALS, type EventType, type StoredEvent } from "./events";

const Cite = z.object({ source_id: z.string(), quote: z.string() });
const KeyPoint = z.looseObject({ kp_id: z.string(), text: z.string(), cite: Cite.optional() });
const BasisRef = z.object({ record_id: z.string(), semantic_version: z.number() });
const RootState = z.object({ goal: z.string(), progress: z.string(), basis: z.array(BasisRef) });
const RevisedValue = z.union([
  z.string(),
  z.looseObject({ kp_id: z.string().optional(), text: z.string().optional(), cite: Cite.optional() }),
  z.null(),
]);
const InnerEvent = z.object({ type: z.string(), payload: z.record(z.string(), z.unknown()) });

export const EVENT_SCHEMAS = {
  source_captured: z.looseObject({
    source_id: z.string(),
    kind: z.enum(["会话", "文件", "网址", "手动"]),
    locator: z.string(),
    previous_source_id: z.string().nullable(),
  }),
  record_created: z.looseObject({
    record_id: z.string(),
    title: z.string(),
    purpose: z.string(),
    key_points: z.array(KeyPoint),
    detail: z.string(),
    parent_id: z.string().nullable(),
    source_ids: z.array(z.string()).optional(),
    root_state: RootState.optional(),
    answer: z.string().optional(),
  }),
  content_revised: z.looseObject({ record_id: z.string(), aspect: z.string(), value: RevisedValue.optional(), answer: z.string().optional() }),
  record_moved: z.looseObject({ record_id: z.string(), new_parent_id: z.string().nullable(), answer: z.string().optional() }),
  record_superseded: z.looseObject({
    old_id: z.string(),
    new_id: z.string(),
    children: z.array(z.object({ child_id: z.string(), to: z.enum(["new", "stay"]) })),
    answer: z.string().optional(),
  }),
  relation_added: z.looseObject({
    relation_id: z.string(),
    type: z.enum(["支持", "矛盾", "引用", "相关"]),
    from: z.string(),
    to: z.string(),
    reason: z.string(),
    cite: z.unknown().optional(),
    answer: z.string().optional(),
  }),
  relation_withdrawn: z.looseObject({ relation_id: z.string(), reason: z.string() }),
  decision_marked: z.looseObject({ record_id: z.string() }),
  decision_unmarked: z.looseObject({ record_id: z.string(), answer: z.string().optional() }),
  root_state_updated: z.looseObject({ record_id: z.string(), goal: z.string(), progress: z.string(), basis: z.array(BasisRef) }),
  judgment_recorded: z.looseObject({
    record_id: z.string(),
    content_version: z.number(),
    run_id: z.string(),
    verdict: z.enum(["一致", "有误", "不确定"]),
    key_points: z.array(z.object({ kp_id: z.string(), cite: Cite.nullable(), verdict: z.enum(["一致", "有误", "不确定"]) })),
    uncited: z.array(z.object({ sentence_no: z.number(), verdict: z.enum(["已覆盖", "不重要", "遗漏"]) })),
    note: z.string(),
  }),
  run_started: z.looseObject({ run_id: z.string(), scope: z.union([z.array(z.string()), z.literal("全库")]), base_seq: z.number(), goals: z.array(z.enum(REVIEW_GOALS)).optional() }),
  review_seen: z.looseObject({ run_id: z.string(), goal: z.enum(REVIEW_GOALS), ids: z.array(z.string()) }),
  proposal_submitted: z.looseObject({
    proposal_id: z.string(),
    run_id: z.string(),
    target: z.string(),
    event: InnerEvent,
    events: z.array(InnerEvent).optional(),
    base_versions: z.record(z.string(), z.number()),
    summary: z.string(),
    reason: z.string(),
    cites: z.array(Cite),
    sentence_map: z.array(z.object({ old: z.array(z.number()), new: z.array(z.number()) })).optional(),
    overlap: z.object({ pending_id: z.string(), mode: z.enum(["继续", "取代"]) }).optional(),
    before: z.string().optional(),
    after: z.string().optional(),
    goal: z.enum(REVIEW_GOALS).optional(),
  }),
  review_decided: z.looseObject({
    proposal_id: z.string(),
    decision: z.enum(["接受", "拒绝", "修改后接受", "二选一"]),
    comment: z.string().optional(),
    edited_value: z.string().optional(),
    kept_record: z.string().optional(),
    auto: z.boolean().optional(),
  }),
  review_undone: z.looseObject({ decision_id: z.string() }),
  note_created: z.looseObject({ note_id: z.string(), folder_id: z.string(), title: z.string() }),
  note_saved: z.looseObject({ note_id: z.string(), base_rev: z.number(), blocks: z.array(z.unknown()), title: z.string().optional() }),
  note_moved: z.looseObject({ note_id: z.string(), folder_id: z.string() }),
  folder_created: z.looseObject({ folder_id: z.string(), name: z.string(), parent_id: z.string().nullable() }),
  folder_renamed: z.looseObject({ folder_id: z.string(), name: z.string() }),
  folder_moved: z.looseObject({ folder_id: z.string(), parent_id: z.string().nullable() }),
  folder_deleted: z.looseObject({ folder_id: z.string() }),
  note_trashed: z.looseObject({ note_id: z.string() }),
  note_restored: z.looseObject({ note_id: z.string() }),
} as const satisfies Record<EventType, z.ZodType>;

export type TypedPayloads = { [Type in EventType]: z.infer<(typeof EVENT_SCHEMAS)[Type]> };

/** 读出来、校验过的事件：按 type 区分的联合，payload 带类型。 */
export type TypedEvent = {
  [Type in EventType]: {
    readonly seq: number;
    readonly id: string;
    readonly type: Type;
    readonly actor: string;
    readonly callId: string | null;
    readonly via: string | null;
    readonly at: string;
    readonly payload: TypedPayloads[Type];
  };
}[EventType];

export type EventOf<Type extends EventType> = Extract<TypedEvent, { type: Type }>;

/** 库里读出的原始事件 → 带类型的事件。结构不对就抛错（库被改坏了，宁可停下也不猜）。 */
export function parseEvent(raw: StoredEvent): TypedEvent {
  const schema = EVENT_SCHEMAS[raw.type];
  if (schema === undefined) throw new Error(`第 ${raw.seq} 条事件类型不认识：${raw.type}`);
  const parsed = schema.safeParse(raw.payload);
  if (!parsed.success) throw new Error(`第 ${raw.seq} 条事件（${raw.type}）结构不对：${parsed.error.issues[0]?.message ?? ""}`);
  return { seq: raw.seq, id: raw.id, type: raw.type, actor: raw.actor, callId: raw.call_id, via: raw.via, at: raw.at, payload: parsed.data } as TypedEvent;
}

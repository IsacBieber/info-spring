/**
 * 网页接口的请求与返回结构（实现方案 3；M10；T-80 用同一份类型校验）。
 * 这里是唯一的定义：ops/read.ts 的返回类型由它推出，网页和测试用同一份校验。
 */
import { z } from "zod";

export const TreeViewSchema = z.object({
  record_id: z.string(),
  title: z.string(),
  goal: z.string().nullable(),
  progress: z.string().nullable(),
  /** 进展里链接的记录，在写进展之后改过或被取代了：这几行可能过时。 */
  stale: z.array(z.string()),
  last_activity: z.number(),
});

export const TreesResponseSchema = z.object({
  trees: z.array(TreeViewSchema),
  orphans: z.array(z.string()),
  token: z.string(),
});

export const PathEntrySchema = z.object({
  record_id: z.string(),
  title: z.string(),
  purpose: z.string(),
  key_points: z.array(z.string()),
  detail: z.string(),
  superseded_by: z.string().nullable(),
});

export const PathResponseSchema = z.object({
  root_id: z.string(),
  entries: z.array(PathEntrySchema),
  next_from: z.number().nullable(),
  token: z.string(),
});

/** 目录里的一张卡：卡面（标题、一句“这是在做什么”），子卡数；超过展开深度的子树折叠成计数。 */
export const OutlineCardSchema = z.object({
  record_id: z.string(),
  depth: z.number(),
  title: z.string(),
  purpose: z.string(),
  trust: z.enum(["有争议", "有依据", "未核实"]),
  children: z.number(),
  /** 折叠起来没列出的后代数（只在展开深度的最后一层出现）。 */
  folded: z.number().optional(),
  superseded_by: z.string().nullable(),
});

export const OutlineResponseSchema = z.object({
  root_id: z.string(),
  goal: z.string().nullable(),
  progress: z.string().nullable(),
  stale: z.array(z.string()),
  cards: z.array(OutlineCardSchema),
  token: z.string(),
});

export const SectionViewSchema = z.object({
  /** 取这一节用的编号，如 r180#3。 */
  handle: z.string(),
  head: z.string(),
  chars: z.number(),
});

export const RelationViewSchema = z.object({
  relation_id: z.string(),
  type: z.string(),
  from: z.string(),
  to: z.string(),
  reason: z.string(),
});

export const KeyPointViewSchema = z.object({
  kp_id: z.string(),
  text: z.string(),
  cite: z.object({ source_id: z.string(), quote: z.string() }).nullable(),
});

export const RecordViewSchema = z.object({
  record_id: z.string(),
  title: z.string(),
  purpose: z.string(),
  key_points: z.array(KeyPointViewSchema),
  /** 全文才有；只读要点时换成 sections（正文各节的小标题），要哪节再按编号取。 */
  detail: z.string().optional(),
  sections: z.array(SectionViewSchema).optional(),
  /** 按小节编号（如 r180#3）读时，那一节的全文。 */
  section: z.object({ handle: z.string(), head: z.string(), text: z.string() }).optional(),
  goal: z.string().nullable(),
  progress: z.string().nullable(),
  parent_id: z.string().nullable(),
  is_root: z.boolean(),
  valid: z.boolean(),
  superseded_by: z.string().nullable(),
  decision: z.boolean(),
  trust: z.enum(["有争议", "有依据", "未核实"]),
  review_pending: z.boolean(),
  versions: z.object({ semantic: z.number(), position: z.number(), content: z.number() }),
  relations: z.array(RelationViewSchema),
  path: z.array(z.string()),
  sources: z.array(z.object({ source_id: z.string(), locator: z.string(), text: z.string() })).optional(),
});

export const ReadResponseSchema = z.object({
  records: z.array(RecordViewSchema),
  missing: z.array(z.string()),
  token: z.string(),
});

export const SseEventSchema = z.object({
  seq: z.number(),
  type: z.string(),
  at: z.string(),
});

export const OpResponseSchema = z.object({
  ok: z.boolean(),
  result: z.unknown().optional(),
  errors: z.unknown().optional(),
});

export type TreeView = z.infer<typeof TreeViewSchema>;
export type PathEntry = z.infer<typeof PathEntrySchema>;
export type RecordView = z.infer<typeof RecordViewSchema>;
export type OutlineCard = z.infer<typeof OutlineCardSchema>;
export type OutlineResponse = z.infer<typeof OutlineResponseSchema>;
export type SectionView = z.infer<typeof SectionViewSchema>;
export type TreesResponse = z.infer<typeof TreesResponseSchema>;
export type PathResponse = z.infer<typeof PathResponseSchema>;
export type ReadResponse = z.infer<typeof ReadResponseSchema>;

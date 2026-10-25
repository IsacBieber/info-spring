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
  detail: z.string(),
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
export type TreesResponse = z.infer<typeof TreesResponseSchema>;
export type PathResponse = z.infer<typeof PathResponseSchema>;
export type ReadResponse = z.infer<typeof ReadResponseSchema>;

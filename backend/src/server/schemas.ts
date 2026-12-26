/**
 * MCP 工具的参数格式（实现方案第 2 节：一份 zod 定义同时生成类型、请求校验和工具参数说明）。
 * Harness 按这份格式先校验参数，结构写错在发出前就被拦下。
 */
import { z } from "zod";
import { CommitRequestSchema, ReviewSubmitSchema } from "../../../shared/schema/requests";
import { REVIEW_GOALS } from "../../../shared/schema/events";

const RunId = z.object({ run_id: z.string().min(1) }).strict();

export const SearchInputSchema = z.object({
  query: z.string().trim().min(1),
  kind: z.enum(["record", "note", "source"]).optional(),
  mode: z.enum(["hybrid", "keyword", "semantic"]).optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).strict();

export const TOOL_INPUTS: Readonly<Record<string, z.ZodType>> = {
  trees: z.object({}).strict(),
  path: z.object({ root: z.string().min(1), from: z.number().int().nonnegative().optional(), max_chars: z.number().int().positive().optional() }).strict(),
  outline: z
    .object({
      root: z.string().min(1),
      depth: z.number().int().positive().optional(),
      full: z.boolean().optional(),
      from: z.number().int().nonnegative().optional(),
      max_chars: z.number().int().positive().optional(),
    })
    .strict(),
  read: z
    .object({
      ids: z.array(z.string().min(1)).min(1),
      level: z.enum(["要点", "全文"]).optional(),
      include_sources: z.boolean().optional(),
      context: z.boolean().optional(),
      run_id: z.string().min(1).optional(),
    })
    .strict(),
  search: SearchInputSchema,
  prepare: z.object({ title: z.string(), purpose: z.string(), key_points: z.array(z.string()) }).strict(),
  note: z.object({ id: z.string().optional() }).strict(),
  commit: CommitRequestSchema,
  queue: z.object({}).strict(),
  review: z
    .object({
      action: z.enum(["start", "next", "submit", "status", "finish", "pause"]),
      run_id: z.string().min(1).optional(),
      scope: z.array(z.string().min(1)).optional(),
      goals: z.array(z.enum(REVIEW_GOALS)).min(1).optional(),
      budget: z.number().int().positive().optional(),
      tokens: z.array(z.string().min(1)).min(1).optional(),
      judgments: ReviewSubmitSchema.shape.judgments.optional(),
      proposals: ReviewSubmitSchema.shape.proposals.optional(),
      goal: z.enum(REVIEW_GOALS).optional(),
      seen: z.array(z.string().min(1)).optional(),
      next: z.boolean().optional(),
    })
    .strict(),
  review_start: z.object({ scope: z.array(z.string().min(1)).optional(), goals: z.array(z.enum(REVIEW_GOALS)).min(1).optional() }).strict(),
  review_next: RunId.extend({ budget: z.number().int().positive().optional() }),
  review_go: z.object({ record_id: z.string().min(1), run_id: z.string().optional() }).strict(),
  review_submit: ReviewSubmitSchema.extend({ budget: z.number().int().positive().optional() }),
  review_status: RunId,
  review_finish: RunId,
  review_pause: z.object({}).strict(),
  guide: z.object({ scene: z.enum(["开始", "工作", "接续", "复核"]) }).strict(),
};

/** 给 MCP 客户端的 JSON Schema。 */
export function toolInputSchema(name: string): Record<string, unknown> {
  const schema = TOOL_INPUTS[name];
  if (schema === undefined) return { type: "object", properties: {} };
  return z.toJSONSchema(schema, { io: "input" }) as Record<string, unknown>;
}

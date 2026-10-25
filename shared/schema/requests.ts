/**
 * 写入请求的结构定义与校验（规则总表 B1、C1：结构完整、必填项齐全）。
 * 只有结构本身坏了才提前停（FORMAT_INVALID）；其余检查在 write/commit.ts 里做。
 *
 * 临时名：同一批里新收录的原文、新建的记录用 `$s1`、`$r1` 互相引用，
 * 写库前由程序换成正式编号（操作与接口 2.2）。
 */
import { z } from "zod";

export const CiteSchema = z
  .object({
    source: z.string().min(1),
    quote: z.string().min(1),
  })
  .strict();

export const KeyPointInputSchema = z
  .object({
    text: z.string().min(1),
    cite: CiteSchema.optional(),
  })
  .strict();

export const BasisRefInputSchema = z
  .object({
    record: z.string().min(1),
    semantic_version: z.number().int().nonnegative(),
  })
  .strict();

export const RootStateInputSchema = z
  .object({
    goal: z.string().min(1),
    progress: z.string().min(1),
    basis: z.array(BasisRefInputSchema),
  })
  .strict();

export const SourceInputSchema = z
  .object({
    as: z.string().min(2),
    kind: z.enum(["会话", "文件", "网址", "手动"]),
    locator: z.string().min(1),
    text: z.string().min(1),
    /** 这份原文是某份已收录原文的新版时，写旧版的编号（矩阵“收录新版原文”一行）。 */
    previous: z.string().min(1).optional(),
  })
  .strict();

/**
 * 修订的新值：title / purpose / detail / key:<kp_id> 用字符串；
 * key_add 用 { kp_id?, text, cite? }；key_remove:<kp_id> 忽略 value。
 * 文档没写死这个形状（见 WORKLOG 待拍板第 3 条）。
 */
const RevisedValueSchema = z.union([
  z.string(),
  z
    .object({
      kp_id: z.string().optional(),
      text: z.string().optional(),
      cite: CiteSchema.optional(),
    })
    .strict(),
  z.null(),
]);

const CreateOpSchema = z
  .object({
    op: z.literal("create"),
    as: z.string().optional(),
    parent: z.string().nullable().optional(),
    title: z.string(),
    purpose: z.string(),
    key_points: z.array(KeyPointInputSchema),
    detail: z.string(),
    root_state: RootStateInputSchema.optional(),
    /** C8：对“可能重复的记录”逐条说明（补充它，还是确实不同）。 */
    dup_notes: z
      .array(z.object({ record: z.string().min(1), note: z.string().min(1) }).strict())
      .optional(),
  })
  .strict();

const ReviseOpSchema = z
  .object({
    op: z.literal("revise"),
    target: z.string().min(1),
    aspect: z.string().min(1),
    value: RevisedValueSchema,
  })
  .strict();

const MoveOpSchema = z
  .object({
    op: z.literal("move"),
    target: z.string().min(1),
    parent: z.string().nullable(),
  })
  .strict();

const SupersedeOpSchema = z
  .object({
    op: z.literal("supersede"),
    old: z.string().min(1),
    new: z.string().min(1),
    children: z.array(
      z.object({ child: z.string().min(1), to: z.enum(["new", "stay"]) }).strict(),
    ),
  })
  .strict();

const RelateOpSchema = z
  .object({
    op: z.literal("relate"),
    type: z.enum(["支持", "矛盾", "引用", "相关"]),
    from: z.string().min(1),
    to: z.string().min(1),
    reason: z.string().min(1),
    cite: CiteSchema.optional(),
  })
  .strict();

const UnrelateOpSchema = z
  .object({
    op: z.literal("unrelate"),
    relation: z.string().min(1),
    reason: z.string().min(1),
  })
  .strict();

const MarkDecisionOpSchema = z
  .object({ op: z.literal("mark_decision"), record: z.string().min(1) })
  .strict();

const UnmarkDecisionOpSchema = z
  .object({ op: z.literal("unmark_decision"), record: z.string().min(1) })
  .strict();

const UpdateRootStateOpSchema = z
  .object({
    op: z.literal("update_root_state"),
    record: z.string().min(1),
    goal: z.string().min(1),
    progress: z.string().min(1),
    basis: z.array(BasisRefInputSchema),
  })
  .strict();

export const OpSchema = z.discriminatedUnion("op", [
  CreateOpSchema,
  ReviseOpSchema,
  MoveOpSchema,
  SupersedeOpSchema,
  RelateOpSchema,
  UnrelateOpSchema,
  MarkDecisionOpSchema,
  UnmarkDecisionOpSchema,
  UpdateRootStateOpSchema,
]);

/** 提交请求（操作与接口 2.2）。answers 是问人后的回答（D7）。 */
export const CommitRequestSchema = z
  .object({
    token: z.string().min(1),
    request_id: z.string().min(1).optional(),
    sources: z.array(SourceInputSchema).default([]),
    ops: z.array(OpSchema).min(1),
    answers: z.record(z.string(), z.string()).default({}),
  })
  .strict();

export type CommitRequest = z.infer<typeof CommitRequestSchema>;
export type Op = z.infer<typeof OpSchema>;
export type SourceInput = z.infer<typeof SourceInputSchema>;

/** 错误对象（Agent 接入第 5 节、H7）：码、位置、原因、下一步，另可带细节。 */
export interface ErrorDetail {
  readonly code: string;
  readonly at: string;
  readonly reason: string;
  readonly next: string | null;
  readonly [detail: string]: unknown;
}

/** 问人的问题（D3–D7、5.1）。 */
export interface Question {
  readonly id: string;
  readonly code: string;
  readonly ask: string;
}

export interface CommitReceipt {
  readonly ok: true;
  readonly created: Record<string, string>;
  readonly changed: readonly string[];
  readonly warnings: readonly ErrorDetail[];
  /** H3：与新内容引了重叠原文的全部记录，加检索最相关的 3 条。 */
  readonly related?: readonly RelatedRecord[];
}

export interface RelatedRecord {
  readonly record_id: string;
  readonly title: string;
  readonly why: "引了重叠的原文" | "检索相关";
}

export interface CommitFailure {
  readonly ok: false;
  readonly errors: readonly ErrorDetail[];
  readonly questions: readonly Question[];
}

export type CommitResult = CommitReceipt | CommitFailure;

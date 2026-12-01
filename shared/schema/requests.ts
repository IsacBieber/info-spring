/**
 * 写入请求的结构定义与校验（规则总表 B1、C1：结构完整、必填项齐全）。
 * 只有结构本身坏了才提前停（FORMAT_INVALID）；其余检查在 write/commit.ts 里做。
 *
 * 临时名：同一批里新收录的原文、新建的记录用 `$s1`、`$r1` 互相引用，
 * 写库前由程序换成正式编号（操作与接口 2.2）。
 */
import { z } from "zod";
import { REVIEW_GOALS } from "./events";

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

/**
 * 修订位置：
 * - title / purpose / detail：value 为字符串
 * - key:<kp_id>：value 为字符串或 { text?, cite? }
 * - key_add：value 为 { text, kp_id?, cite? }
 * - key_remove:<kp_id>：value 忽略（传 null）
 */
export const REVISE_ASPECT_PATTERN = /^(title|purpose|detail|key_add|key:[^:]+|key_remove:[^:]+)$/u;

const ReviseOpSchema = z
  .object({
    op: z.literal("revise"),
    target: z.string().min(1),
    aspect: z
      .string()
      .regex(
        REVISE_ASPECT_PATTERN,
        "修订位置 aspect 只能是 title、purpose、detail、key:<kp_id>、key_add 或 key_remove:<kp_id>",
      )
      .describe("修订位置：title | purpose | detail | key:<kp_id> | key_add | key_remove:<kp_id>"),
    value: RevisedValueSchema.describe(
      "新值：title/purpose/detail 用字符串；key:<kp_id> 用字符串或 {text?, cite?}；key_add 用 {text, kp_id?, cite?}；key_remove:<kp_id> 用 null",
    ),
  })
  .strict()
  .superRefine((op, ctx) => {
    if (op.aspect === "title" || op.aspect === "purpose" || op.aspect === "detail") {
      if (typeof op.value !== "string") {
        ctx.addIssue({ code: "custom", path: ["value"], message: `修订 ${op.aspect} 时 value 必须是字符串` });
      }
      return;
    }
    if (op.aspect === "key_add") {
      if (op.value === null || typeof op.value !== "object" || typeof op.value.text !== "string" || op.value.text.length === 0) {
        ctx.addIssue({ code: "custom", path: ["value"], message: "新增关键结论（key_add）时 value 必须是 { text, kp_id?, cite? }，且 text 不能为空" });
      }
      return;
    }
    if (op.aspect.startsWith("key:")) {
      const hasPatch =
        op.value !== null && typeof op.value === "object" && (op.value.text !== undefined || op.value.cite !== undefined);
      if (typeof op.value !== "string" && !hasPatch) {
        ctx.addIssue({ code: "custom", path: ["value"], message: "修改关键结论（key:<kp_id>）时 value 必须是字符串或包含 text / cite 的对象" });
      }
    }
  });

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

/**
 * 复核里提出的一处改动（规则总表 G1–G9）。一处改动只含一个操作（G1，写法同 commit 的 op），
 * 改动编号、起始版本、分组、依赖都由程序定，不由 Agent 报。复核不收新原文：只能引已收录的原文。
 */
export const ProposalInputSchema = z
  .object({
    op: OpSchema,
    summary: z.string().min(1),
    reason: z.string().min(1),
    cites: z.array(CiteSchema),
    /** G3a：修订文字时旧句 → 新句的对应，句号从 1 起。 */
    sentence_map: z
      .array(z.object({ old: z.array(z.number().int().positive()), new: z.array(z.number().int().positive()) }).strict())
      .optional(),
    /** G9：和一条待处理改动改同一处时，说明是基于它继续还是取代它。 */
    overlap: z.object({ pending_id: z.string().min(1), mode: z.enum(["继续", "取代"]) }).strict().optional(),
  })
  .strict();

export type ProposalInput = z.infer<typeof ProposalInputSchema>;

export const JudgmentInputSchema = z
  .object({
    record_id: z.string().min(1),
    content_version: z.number().int().nonnegative(),
    verdict: z.enum(["一致", "有误", "不确定"]),
    key_points: z.array(
      z
        .object({
          kp_id: z.string().min(1),
          cite: z.object({ source_id: z.string().min(1), quote: z.string().min(1) }).strict().nullable(),
          verdict: z.enum(["一致", "有误", "不确定"]),
        })
        .strict(),
    ),
    uncited: z.array(z.object({ sentence_no: z.number().int().positive(), verdict: z.enum(["已覆盖", "不重要", "遗漏"]) }).strict()),
    note: z.string().optional(),
  })
  .strict();

export type JudgmentInput = z.infer<typeof JudgmentInputSchema>;

/** review_submit：一块记录的判断和改动；令牌可以是 next 和 go 给的几张。 */
export const ReviewSubmitSchema = z
  .object({
    run_id: z.string().min(1),
    tokens: z.array(z.string().min(1)).min(1),
    judgments: z.array(JudgmentInputSchema).default([]),
    proposals: z.array(ProposalInputSchema).default([]),
    /** 交的是哪个目标的块（F13）；不写就是本轮当前在做的目标。 */
    goal: z.enum(REVIEW_GOALS).optional(),
    /** 好找、好读成体系：这一块看过的单位（记录，或树根）。可信目标用 judgments，不用它。 */
    seen: z.array(z.string().min(1)).default([]),
    /** 交回的同时取下一块（操作与接口 2.3）。 */
    next: z.boolean().default(false),
  })
  .strict();

export type ReviewSubmit = z.infer<typeof ReviewSubmitSchema>;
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
  /** 新建记录写法上不利于目录和检索的地方（只提醒）：记录编号 → 提醒，可再用 revise 改。 */
  readonly advice?: Readonly<Record<string, readonly string[]>>;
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

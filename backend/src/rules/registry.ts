/**
 * 规则表（代码改进方案 3.6）：一条规则一个函数，编号与规则总表一致。
 *
 * 运行顺序由这里统一管：B 组按编号依次跑，前一条不过就停（规则总表 B 组）；
 * 其余各组全部跑完，错误和问题一次报全。规则自己只管“这一条违反了没有”。
 */
import { ERRORS, INTERNAL, type ErrorCode } from "../../../shared/schema/errors";
import type { ErrorDetail } from "../../../shared/schema/requests";
import { B_RULES } from "./b";
import { C_RULES } from "./c";
import type { CheckContext } from "./context";
import { D_RULES } from "./d";

export type Finding =
  | { readonly kind: "error"; readonly code: ErrorCode; readonly at: string; readonly extras?: Record<string, unknown> }
  | { readonly kind: "question"; readonly code: ErrorCode; readonly ask: string; readonly opIndex: number }
  /** B11：没有实际变化的操作，丢弃并提示（不算错）。 */
  | { readonly kind: "skip"; readonly opIndex: number };

export interface Rule {
  readonly id: string;
  readonly group: "B" | "C" | "D";
  check(ctx: CheckContext): Finding[];
}

export interface QuestionDraft {
  readonly code: ErrorCode;
  readonly ask: string;
  readonly opIndex: number;
}

export interface CheckResult {
  readonly errors: ErrorDetail[];
  readonly questions: QuestionDraft[];
  readonly warnings: ErrorDetail[];
  readonly skipped: ReadonlySet<number>;
  /** 第几个操作 → 你对它的回答（D7，写进事件的 answer）。 */
  readonly answersByOp: ReadonlyMap<number, string>;
}

export function errorDetail(code: string, at: string, extras: Record<string, unknown> = {}): ErrorDetail {
  const spec = ERRORS[code as ErrorCode] ?? INTERNAL;
  return { code, at, reason: spec.reason, next: spec.next, ...extras };
}

export const RULES: readonly Rule[] = [...B_RULES, ...C_RULES, ...D_RULES];

/**
 * D7：回答必须对得上这次要问的问题——编号存在、还没用过，且这次提交照样会问出同一个问题（问法和文字都相同）。
 * 用户同意的是他看到的那句话，所以只要那句话没变，改动别的操作不影响回答；对上的，原话放回触发它的操作。
 */
function matchAnswers(ctx: CheckContext, asked: readonly QuestionDraft[]): { errors: ErrorDetail[]; answersByOp: Map<number, string> } {
  const errors: ErrorDetail[] = [];
  const answersByOp = new Map<number, string>();
  for (const [questionId, answer] of Object.entries(ctx.options.answers)) {
    const question = ctx.ledger.findQuestion(questionId);
    const same = question === null || question.answered !== 0 ? undefined : asked.find((draft) => draft.code === question.code && draft.ask === question.ask);
    if (same === undefined) {
      errors.push(errorDetail("QUESTION_MISMATCH", "answers", { question: questionId }));
      continue;
    }
    answersByOp.set(same.opIndex, answer);
  }
  return { errors, answersByOp };
}

export function runRules(ctx: CheckContext, rules: readonly Rule[] = RULES): CheckResult {
  const errors: ErrorDetail[] = [];
  const questions: QuestionDraft[] = [];
  const skipped = new Set<number>();
  const collect = (findings: readonly Finding[]): void => {
    for (const finding of findings) {
      if (finding.kind === "error") errors.push(errorDetail(finding.code, finding.at, finding.extras));
      else if (finding.kind === "question") questions.push({ code: finding.code, ask: finding.ask, opIndex: finding.opIndex });
      else skipped.add(finding.opIndex);
    }
  };
  for (const rule of rules.filter((candidate) => candidate.group === "B")) {
    collect(rule.check(ctx));
    if (errors.length > 0) return { errors, questions: [], warnings: [], skipped, answersByOp: new Map() };
  }
  for (const rule of rules.filter((candidate) => candidate.group !== "B")) collect(rule.check(ctx));
  const answers = matchAnswers(ctx, questions);
  errors.push(...answers.errors);
  return {
    errors,
    questions: questions.filter((question) => !answers.answersByOp.has(question.opIndex)),
    warnings: [...skipped].map((index) => errorDetail("NO_EFFECT", `ops[${index}]`)),
    skipped,
    answersByOp: answers.answersByOp,
  };
}

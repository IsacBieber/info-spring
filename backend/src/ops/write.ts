/**
 * commit：工作日写入（操作与接口 2.2；代码改进方案 3.5）。
 *
 * 结构校验（B1）→ 幂等（B2/B3）→ 展开临时名 → 规则表（B 组顺序、其余一次报全）
 *   → 问人：问题落库、不写事件 / 拒绝：只记调用 / 通过：一个事务里写事件、读写集、调用记录、幂等回执
 */
import { CommitRequestSchema, type CommitRequest, type CommitResult, type ErrorDetail, type Question } from "../../../shared/schema/requests";
import { requestFingerprint } from "../../../shared/text";
import { CheckContext } from "../rules/context";
import { resolveRequest, type ResolvedRequest } from "../rules/plan";
import { errorDetail, runRules } from "../rules/registry";
import type { OpContext } from "./context";
import { changedRecords, eventsFromPlans } from "./events";
import { writeKeys } from "./rwkeys";
import { relatedRecords } from "./search";
import { writingAdvice } from "../search/advice";

/** 新建记录的写法提醒（含正文分节），挂在回执上：prepare 时还没有正文，这里补上。 */
function adviceFor(resolved: ResolvedRequest): { advice?: Record<string, string[]> } {
  const entries = resolved.ops.flatMap((op): Array<[string, string[]]> => {
    if (op.op !== "create") return [];
    const advice = writingAdvice({ title: op.title, purpose: op.purpose, key_points: op.keyPoints.map((keyPoint) => keyPoint.text), detail: op.detail });
    return advice.length === 0 ? [] : [[op.recordId, advice]];
  });
  return entries.length === 0 ? {} : { advice: Object.fromEntries(entries) };
}

export function commit(ctx: OpContext, raw: unknown): CommitResult {
  const { library } = ctx;
  const callId = library.nextCallId();
  const recordCall = (ok: boolean, code: string | null, questionId: string | null, fingerprint: string | null): void =>
    library.ledger.recordCall({ call_id: callId, at: ctx.at, entry: ctx.entry, op: "commit", ok, code, question_id: questionId, fingerprint, attempts: 1 });
  const reject = (errors: readonly ErrorDetail[]): CommitResult => {
    recordCall(false, errors[0]?.code ?? null, null, null);
    return { ok: false, errors, questions: [] };
  };

  const parsed = CommitRequestSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return reject([errorDetail("FORMAT_INVALID", issue?.path.join(".") || "request", { detail: issue?.message ?? "结构不对" })]);
  }
  const request: CommitRequest = parsed.data;
  const opsFingerprint = requestFingerprint({ sources: request.sources, ops: request.ops });
  const fullFingerprint = requestFingerprint({ sources: request.sources, ops: request.ops, answers: request.answers });
  const requestId = request.request_id ?? `req_${opsFingerprint.slice(0, 16)}`;

  // 复核会话里不给重放旧回执：B12 要先说“这里不能直接写”
  const cached = ctx.reviewSession ? null : library.ledger.findResponse(requestId);
  if (cached !== null) {
    if (cached.fingerprint === fullFingerprint) return JSON.parse(cached.result) as CommitResult;
    return reject([errorDetail("IDEMPOTENCY_CONFLICT", "request_id")]);
  }

  const tokenReads = library.tokenReads(request.token);
  if (tokenReads === null) return reject([errorDetail("NOT_READ", "token", { detail: "令牌不认识（可能是服务重启过）" })]);

  let resolved: ResolvedRequest;
  try {
    resolved = resolveRequest(request, { actor: ctx.actor, at: ctx.at, allocateRecordId: () => library.nextRecordId(), allocateRelationId: () => library.nextRelationId() });
  } catch (caught) {
    return reject([errorDetail("FORMAT_INVALID", "request", { detail: caught instanceof Error ? caught.message : "展开失败" })]);
  }

  const checks = new CheckContext(library.state, library.ledger, resolved, {
    tokenReads: new Map(tokenReads.map((read) => [read.record_id, read.semantic_version])),
    actor: ctx.actor,
    answers: request.answers,
    reviewSession: ctx.reviewSession ?? null,
  });
  const result = runRules(checks);

  if (result.questions.length > 0) {
    // 问人：问题落库，响应不缓存（等你回答后重交）。同一个问题还没回答的，沿用原来的编号
    const questions = library.atomically((): Question[] => {
      const asked = result.questions.map((draft) => {
        const open = library.ledger.findOpenQuestion(draft.code, draft.ask);
        if (open !== null) return { id: open, code: draft.code, ask: draft.ask };
        const id = library.nextQuestionId();
        library.ledger.createQuestion({ id, code: draft.code, ask: draft.ask, fingerprint: opsFingerprint, at: `ops[${draft.opIndex}]`, createdSeq: library.state.seq });
        return { id, code: draft.code, ask: draft.ask };
      });
      recordCall(false, asked[0]?.code ?? null, asked[0]?.id ?? null, opsFingerprint);
      return asked;
    });
    return { ok: false, errors: result.errors, questions };
  }
  if (result.errors.length > 0) return reject(result.errors);

  const events = eventsFromPlans(resolved, { actor: ctx.actor, at: ctx.at, callId }, result.skipped, result.answersByOp, new Set(library.state.sources.keys()));
  const changed = changedRecords(resolved, result.skipped);
  const receipt: CommitResult = {
    ok: true,
    created: Object.fromEntries(resolved.createdByTemp),
    changed,
    warnings: result.warnings,
    related: relatedRecords(library.state, resolved, new Set(changed)),
    ...adviceFor(resolved),
  };
  const reads = checks.readKeys();
  const writes = events.map((event) => writeKeys(library.state, event)); // 必须在套用之前算（要看旧内容）
  library.write(events, {
    extra: (stored) => {
      stored.forEach((event, index) => library.ledger.saveRwset(event.seq, reads, writes[index] ?? []));
      for (const questionId of Object.keys(request.answers)) library.ledger.markQuestionAnswered(questionId);
      library.ledger.saveResponse(requestId, fullFingerprint, receipt, stored.at(-1)?.seq ?? library.state.seq);
      recordCall(true, null, null, opsFingerprint);
    },
  });
  return receipt;
}

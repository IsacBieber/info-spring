/**
 * 提交流水线（实现方案第 5 节；规则总表 B/C/D 组）。
 *
 * 顺序：结构校验（zod）→ 展开临时名 → B 组（前一步不过就停）→ C 组 + D 组（一次报全）
 *      → 事件写入（与调用记录、幂等响应、问题同一事务）→ 回执。
 */
import { CommitRequestSchema } from "../../../shared/schema/requests";
import type { CommitRequest, CommitResult, ErrorDetail, Question } from "../../../shared/schema/requests";
import { eventIdForSeq } from "../../../shared/schema/events";
import type { NewEvent, RevisedValue } from "../../../shared/schema/events";
import { requestFingerprint } from "../../../shared/text";
import type { Store } from "../store/store";
import { runChecks, type QuestionDraft } from "./checks";
import { resolveRequest, type PlannedOp, type ResolvedRequest } from "./resolve";

export interface CommitOptions {
  /** 入口：mcp / cli / web（调用记录用）。 */
  readonly entry: string;
  /** 执行者：`user` 或 `agent:<模型名>`。 */
  readonly actor: string;
  readonly at: string;
}

function formatInvalid(at: string, detail: string): ErrorDetail {
  return {
    code: "FORMAT_INVALID",
    at,
    reason: "结构不对或缺必填项（附具体位置）",
    next: "按返回里“正确的样子”补齐，再交",
    detail,
  };
}

function failure(errors: readonly ErrorDetail[], questions: readonly Question[] = []): CommitResult {
  return { ok: false, errors, questions };
}

/** 把检查草稿变成正式问题（分配编号）。 */
function materializeQuestions(
  store: Store,
  drafts: readonly QuestionDraft[],
  fingerprint: string,
  seq: number,
): Question[] {
  return drafts.map((draft) => {
    const id = store.createQuestion({
      code: draft.code,
      ask: draft.ask,
      fingerprint,
      at: draft.at,
      created_seq: seq,
    });
    return { id, code: draft.code, ask: draft.ask };
  });
}

/** 把（未被跳过的）op 变成事件。 */
function eventsFromPlans(
  resolved: ResolvedRequest,
  store: Store,
  options: CommitOptions,
  skipped: ReadonlySet<number>,
  answersByOp: ReadonlyMap<number, string>,
): { events: NewEvent[]; changed: string[] } {
  const events: NewEvent[] = [];
  const base = { actor: options.actor, at: options.at };

  for (const source of resolved.sourcePlans) {
    const exists = store.readSources().some((row) => row.source_id === source.id);
    if (exists) continue; // A2：同一段文字只存一份
    events.push({
      type: "source_captured",
      ...base,
      payload: {
        source_id: source.id,
        kind: source.kind as "会话" | "文件" | "网址" | "手动",
        locator: source.locator,
        text: source.text,
        previous_source_id: source.previous_source_id,
      },
    });
  }

  const changed = new Set<string>();
  resolved.ops.forEach((op, index) => {
    if (skipped.has(index)) return;
    const answer = answersByOp.get(index);
    const withAnswer = answer === undefined ? {} : { answer };
    switch (op.op) {
      case "create": {
        changed.add(op.recordId);
        events.push({
          type: "record_created",
          ...base,
          payload: {
            record_id: op.recordId,
            title: op.title,
            purpose: op.purpose,
            key_points: op.keyPoints.map((keyPoint) => ({
              kp_id: keyPoint.kp_id,
              text: keyPoint.text,
              ...(keyPoint.cite === undefined ? {} : { cite: keyPoint.cite }),
            })),
            detail: op.detail,
            parent_id: op.parentId,
            source_ids: op.sourceIds,
            ...(op.rootState === null
              ? {}
              : {
                  root_state: {
                    goal: op.rootState.goal,
                    progress: op.rootState.progress,
                    basis: op.rootState.basis,
                  },
                }),
            ...withAnswer,
          },
        });
        break;
      }
      case "revise": {
        changed.add(op.recordId);
        events.push({
          type: "content_revised",
          ...base,
          payload: { record_id: op.recordId, aspect: op.aspect, value: op.value as RevisedValue, ...withAnswer },
        });
        break;
      }
      case "move": {
        changed.add(op.recordId);
        events.push({
          type: "record_moved",
          ...base,
          payload: { record_id: op.recordId, new_parent_id: op.newParentId, ...withAnswer },
        });
        break;
      }
      case "supersede": {
        changed.add(op.oldId);
        changed.add(op.newId);
        events.push({
          type: "record_superseded",
          ...base,
          payload: { old_id: op.oldId, new_id: op.newId, children: op.children, ...withAnswer },
        });
        for (const child of op.children) {
          if (child.to !== "new") continue;
          events.push({
            type: "record_moved",
            ...base,
            payload: { record_id: child.child_id, new_parent_id: op.newId, ...withAnswer },
          });
        }
        break;
      }
      case "relate": {
        changed.add(op.from);
        changed.add(op.to);
        events.push({
          type: "relation_added",
          ...base,
          payload: {
            relation_id: op.relationId,
            type: op.type,
            from: op.from,
            to: op.to,
            reason: op.reason,
            ...(op.cite === null ? {} : { cite: op.cite }),
            ...withAnswer,
          },
        });
        break;
      }
      case "unrelate": {
        events.push({
          type: "relation_withdrawn",
          ...base,
          payload: { relation_id: op.relationId, reason: op.reason },
        });
        break;
      }
      case "mark_decision": {
        changed.add(op.recordId);
        if (op.marked) {
          events.push({ type: "decision_marked", ...base, payload: { record_id: op.recordId } });
        } else {
          events.push({
            type: "decision_unmarked",
            ...base,
            payload: { record_id: op.recordId, ...withAnswer },
          });
        }
        break;
      }
      case "update_root_state": {
        changed.add(op.recordId);
        events.push({
          type: "root_state_updated",
          ...base,
          payload: {
            record_id: op.recordId,
            goal: op.goal,
            progress: op.progress,
            basis: op.basis,
            ...withAnswer,
          },
        });
        break;
      }
      default: {
        const exhaustive: never = op;
        throw new Error(`不认识的 op：${JSON.stringify(exhaustive)}`);
      }
    }
  });
  return { events, changed: [...changed] };
}

/** 提交一次写入。返回回执或错误/问题；整批要么全写要么全不写。 */
export function commit(store: Store, rawRequest: unknown, options: CommitOptions): CommitResult {
  const callId = store.nextCallId();
  const fail = (errors: readonly ErrorDetail[], questions: readonly Question[] = []): CommitResult => {
    store.recordCall({
      call_id: callId,
      at: options.at,
      entry: options.entry,
      op: "commit",
      ok: false,
      code: errors[0]?.code ?? null,
      question_id: questions[0]?.id ?? null,
      fingerprint: null,
      attempts: 1,
    });
    return failure(errors, questions);
  };

  // 结构校验（B1）：只有格式本身坏了才提前停。
  const parsed = CommitRequestSchema.safeParse(rawRequest);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const at = issue === undefined ? "request" : issue.path.join(".");
    return fail([formatInvalid(at, issue?.message ?? "结构不对")]);
  }
  const request: CommitRequest = parsed.data;

  // 指纹：ops 指纹用于问人的 D7 与默认请求编号；完整指纹（含 answers）用于幂等比较。
  const opsFingerprint = requestFingerprint({ sources: request.sources, ops: request.ops });
  const fullFingerprint = requestFingerprint({
    sources: request.sources,
    ops: request.ops,
    answers: request.answers,
  });
  const requestId = request.request_id ?? `req_${opsFingerprint.slice(0, 16)}`;

  const cached = store.findResponse(requestId);
  if (cached !== null) {
    if (cached.fingerprint === fullFingerprint) return JSON.parse(cached.result) as CommitResult;
    return fail([
      {
        code: "IDEMPOTENCY_CONFLICT",
        at: "request_id",
        reason: "同一请求编号交了不同内容",
        next: "不要手填请求编号，留空让程序算",
      },
    ]);
  }

  // 读取令牌（B4/B5 的输入）。
  const tokenRecords = store.tokenReads(request.token);
  if (tokenRecords === null) {
    return fail([
      {
        code: "NOT_READ",
        at: "token",
        reason: "要改、要挂、要关联的记录没读过",
        next: "用 `read` 读这些记录（挂载位置从 `prepare` 的候选里选），再交",
      },
    ]);
  }
  const tokenReads = new Map(tokenRecords.map((read) => [read.record_id, read.semantic_version]));

  let resolved: ResolvedRequest;
  try {
    resolved = resolveRequest(request, {
      actor: options.actor,
      at: options.at,
      allocateRecordId: () => store.nextRecordId(),
      allocateRelationId: () => store.nextRelationId(),
    });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "展开失败";
    return fail([formatInvalid("request", message)]);
  }

  const checks = runChecks({
    request: resolved,
    store,
    tokenReads,
    fingerprint: opsFingerprint,
    answers: request.answers,
    at: options.at,
  });

  if (checks.errors.length > 0 || checks.questions.length > 0) {
    if (checks.questions.length > 0) {
      // 问人：问题落库（同一个事务里顺便记调用记录），响应不缓存（等用户回答后重交）。
      const currentSeq = store.eventCount();
      let questions: Question[] = [];
      store.appendEvents([], {
        extraWrites: () => {
          questions = materializeQuestions(store, checks.questions, opsFingerprint, currentSeq);
          store.recordCall({
            call_id: callId,
            at: options.at,
            entry: options.entry,
            op: "commit",
            ok: false,
            code: checks.questions[0]?.code ?? checks.errors[0]?.code ?? null,
            question_id: questions[0]?.id ?? null,
            fingerprint: opsFingerprint,
            attempts: 1,
          });
        },
      });
      return failure(checks.errors, questions);
    }
    return fail(checks.errors);
  }

  const skipped = new Set(checks.skippedOpIndexes);
  const { events, changed } = eventsFromPlans(resolved, store, options, skipped, checks.answersByOp);
  const created = Object.fromEntries(resolved.createdByTemp) as Record<string, string>;

  const receipt: CommitResult = { ok: true, created, changed, warnings: checks.warnings };
  store.appendEvents(events, {
    extraWrites: () => {
      for (const questionId of Object.keys(request.answers)) store.markQuestionAnswered(questionId);
      const lastSeq = store.eventCount();
      const firstSeq = lastSeq - events.length + 1;
      const readIds = [...tokenRecords.map((read) => read.record_id)];
      events.forEach((event, index) => {
        const payload = event.payload as unknown as Record<string, unknown>;
        const writes = new Set<string>();
        for (const key of ["record_id", "old_id", "new_id", "from", "to", "parent_id", "new_parent_id"]) {
          const value = payload[key];
          if (typeof value === "string") writes.add(value);
        }
        const children = payload["children"];
        if (Array.isArray(children)) {
          for (const child of children) {
            if (typeof child === "object" && child !== null && typeof (child as { child_id?: unknown }).child_id === "string") {
              writes.add(String((child as { child_id: string }).child_id));
            }
          }
        }
        store.saveRwset(firstSeq + index, readIds, [...writes]);
      });
      store.saveResponse(requestId, fullFingerprint, receipt, lastSeq);
      store.recordCall({
        call_id: callId,
        at: options.at,
        entry: options.entry,
        op: "commit",
        ok: true,
        code: null,
        question_id: null,
        fingerprint: opsFingerprint,
        attempts: 1,
      });
    },
  });
  return receipt;
}


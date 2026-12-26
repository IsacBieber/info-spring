/** 操作名 → 实现。参数格式见 schemas.ts（MCP 工具用同一份）。 */
import { TOOL_INPUTS } from "./schemas";
import type { OpHandler } from "./dispatch";
import { createFolder, createNote, deleteFolder, moveFolder, moveNote, renameFolder, saveNote, trashNote } from "../ops/notes";
import { note, outline, path, prepare, read, relatedToNote, search, trees } from "../ops/read";
import { history, snapshot, sourceById, sources } from "../ops/web";
import { acceptGroup, acceptLossless, comments, decide, decisionOf, queue, timeline, undo, type DecideOptions } from "../ops/queue";
import { isOpen, loadQueue } from "../ops/proposals";
import { finish, go, next, pause, start, status, submit } from "../ops/review";
import { commit } from "../ops/write";
import { errorDetail } from "../rules/registry";
import type { ReviewGoal } from "../../../shared/schema/events";

/** 按 MCP 工具的参数格式解析（结构不对就抛错，dispatch 报 INTERNAL 前先由各操作自己的 zod 报 FORMAT_INVALID）。 */
function parse<T>(tool: string, input: Record<string, unknown>): T {
  const schema = TOOL_INPUTS[tool];
  return (schema === undefined ? input : schema.parse(input)) as T;
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");

export const readOps: Readonly<Record<string, OpHandler>> = {
  trees: (ctx) => trees(ctx),
  outline: (ctx, input) => {
    const parsed = parse<{ root: string; depth?: number; full?: boolean; from?: number; max_chars?: number }>("outline", input);
    if (parsed.full === true) {
      return path(ctx, {
        root: parsed.root,
        ...(parsed.from === undefined ? {} : { from: parsed.from }),
        ...(parsed.max_chars === undefined ? {} : { max_chars: parsed.max_chars }),
      });
    }
    return outline(ctx, {
      root: parsed.root,
      ...(parsed.depth === undefined ? {} : { depth: parsed.depth }),
    });
  },
  path: (ctx, input) => path(ctx, parse("path", input)),
  read: (ctx, input) => {
    const parsed = parse<{ ids: readonly string[]; level?: "要点" | "全文"; include_sources?: boolean; context?: boolean; run_id?: string }>("read", input);
    if (parsed.context === true) {
      if (parsed.ids.length !== 1) {
        return { ok: false, errors: [{ code: "FORMAT_INVALID", at: "ids", reason: "传 context=true 时 ids 只写一条记录编号", next: "把 ids 改成只含一条记录编号，再交一次" }] };
      }
      return go(ctx, parsed.ids[0]!, parsed.run_id ?? ctx.reviewSession ?? "");
    }
    return read(ctx, {
      ids: parsed.ids,
      ...(parsed.level === undefined ? {} : { level: parsed.level }),
      ...(parsed.include_sources === undefined ? {} : { include_sources: parsed.include_sources }),
    });
  },
  search: (ctx, input) => search(ctx, parse("search", input)),
  prepare: (ctx, input) => prepare(ctx, parse("prepare", input)),
  note: (ctx, input) => note(ctx, parse("note", input)),
  /** Agent 看的队列：还没处理的高风险改动、最近自动生效的改动和用户留下的意见。 */
  queue: (ctx) => {
    const all = queue(ctx);
    return {
      proposals: all.filter((view) => isOpen(view.status)),
      auto_applied: all.filter((view) => view.autoApplied && view.status === "已接受"),
      comments: comments(ctx),
    };
  },
  /** 评审页与 inbox 看的：全部改动（含决定与已处理的）和复核时间线。 */
  review_queue: (ctx) => {
    const loaded = loadQueue(ctx.library.state);
    const all = queue(ctx, loaded);
    return {
      proposals: all.map((view) => ({ ...view, decided: decisionOf(loaded, view.proposal_id) })),
      timeline: timeline(ctx, loaded, all),
    };
  },
  timeline: (ctx) => ({ rows: timeline(ctx) }),
  /** 网页：全库当前样子、一条记录的历史、一条记录引用的原文。 */
  snapshot: (ctx) => snapshot(ctx),
  history: (ctx, input) => history(ctx, { id: str(input["id"]) }),
  source: (ctx, input) => sourceById(ctx, str(input["id"])),
  note_related: (ctx, input) => relatedToNote(ctx, str(input["note_id"])),
  sources: (ctx, input) => sources(ctx, { id: str(input["id"]) }),
};

export const agentOps: Readonly<Record<string, OpHandler>> = {
  commit: (ctx, input) => commit(ctx, input),
  review: (ctx, input) => {
    const action = str(input["action"]);
    const resolvedRunId = str(input["run_id"]) || ctx.reviewSession || ctx.library.ledger.activeRun()?.run_id || "";
    switch (action) {
      case "start": {
        const scope = Array.isArray(input["scope"]) ? (input["scope"] as string[]) : "全库";
        const goals = Array.isArray(input["goals"]) ? (input["goals"] as ReviewGoal[]) : undefined;
        const started = start(ctx, scope, goals);
        const all = queue(ctx);
        return {
          ...started,
          pending: all.filter((view) => isOpen(view.status)),
          auto_applied: all.filter((view) => view.autoApplied && view.status === "已接受"),
          comments: comments(ctx),
        };
      }
      case "next": {
        if (resolvedRunId.length === 0) {
          return { ok: false, errors: [errorDetail("FORMAT_INVALID", "run_id", { detail: "缺少 run_id，且当前没有进行中的复核" })] };
        }
        return next(ctx, resolvedRunId, Number(input["budget"] ?? 20_000));
      }
      case "submit": {
        const { action: _action, budget, ...rest } = input;
        const request = resolvedRunId.length > 0 && rest["run_id"] === undefined ? { ...rest, run_id: resolvedRunId } : rest;
        return submit(ctx, request, Number(budget ?? 20_000));
      }
      case "status": {
        if (resolvedRunId.length === 0) {
          return { ok: false, errors: [errorDetail("FORMAT_INVALID", "run_id", { detail: "缺少 run_id，且当前没有进行中的复核" })] };
        }
        return status(ctx, resolvedRunId);
      }
      case "finish": {
        if (resolvedRunId.length === 0) {
          return { ok: false, errors: [errorDetail("FORMAT_INVALID", "run_id", { detail: "缺少 run_id，且当前没有进行中的复核" })] };
        }
        return finish(ctx, resolvedRunId);
      }
      case "pause": {
        const runId = ctx.reviewSession ?? resolvedRunId;
        if (runId.length === 0) {
          return { ok: false, errors: [{ code: "FORMAT_INVALID", at: "review", reason: "当前没有进行中的复核", next: '先调 review（action="start"）' }] };
        }
        return pause(ctx, runId);
      }
      default:
        return { ok: false, errors: [errorDetail("FORMAT_INVALID", "action", { detail: "action 必须是 start/next/submit/status/finish/pause 之一" })] };
    }
  },
  review_start: (ctx, input) => {
    const scope = Array.isArray(input["scope"]) ? (input["scope"] as string[]) : "全库";
    const goals = Array.isArray(input["goals"]) ? (input["goals"] as ReviewGoal[]) : undefined;
    const started = start(ctx, scope, goals);
    // F9：新一轮开始时，先交出队列里待处理的改动和你留过的意见
    return { ...started, pending: queue(ctx).filter((view) => isOpen(view.status)), comments: comments(ctx) };
  },
  review_next: (ctx, input) => next(ctx, str(input["run_id"]), Number(input["budget"] ?? 20_000)),
  review_go: (ctx, input) => go(ctx, str(input["record_id"]), str(input["run_id"])),
  review_submit: (ctx, input) => {
    const { budget, ...request } = input;
    return submit(ctx, request, Number(budget ?? 20_000));
  },
  review_status: (ctx, input) => status(ctx, str(input["run_id"])),
  review_finish: (ctx, input) => finish(ctx, str(input["run_id"])),
  /** 暂停本轮：退出复核会话，进度保留；下次 review_start 接着没查的继续。 */
  review_pause: (ctx) => {
    if (!ctx.reviewSession) return { ok: false, errors: [{ code: "FORMAT_INVALID", at: "review_pause", reason: "当前没有进行中的复核", next: "先 review_start" }] };
    return pause(ctx, ctx.reviewSession);
  },
};

export const userOps: Readonly<Record<string, OpHandler>> = {
  decide: (ctx, input) => decide(ctx, str(input["proposal_id"]), input["decision"] as "接受" | "拒绝" | "修改后接受" | "二选一", (input["options"] as DecideOptions | undefined) ?? {}),
  accept_group: (ctx, input) => acceptGroup(ctx, str(input["group"]), input["proposal_ids"]),
  accept_lossless: (ctx, input) => acceptLossless(ctx, str(input["group"]), input["proposal_ids"]),
  undo: (ctx, input) => undo(ctx, str(input["decision_id"]), input["confirm"] as number[] | undefined),
  /** 网页按钮：结束某一轮复核（没查完也允许；进度保留，下次接着查）。 */
  review_end: (ctx, input) => pause(ctx, str(input["run_id"])),
  folder_create: (ctx, input) => createFolder(ctx, { name: str(input["name"]), parentId: typeof input["parent_id"] === "string" ? input["parent_id"] : null }),
  folder_rename: (ctx, input) => renameFolder(ctx, str(input["folder_id"]), str(input["name"])),
  folder_delete: (ctx, input) => deleteFolder(ctx, str(input["folder_id"])),
  folder_move: (ctx, input) => moveFolder(ctx, str(input["folder_id"]), typeof input["parent_id"] === "string" ? input["parent_id"] : null),
  note_create: (ctx, input) => createNote(ctx, {
    folderId: str(input["folder_id"]), title: str(input["title"]), requestId: input["request_id"],
    ...(Array.isArray(input["blocks"]) ? { blocks: input["blocks"] } : {}),
  }),
  note_save: (ctx, input) => {
    const reply = saveNote(ctx, {
      noteId: str(input["note_id"]), baseRev: Number(input["base_rev"] ?? -1), requestId: input["request_id"],
      blocks: Array.isArray(input["blocks"]) ? input["blocks"] : [],
      ...(typeof input["title"] === "string" ? { title: input["title"] } : {}),
    });
    // 仅回显当前发送序号。它不是写入内容，不入库，也不影响幂等判断。
    return Number.isSafeInteger(input["attempt"]) ? { ...reply, attempt: input["attempt"] } : reply;
  },
  note_move: (ctx, input) => moveNote(ctx, str(input["note_id"]), str(input["folder_id"])),
  note_trash: (ctx, input) => trashNote(ctx, str(input["note_id"]), input["restore"] !== true),
  setting_get: (ctx, input) => ({ value: ctx.library.ledger.getSetting(str(input["key"])) }),
  setting_set: (ctx, input) => {
    ctx.library.ledger.setSetting(str(input["key"]), str(input["value"]));
    return { ok: true };
  },
};

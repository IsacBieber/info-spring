/**
 * 网页用的读操作（前端页面说明；评审页对接第 4 节）。网页一次取全库的“当前样子”，
 * 收到推送（/api/events）再整份重取：个人知识库的规模下这样最简单，前端不用自己维护增量。
 */
import { ERRORS, isErrorCode } from "../../../shared/schema/errors";
import { isRoot, type RecordState } from "../engine/state";
import { actorName, type OpContext } from "./context";
import { loadQueue } from "./proposals";
import { decisionOf, queue, timeline, type ProposalView, type TimelineRow } from "./queue";
import { trustOf, type Trust } from "./read";

export interface WebRecord {
  readonly id: string;
  readonly parent: string | null;
  readonly root: boolean;
  readonly title: string;
  readonly purpose: string;
  readonly goal: string | null;
  readonly progress: string | null;
  readonly key_points: ReadonlyArray<{ kp_id: string; text: string; cite: { source_id: string; quote: string } | null }>;
  readonly detail: string;
  readonly trust: Trust;
  readonly decision: boolean;
  readonly superseded_by: string | null;
  readonly updated_at: string;
}

export interface WebNote {
  readonly id: string;
  readonly title: string;
  readonly folder_id: string;
  readonly blocks: unknown[];
  readonly rev: number;
  readonly saved_at: string;
  readonly updated_at: string;
}

export interface ArchiveEntry {
  readonly call_id: string;
  readonly ok: boolean;
  /** 写进去了 / 程序先问你（没被拒，等你点头）/ 被规则拒了。 */
  readonly status: "written" | "asked" | "rejected";
  /** 问你的那句话；answered 表示你已经答过（之后重交的那次另有一条记录）。 */
  readonly question: { readonly ask: string; readonly answered: boolean } | null;
  readonly at: string;
  /** 成功：这次写入新建或改到的记录标题；失败：被拒的原因。 */
  readonly titles: string[];
  readonly reason: string | null;
  readonly attempts: number;
}

export interface WebSnapshot {
  readonly seq: number;
  readonly records: WebRecord[];
  readonly relations: Array<{ id: string; type: string; from: string; to: string }>;
  readonly folders: Array<{ id: string; name: string; parent: string | null }>;
  readonly notes: WebNote[];
  readonly review: { proposals: Array<ProposalView & { decided: ReturnType<typeof decisionOf> }>; timeline: TimelineRow[] };
  readonly archive: ArchiveEntry[];
}

const ARCHIVE_SIZE = 10;

export function snapshot(ctx: OpContext): WebSnapshot {
  const { library } = ctx;
  const state = library.state;
  const records = [...state.records.values()];
  const noteTimes = library.ledger.lastNoteTimes();
  const times = library.ledger.timesOf(records.map((record) => record.lastSeq));
  const loaded = loadQueue(state);
  const proposals = queue(ctx, loaded);
  return {
    seq: state.seq,
    records: records.map((record) => webRecord(record, times.get(record.lastSeq) ?? "")),
    relations: [...state.relations.values()].map((relation) => ({ id: relation.id, type: relation.type, from: relation.from, to: relation.to })),
    folders: [...state.folders.values()].map((folder) => ({ id: folder.id, name: folder.name, parent: folder.parent })),
    notes: [...state.notes.values()]
      .filter((note) => !note.trashed)
      .map((note) => ({ id: note.id, title: note.title, folder_id: note.folder, blocks: note.blocks, rev: note.rev, saved_at: note.savedAt ?? "", updated_at: noteTimes.get(note.id) ?? "" }))
      .sort((left, right) => (left.updated_at < right.updated_at ? 1 : left.updated_at > right.updated_at ? -1 : 0)),
    review: { proposals: proposals.map((view) => ({ ...view, decided: decisionOf(loaded, view.proposal_id) })), timeline: timeline(ctx, loaded, proposals) },
    archive: archive(ctx),
  };
}

function webRecord(record: RecordState, updatedAt: string): WebRecord {
  return {
    id: record.id,
    parent: record.parent,
    root: isRoot(record),
    title: record.title,
    purpose: record.purpose,
    goal: record.goal,
    progress: record.progress,
    key_points: record.keyPoints.map((keyPoint) => ({ kp_id: keyPoint.kp_id, text: keyPoint.text, cite: keyPoint.cite ?? null })),
    detail: record.detail,
    trust: trustOf(record),
    decision: record.marked,
    superseded_by: record.supersededBy,
    updated_at: updatedAt,
  };
}

/** 首页“最近归档”：最近几次 commit。写进去的列出写到的记录；先问你的给出问的那句话；被拒的给原因。 */
function archive(ctx: OpContext): ArchiveEntry[] {
  const { library } = ctx;
  const calls = library.ledger.recentCommits(ARCHIVE_SIZE);
  const touched = library.ledger.recordsWrittenBy(calls.filter((call) => call.ok).map((call) => call.call_id));
  return calls.map((call) => {
    const question = call.question_id === null ? null : library.ledger.findQuestion(call.question_id);
    return {
      call_id: call.call_id,
      ok: call.ok,
      status: call.ok ? "written" : question !== null ? "asked" : "rejected",
      // 问题文字末尾的“（ops[0]）”是给 Agent 定位用的，网页上不要
      question: question === null ? null : { ask: question.ask.replace(/（ops\[\d+\]）$/u, ""), answered: question.answered === 1 },
      at: call.at,
      titles: (touched.get(call.call_id) ?? []).map((id) => library.state.records.get(id)?.title ?? id),
      reason: call.ok || question !== null ? null : call.code !== null && isErrorCode(call.code) ? ERRORS[call.code].reason : call.code,
      attempts: call.attempts,
    };
  });
}

// ---- 一条记录的历史 ------------------------------------------------------------

export interface HistoryEntry {
  readonly seq: number;
  readonly at: string;
  readonly what: string;
  readonly by: string;
  readonly note: string | null;
}

const ASPECTS: Readonly<Record<string, string>> = { title: "标题", purpose: "这是在做什么", detail: "详细内容", goal: "目标", progress: "进展" };

function aspectName(aspect: string): string {
  if (aspect.startsWith("key:")) return "一条关键结论";
  if (aspect === "key_add") return "关键结论（新增）";
  return ASPECTS[aspect] ?? aspect;
}

function byName(actor: string): string {
  return actorName(actor);
}

/** 这条记录经历过的事件（新的在前）。作废的不算。 */
export function history(ctx: OpContext, input: { id: string }): { entries: HistoryEntry[] } {
  const { library } = ctx;
  const id = input.id;
  const title = (other: unknown): string => library.state.records.get(String(other ?? ""))?.title ?? String(other ?? "");
  const decisions = loadQueue(library.state).decisions;
  const entries: HistoryEntry[] = [];
  for (const event of library.ledger.eventsMentioning(id)) {
    const payload = event.payload;
    const via = event.via === null ? null : decisions.get(event.via)?.auto === true ? "复核低风险自动生效" : "评审时接受的改动";
    let what: string | null = null;
    let note: string | null = via;
    switch (event.type) {
      case "record_created":
        if (payload["record_id"] === id) what = "新建";
        break;
      case "content_revised":
        if (payload["record_id"] === id) what = `修改${aspectName(String(payload["aspect"] ?? ""))}`;
        break;
      case "root_state_updated":
        if (payload["record_id"] === id) what = "更新现状";
        break;
      case "record_moved":
        if (payload["record_id"] === id) {
          what = "移动";
          note = payload["new_parent_id"] === null ? "移出了树" : `移到“${title(payload["new_parent_id"])}”下`;
        }
        break;
      case "record_superseded":
        if (payload["old_id"] === id) (what = "被取代"), (note = `由“${title(payload["new_id"])}”取代`);
        if (payload["new_id"] === id) (what = "取代旧记录"), (note = `取代“${title(payload["old_id"])}”`);
        break;
      case "relation_added":
        if (payload["from"] === id || payload["to"] === id) {
          what = `加了“${String(payload["type"] ?? "")}”关系`;
          note = `与“${title(payload["from"] === id ? payload["to"] : payload["from"])}”`;
        }
        break;
      case "decision_marked":
        if (payload["record_id"] === id) what = "标为你的决定";
        break;
      case "decision_unmarked":
        if (payload["record_id"] === id) what = "取消“你的决定”";
        break;
      case "judgment_recorded":
        if (payload["record_id"] === id) (what = `复核：${String(payload["verdict"] ?? "")}`), (note = typeof payload["reason"] === "string" ? payload["reason"] : null);
        break;
      default:
        break;
    }
    if (what !== null) entries.push({ seq: event.seq, at: event.at, what, by: byName(event.actor), note });
  }
  return { entries: entries.reverse() };
}

/** 网页“原始记录”页：这条记录引用的原文全文。 */
/** 原文可能还没有任何引用者，搜索命中时可以直接阅读。 */
export function sourceById(ctx: OpContext, id: string) {
  const source = ctx.library.state.sources.get(id);
  if (!source) return { ok: false, error: { code: "NOT_FOUND", reason: "找不到这份原文" } };
  return { id, kind: source.kind, locator: source.locator, text: source.text };
}

export function sources(ctx: OpContext, input: { id: string }): { sources: Array<{ source_id: string; kind: string; locator: string; text: string }> } {
  const record = ctx.library.state.records.get(input.id);
  const ids = [...new Set((record?.keyPoints ?? []).flatMap((keyPoint) => (keyPoint.cite === undefined ? [] : [keyPoint.cite.source_id])))];
  return {
    sources: ids.flatMap((sourceId) => {
      const source = ctx.library.state.sources.get(sourceId);
      return source === undefined ? [] : [{ source_id: sourceId, kind: source.kind, locator: source.locator, text: source.text }];
    }),
  };
}

/**
 * 本机终端交互式审批收件箱：`spring inbox`。
 *
 * - 只在交互式终端（TTY）允许审批和撤回，经 /api/op（user 权限）写入；
 * - 非 TTY（例如 Agent 在子进程管道里调）自动降级为只读清单，绝不替用户审批；
 * - 支持 `--list`（只读列表）、`--auto`（查看与按 G18 撤回自动生效的改动）、`--json`（只读 JSON）。
 */
import { createInterface } from "node:readline/promises";
import { diffChars, type DiffPart } from "../../../shared/diff";
import type { ProposalView, TimelineRow } from "../ops/queue";
import { callWebOp, callWebRead } from "./client";
import type { DispatchResult } from "./dispatch";

export interface InboxProposal extends ProposalView {
  readonly decided: { decision_id: string; decision: string; comment: string | null; auto: boolean } | null;
}

export interface InboxQueueData {
  readonly proposals: readonly InboxProposal[];
  readonly timeline: readonly TimelineRow[];
}

export interface InboxIO {
  readonly isTTY: boolean;
  readonly color: boolean;
  write(text: string): void;
  ask(prompt: string): Promise<string | null>;
}

export interface InboxApi {
  queue(): Promise<InboxQueueData>;
  op(name: string, input: Record<string, unknown>): Promise<DispatchResult & { result?: unknown }>;
}

export interface InboxOptions {
  readonly listOnly?: boolean;
  readonly autoMode?: boolean;
  readonly json?: boolean;
}

export function createServiceInboxApi(home: string): InboxApi {
  return {
    async queue() {
      const res = await callWebRead<InboxQueueData>(home, "/api/queue");
      if (!res.ok || res.result === undefined) {
        const msg = res.errors?.[0]?.reason ?? "读取评审队列失败";
        throw new Error(msg);
      }
      return res.result;
    },
    op(name, input) {
      return callWebOp(home, name, input);
    },
  };
}

export function createTerminalIO(): { io: InboxIO; close: () => void } {
  const isTTY = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const color = Boolean(process.stdout.isTTY && process.env["NO_COLOR"] === undefined);
  const rl = isTTY ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  return {
    io: {
      isTTY,
      color,
      write: (text) => {
        process.stdout.write(text);
      },
      async ask(prompt) {
        if (rl === null) return null;
        try {
          return await rl.question(prompt);
        } catch {
          return null;
        }
      },
    },
    close: () => {
      rl?.close();
    },
  };
}

function paint(color: boolean, code: string, text: string): string {
  return color ? `\x1b[${code}m${text}\x1b[0m` : text;
}

function formatDiffParts(parts: readonly DiffPart[], color: boolean): string {
  const out: string[] = [];
  for (const part of parts) {
    if (part.kind === "same") out.push(part.text);
    else if (part.kind === "del") out.push(paint(color, "31", `[-${part.text}-]`));
    else out.push(paint(color, "32", `[+${part.text}+]`));
  }
  return out.join("");
}

function renderCard(proposal: InboxProposal, readyCount: number, blockedCount: number, io: InboxIO): void {
  const c = io.color;
  const header = `[待处理 ${readyCount} 条${blockedCount > 0 ? `，另有 ${blockedCount} 条需先接受依赖` : ""}] ${proposal.group} · ${proposal.goal}`;
  io.write(`\n${paint(c, "1;36", header)}\n`);
  io.write(`目标：${proposal.target_title || proposal.target} (${proposal.target})  编号：${proposal.proposal_id}\n`);
  io.write(`说明：${proposal.summary}\n`);
  if (proposal.check !== null && proposal.check.findings.length > 0) {
    io.write(`${paint(c, "33", `差异：${proposal.check.findings.join("；")}`)}\n`);
  }
  if (proposal.check !== null && proposal.check.diff.length > 0) {
    io.write("对照：\n");
    for (const group of proposal.check.diff) {
      io.write(`  ${formatDiffParts(group, c)}\n`);
    }
  } else if (proposal.before !== null || proposal.after !== null) {
    const parts = diffChars(proposal.before ?? "", proposal.after ?? "");
    io.write(`对照：\n  ${formatDiffParts(parts, c)}\n`);
  }
  io.write(`理由：${proposal.reason}\n`);
  for (const cite of proposal.cites) {
    io.write(`引文（${cite.source_id}）：“${cite.quote}”\n`);
  }
}

function errorMessage(res: DispatchResult): string {
  const first = res.errors?.[0];
  return first === undefined ? "操作失败" : `${first.reason}（${first.code}）`;
}

function autoAppliedOf(proposals: readonly InboxProposal[]): InboxProposal[] {
  return proposals.filter((proposal) => proposal.decided?.auto === true && proposal.status === "已接受").slice().sort((a, b) => b.seq - a.seq);
}

function printReadOnlyList(data: InboxQueueData, io: InboxIO, nonTtyHint: boolean): void {
  const pending = data.proposals.filter((proposal) => proposal.status === "待处理" || proposal.status === "需先接受依赖");
  const autoApplied = autoAppliedOf(data.proposals);
  if (pending.length === 0) {
    io.write("当前没有待人工审批的高风险改动。\n");
  } else {
    io.write(`待人工审批（${pending.length} 条）：\n`);
    for (const item of pending) {
      const target = item.target_title || item.target;
      io.write(`- [${item.proposal_id}] (${item.group} · ${item.status}) ${target}：${item.summary}\n`);
    }
  }
  if (autoApplied.length > 0) {
    io.write(`\n最近低风险自动生效（共 ${autoApplied.length} 条，展示前 10 条）：\n`);
    for (const item of autoApplied.slice(0, 10)) {
      const target = item.target_title || item.target;
      io.write(`- [${item.proposal_id}] (${item.goal}) ${target}：${item.summary}\n`);
    }
  }
  if (nonTtyHint) {
    io.write("\n提示：当前不是交互式终端，仅展示只读清单；请在终端直接运行 `spring inbox` 审批，或用 `spring web` 打开网页。\n");
  }
}

async function handleUndo(api: InboxApi, io: InboxIO, decisionId: string, summary: string): Promise<void> {
  const res = await api.op("undo", { decision_id: decisionId });
  if (res.ok) {
    io.write(`✓ 已撤回：${summary}\n`);
    return;
  }
  const code = res.errors?.[0]?.code;
  const blocked = res.result as { closure?: Array<{ kind: string; text: string }>; closure_seqs?: number[] } | undefined;
  if (code === "UNDO_BLOCKED" && blocked?.closure !== undefined && blocked.closure_seqs !== undefined) {
    io.write(`撤回“${summary}”需要同时撤回：\n`);
    for (const item of blocked.closure) {
      io.write(`  · ${item.kind}：${item.text}\n`);
    }
    const answer = await io.ask("确认一起撤回？[y/N] ");
    if (answer !== null && /^(y|yes)$/iu.test(answer.trim())) {
      const confirmed = await api.op("undo", { decision_id: decisionId, confirm: blocked.closure_seqs });
      if (confirmed.ok) io.write(`✓ 已一并撤回：${summary}\n`);
      else io.write(`✗ ${errorMessage(confirmed)}\n`);
    } else {
      io.write("已取消撤回。\n");
    }
    return;
  }
  io.write(`✗ ${errorMessage(res)}\n`);
}

async function runAutoUndo(api: InboxApi, io: InboxIO): Promise<void> {
  for (;;) {
    const data = await api.queue();
    const list = autoAppliedOf(data.proposals).slice(0, 20);
    if (list.length === 0) {
      io.write("当前没有自动生效且可撤回的改动。\n");
      return;
    }
    io.write(`\n最近自动生效的改动（共 ${autoAppliedOf(data.proposals).length} 条）：\n`);
    list.forEach((item, index) => {
      const target = item.target_title || item.target;
      io.write(`  [${index + 1}] (${item.goal}) ${target}：${item.summary} [${item.proposal_id}]\n`);
    });
    const raw = await io.ask("输入要撤回的序号（回车或 q 返回）：");
    if (raw === null) return;
    const trimmed = raw.trim().toLowerCase();
    if (trimmed === "" || trimmed === "q") return;
    const index = Number(trimmed);
    const picked = Number.isInteger(index) && index >= 1 && index <= list.length ? list[index - 1] : undefined;
    if (picked?.decided === null || picked?.decided === undefined) {
      io.write("序号无效。\n");
      continue;
    }
    await handleUndo(api, io, picked.decided.decision_id, picked.summary);
  }
}

export async function runInbox(api: InboxApi, io: InboxIO, options: InboxOptions = {}): Promise<number> {
  const data = await api.queue();
  if (options.json === true) {
    const pending = data.proposals.filter((proposal) => proposal.status === "待处理" || proposal.status === "需先接受依赖");
    const auto_applied = autoAppliedOf(data.proposals);
    io.write(`${JSON.stringify({ ok: true, pending, auto_applied, timeline: data.timeline })}\n`);
    return 0;
  }
  if (options.listOnly === true || !io.isTTY) {
    printReadOnlyList(data, io, !io.isTTY && options.listOnly !== true);
    return 0;
  }
  if (options.autoMode === true) {
    await runAutoUndo(api, io);
    return 0;
  }

  const skipped = new Set<string>();
  for (;;) {
    const fresh = await api.queue();
    const blocked = fresh.proposals.filter((proposal) => proposal.status === "需先接受依赖");
    const ready = fresh.proposals.filter((proposal) => proposal.status === "待处理" && !skipped.has(proposal.proposal_id));
    const current = ready[0];
    if (current === undefined) {
      const autoCount = autoAppliedOf(fresh.proposals).length;
      if (skipped.size === 0 && blocked.length === 0) {
        io.write("待人工审批的高风险改动已全部处理完。\n");
      } else {
        io.write(`本轮已结束（跳过 ${skipped.size} 条，另有 ${blocked.length} 条需先接受依赖）。\n`);
      }
      if (autoCount > 0) {
        io.write(`另有 ${autoCount} 处低风险自动生效改动，可用 \`spring inbox --auto\` 查看或撤回。\n`);
      }
      return 0;
    }

    renderCard(current, ready.length, blocked.length, io);

    if (current.choice !== null) {
      const raw = await io.ask(`[1] 保留 ${current.choice.a}  [2] 保留 ${current.choice.b}  [3] 两条都对不矛盾  [s] 跳过  [q] 退出 > `);
      if (raw === null) return 0;
      const cmd = raw.trim().toLowerCase();
      if (cmd === "q") return 0;
      if (cmd === "s") {
        skipped.add(current.proposal_id);
        continue;
      }
      let res: DispatchResult | null = null;
      if (cmd === "1") res = await api.op("decide", { proposal_id: current.proposal_id, decision: "二选一", options: { keptRecord: current.choice.a } });
      else if (cmd === "2") res = await api.op("decide", { proposal_id: current.proposal_id, decision: "二选一", options: { keptRecord: current.choice.b } });
      else if (cmd === "3") res = await api.op("decide", { proposal_id: current.proposal_id, decision: "二选一", options: { notContradiction: true } });
      else {
        io.write("请输入 1 / 2 / 3 / s / q。\n");
        continue;
      }
      if (res.ok) io.write("✓ 已记录决定。\n");
      else io.write(`✗ ${errorMessage(res)}\n`);
      continue;
    }

    const canEdit = current.kind === "content_revised" && current.after !== null;
    const sameGroup = ready.filter((item) => item.group === current.group);
    const canAcceptGroup = current.group === "位置变动" && sameGroup.length > 1;
    const losslessCount = fresh.proposals.filter((item) => item.group === current.group && item.losslessBatch).length;
    const parts = ["[y] 接受", "[n] 拒绝"];
    if (canEdit) parts.push("[e] 修改后接受");
    if (canAcceptGroup) parts.push(`[a] 整组接受(${sameGroup.length})`);
    if (current.losslessBatch && losslessCount > 0) parts.push(`[l] 接受本组无损(${losslessCount})`);
    parts.push("[s] 跳过", "[u] 自动生效/撤回", "[q] 退出");

    const raw = await io.ask(`${parts.join("  ")} > `);
    if (raw === null) return 0;
    const cmd = raw.trim().toLowerCase();
    if (cmd === "q") return 0;
    if (cmd === "s") {
      skipped.add(current.proposal_id);
      continue;
    }
    if (cmd === "u") {
      await runAutoUndo(api, io);
      continue;
    }
    if (cmd === "y") {
      const res = await api.op("decide", { proposal_id: current.proposal_id, decision: "接受", options: {} });
      if (res.ok) io.write("✓ 已接受。\n");
      else io.write(`✗ ${errorMessage(res)}\n`);
      continue;
    }
    if (cmd === "n") {
      const comment = await io.ask("拒绝原因/给下次复核的意见（可留空回车）：");
      if (comment === null) return 0;
      const trimmed = comment.trim();
      const res = await api.op("decide", {
        proposal_id: current.proposal_id,
        decision: "拒绝",
        options: trimmed.length > 0 ? { comment: trimmed } : {},
      });
      if (res.ok) io.write("✓ 已拒绝。\n");
      else io.write(`✗ ${errorMessage(res)}\n`);
      continue;
    }
    if (cmd === "e" && canEdit) {
      const edited = await io.ask("输入修改后的文字（留空取消）：");
      if (edited === null) return 0;
      if (edited.trim().length === 0) {
        io.write("已取消修改。\n");
        continue;
      }
      const res = await api.op("decide", {
        proposal_id: current.proposal_id,
        decision: "修改后接受",
        options: { editedValue: edited },
      });
      if (res.ok) io.write("✓ 已按你的文字接受。\n");
      else io.write(`✗ ${errorMessage(res)}\n`);
      continue;
    }
    if (cmd === "a" && canAcceptGroup) {
      const res = await api.op("accept_group", { group: current.group });
      if (res.ok) io.write(`✓ 已整组接受“${current.group}”。\n`);
      else io.write(`✗ ${errorMessage(res)}\n`);
      continue;
    }
    if (cmd === "l" && current.losslessBatch) {
      const res = await api.op("accept_lossless", { group: current.group });
      if (res.ok) io.write(`✓ 已整批接受信息无损改写。\n`);
      else io.write(`✗ ${errorMessage(res)}\n`);
      continue;
    }
    io.write("输入无效，请按提示键操作。\n");
  }
}

/**
 * “信息无损”的改写：只改标题或“这是在做什么”，而且被删掉的每一段在新版正文或关键结论里还查得到。
 *
 * 用途：好找复核经常把挤在简介里的清单挪进正文，保真检查看到数字/术语消失就判成“含义变动”，
 * 结果整页都变成必须逐条确认的红条。这类改法只要被删的字在正文里还在，意思就没丢，
 * 可以整批接受（G16 的补充：整组接受只对位置变动，信息无损的改写另开一条快速通道）。
 */
import { diffChars } from "../../../shared/diff";
import { countConditions, countNegations, countNumbers } from "../../../shared/text";
import type { LibraryState } from "../engine/state";
import type { FidelityResult } from "./fidelity";
import type { Proposal } from "./proposals";

/** 只对这两个字段做“信息无损”判定：标题、这是在做什么。 */
const TEXT_ASPECTS: ReadonlySet<string> = new Set(["content:title", "content:purpose"]);

export function isLosslessRewrite(state: LibraryState, proposal: Proposal): boolean {
  if (!TEXT_ASPECTS.has(proposal.aspect)) return false;
  if (proposal.events.length !== 1) return false;
  const record = state.records.get(proposal.target);
  if (record === undefined) return false;
  const before = proposal.before ?? "";
  const after = proposal.after ?? "";
  if (before === "" || after === "") return false;
  const dropped = diffChars(before, after).filter((part) => part.kind === "del" && part.text.trim().length > 1);
  if (dropped.length === 0) return false;
  const body = [record.detail, ...record.keyPoints.map((keyPoint) => keyPoint.text)].join("\n");
  return dropped.every((part) => body.includes(part.text.trim()));
}

/** 用于自动生效的严格无损判定：除满足信息无损外，新引入的数字、否定词、条件词也必须在正文或关键结论中出现。 */
export function isSafeLosslessRewrite(state: LibraryState, proposal: Proposal): boolean {
  if (!isLosslessRewrite(state, proposal)) return false;
  const record = state.records.get(proposal.target);
  if (record === undefined) return false;
  const before = proposal.before ?? "";
  const after = proposal.after ?? "";
  const body = [record.detail, ...record.keyPoints.map((keyPoint) => keyPoint.text)].join("\n");
  for (const counter of [countNumbers, countNegations, countConditions]) {
    const oldCounts = counter(before);
    const newCounts = counter(after);
    const bodyCounts = counter(body);
    for (const [item, count] of newCounts) {
      if (count > (oldCounts.get(item) ?? 0) && !bodyCounts.has(item)) return false;
    }
  }
  return true;
}

const HEADING_COLON = /^[^\s。！？；!?;：:]{1,16}[：:]$/u;
const HEADING_MARKDOWN = /^#{1,6}\s+\S.{0,23}$/u;

/** 纯正文分节排版：只加空行与小标题，零非空白删除、零含义差异 findings。 */
export function isPureDetailFormatting(proposal: Proposal, fidelity: FidelityResult | null): boolean {
  if (proposal.aspect !== "content:detail" || proposal.events.length !== 1) return false;
  const before = proposal.before;
  const after = proposal.after;
  if (before === null || after === null || before === after) return false;
  if (fidelity === null || fidelity.findings.length > 0) return false;
  let afterOffset = 0;
  for (const part of diffChars(before, after)) {
    if (part.kind === "del") {
      if (part.text.trim().length > 0) return false;
      continue;
    }
    if (part.kind === "same") {
      afterOffset += part.text.length;
      continue;
    }
    const atLineStart = afterOffset === 0 || after[afterOffset - 1] === "\n";
    const lines = part.text.split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      const trimmed = (lines[index] ?? "").trim();
      if (trimmed.length === 0) continue;
      if (index === 0 && !atLineStart) return false;
      if (!HEADING_COLON.test(trimmed) && !HEADING_MARKDOWN.test(trimmed)) return false;
      if (countNumbers(trimmed).size > 0 || countNegations(trimmed).size > 0 || countConditions(trimmed).size > 0) return false;
    }
    afterOffset += part.text.length;
  }
  return true;
}

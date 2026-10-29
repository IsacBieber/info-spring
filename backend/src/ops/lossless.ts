/**
 * “信息无损”的改写：只改标题或“这是在做什么”，而且被删掉的每一段在新版正文或关键结论里还查得到。
 *
 * 用途：好找复核经常把挤在简介里的清单挪进正文，保真检查看到数字/术语消失就判成“含义变动”，
 * 结果整页都变成必须逐条确认的红条。这类改法只要被删的字在正文里还在，意思就没丢，
 * 可以整批接受（G16 的补充：整组接受只对位置变动，信息无损的改写另开一条快速通道）。
 */
import { diffChars } from "../../../shared/diff";
import type { LibraryState } from "../engine/state";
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

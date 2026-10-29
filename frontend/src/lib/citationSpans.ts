import { findQuote } from "../../../shared/text"

/** 和后端接受引文时用同一套空白规则，返回原文坐标，显示时保留原文的换行与空格。 */
export function citationSpans(text: string, cites: readonly { key: string; quote: string }[]) {
  return cites.flatMap((cite) => {
    const found = findQuote(text, cite.quote)
    return found.kind === "found" ? [{ key: cite.key, start: found.originalStart, end: found.originalEnd }] : []
  }).sort((left, right) => left.start - right.start)
}

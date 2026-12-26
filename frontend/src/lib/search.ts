import { inspectNote } from "./noteDocument"

export type Kind = "record" | "source" | "note"
export type SearchMode = "hybrid" | "keyword" | "semantic"
export type Hit = {
  kind: Kind
  id: string
  title: string
  snippet: string
  mode: "bigram" | "semantic" | "weak"
  match?: "id" | "title" | "phrase" | "keyword" | "both" | "semantic" | "weak"
  terms?: string[]
  where: string
  path: string[]
  evidence: { where: string; text: string }[]
}
export type Results = {
  hits: Hit[]
  semantic: boolean
  index?: { state: "off" | "failed" | "loading" | "ready"; pending: number }
  strategy?: SearchMode
  weak?: boolean
  clarify?: { ask: string }
}

export const kindName = { note: "笔记", record: "记录", source: "原文" }
const labels = { id: "编号", title: "标题完全匹配", phrase: "原句", both: "关键词 + 语义", keyword: "关键词", semantic: "语义", weak: "弱匹配" }
export const matchName = (hit: Hit) => hit.mode === "weak" && hit.match === "semantic" ? "语义线索 · 弱匹配" : labels[hit.match ?? (hit.mode === "bigram" ? "keyword" : hit.mode)]
export const excerptOf = (hit: Hit) => hit.evidence.find(e => e.where !== "标题" && e.where !== "出处" && e.text !== hit.title)?.text ?? ""
const flat = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim()

// 同一段可能跨过若干笔记块或 Markdown 元素。优先完整摘录，再比独有词和连续原句。
// 纯语义结果也能用服务端给出的实际片段定位，无需把搜索词写进编辑器。
export function matchPassage(hit: Hit) {
  const excerpt = flat(excerptOf(hit).replace(/^…|…$/gu, ""))
  const terms = (hit.terms ?? []).map(flat).filter(Boolean)
  const pieces = excerpt.match(/.{5,12}/gu) ?? []
  return (body: string) => {
    const text = flat(body)
    if (!text || !excerpt) return 0
    if (text.includes(excerpt)) return 10000
    let score = text.length >= 4 && excerpt.includes(text) ? Math.min(80, text.length) : 0
    for (const term of terms) if (text.includes(term)) score += 24 + Math.min(20, term.length)
    for (const piece of pieces) if (text.includes(piece)) score += piece.length
    return score
  }
}

export function noteLocation(blocks: unknown[], hit: Hit) {
  if (!excerptOf(hit) || hit.match === "title" || hit.match === "id") return undefined
  const score = matchPassage(hit)
  let best = 0
  let location: { id: string; path: number[] } | undefined
  inspectNote(blocks, (text, id, path) => {
    const value = score(text)
    if (value > best) {
      best = value
      location = { id, path }
    }
  })
  return location
}

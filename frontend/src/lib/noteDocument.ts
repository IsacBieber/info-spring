// 用普通的 BlockNote 链接保存引用，URL 中不包含服务端口和口令。标题只作显示，跳转用稳定 ID。
export type Target = { kind: "note" | "record"; id: string }
export const reference = ({ kind, id }: Target) => "#spring/" + kind + "/" + encodeURIComponent(id)
export function parseReference(href: string): Target | undefined {
  const match = /^#spring\/(note|record)\/([^/?#]+)$/.exec(href)
  if (!match) return
  try {
    return { kind: match[1] === "note" ? "note" : "record", id: decodeURIComponent(match[2]!) }
  } catch { return }
}

type Block = {
  id?: string
  type?: string
  props?: { level?: number }
  href?: string
  text?: string
  content?: unknown
  children?: unknown[]
  rows?: unknown[]
  cells?: unknown[]
}
export type Heading = { id: string; level: number; title: string; index: number }
export type NoteInfo = { chars: number; headings: Heading[]; refs: Target[]; ids: string[]; text: string }

// 仅检查正文、表格和子块，不遍历图片的 data URL。标题以顶层章节为折叠单位。
export function inspectNote(blocks: unknown[]): NoteInfo {
  const refs = new Map<string, Target>()
  const headings: Heading[] = []
  const ids: string[] = []
  const content = (raw: unknown): string => {
    if (typeof raw === "string") return raw
    if (Array.isArray(raw)) return raw.map(content).join("")
    if (!raw || typeof raw !== "object") return ""
    const item = raw as Block
    if (item.type === "link" && typeof item.href === "string") {
      const ref = parseReference(item.href)
      if (ref) refs.set(reference(ref), ref)
    }
    if (typeof item.text === "string") return item.text
    return content(item.content) + content(item.children) + content(item.rows) + content(item.cells)
  }
  const text = blocks.map((raw, index) => {
    const block = raw as Block | null
    ids.push(block?.id ?? "")
    const title = content(block?.content)
    if (block?.id && block.type === "heading") {
      headings.push({ id: block.id, level: block.props?.level ?? 1, title: title.trim() || "无标题章节", index })
    }
    return title + content(block?.children)
  }).join("\n")
  return { headings, ids, refs: [...refs.values()], text, chars: text.replace(/\s/g, "").length }
}

export function foldedBlocks(info: NoteInfo, folded: Set<string>) {
  const hidden = new Set<string>()
  if (folded.size === 0) return hidden
  const levels = new Map(info.headings.map(h => [h.id, h.level]))
  let depth = 0
  for (const id of info.ids) {
    const level = levels.get(id)
    if (level && level <= depth) depth = 0
    if (depth) hidden.add(id)
    else if (level && folded.has(id)) depth = level
  }
  return hidden
}

export type IndexedNote = { id: string; rev: number; blocks: unknown[] }

// 每次推送都会重新取快照。按笔记版本复用分析结果，移除已经不在快照中的条目。
export function noteIndex() {
  const cache = new Map<string, { rev: number; info: NoteInfo }>()
  return (notes: IndexedNote[]) => {
    const incoming = new Map<string, string[]>()
    const info = new Map<string, NoteInfo>()
    for (const note of notes) {
      let item = cache.get(note.id)
      if (!item || item.rev !== note.rev) {
        item = { rev: note.rev, info: inspectNote(note.blocks) }
        cache.set(note.id, item)
      }
      info.set(note.id, item.info)
      for (const target of item.info.refs) {
        const key = reference(target)
        const ids = incoming.get(key) ?? []
        ids.push(note.id)
        incoming.set(key, ids)
      }
    }
    for (const id of cache.keys()) if (!info.has(id)) cache.delete(id)
    return { incoming, info }
  }
}

export function reorder(items: string[], from: string, to: string) {
  const index = items.indexOf(to)
  if (index < 0 || !items.includes(from) || from === to) return items
  const next = items.filter(id => id !== from)
  next.splice(index, 0, from)
  return next
}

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
  props?: { level?: number; checked?: boolean }
  styles?: { code?: boolean }
  href?: string
  text?: string
  content?: unknown
  children?: unknown[]
  rows?: unknown[]
  cells?: unknown[]
}
export type Heading = { id: string; level: number; title: string; index: number }
export type NoteTask = { id: string; path: number[]; text: string; checked: boolean }
export type NoteInfo = { tags: string[]; tasks: NoteTask[]; chars: number; headings: Heading[]; refs: Target[]; ids: string[]; text: string }

// 标签必须独立成词。保留层级分隔符，不把网址、Markdown 标题、行内代码和代码块当成标签。
export function tagsIn(text: string): string[] {
  const tags = new Set<string>()
  const pattern = /(?:^|[\s，。；、（(【「,;])#([\p{L}\p{N}_][\p{L}\p{N}\p{M}_-]*(?:\/[\p{L}\p{N}_][\p{L}\p{N}\p{M}_-]*)*)/gu
  for (const match of text.matchAll(pattern)) tags.add(match[1]!.toLowerCase())
  return [...tags]
}

// 只遍历文字、表格、子块。跳过图片等资源的 data URL。
export function inspectNote(blocks: unknown[], visit?: (text: string, id: string, path: number[]) => void): NoteInfo {
  const refs = new Map<string, Target>()
  const headings: Heading[] = []
  const tasks: NoteTask[] = []
  const tags = new Set<string>()
  const ids: string[] = []
  const lines: string[] = []
  let tagLine = ""
  function inline(raw: unknown): string {
    if (typeof raw === "string") { tagLine += raw; return raw }
    if (Array.isArray(raw)) return raw.map(inline).join("")
    if (!raw || typeof raw !== "object") return ""
    const item = raw as Block
    if (item.type === "link" && typeof item.href === "string") {
      const ref = parseReference(item.href)
      if (ref) refs.set(reference(ref), ref)
    }
    if (typeof item.text === "string") {
      tagLine += item.styles?.code ? " " : item.text
      return item.text
    }
    if (item.rows) return item.rows.map(inline).join("\n")
    if (item.cells) return item.cells.map(cell => { tagLine += " "; return inline(cell) }).join("\t")
    return inline(item.content)
  }
  function walk(items: unknown[], parent: number[]) {
    items.forEach((raw, index) => {
      const block = raw as Block | null
      if (!parent.length) ids.push(block?.id ?? "")
      if (!block) return
      tagLine = ""
      const text = inline(block.content)
      visit?.(text, block.id ?? "", [...parent, index])
      lines.push(text)
      if (block.type !== "codeBlock" && tagLine.includes("#")) {
        for (const tag of tagsIn(tagLine)) tags.add(tag)
      }
      if (!parent.length && block.id && block.type === "heading") {
        headings.push({ id: block.id, level: block.props?.level ?? 1, title: text.trim() || "无标题章节", index })
      }
      if (block.type === "checkListItem") {
        tasks.push({ id: block.id ?? "", path: [...parent, index], text: text.trim(), checked: block.props?.checked === true })
      }
      if (block.children?.length) walk(block.children, [...parent, index])
    })
  }
  walk(blocks, [])
  const text = lines.join("\n")
  return { headings, ids, refs: [...refs.values()], text, chars: text.replace(/\s/g, "").length, tasks, tags: [...tags] }
}

// 路径和 ID 都匹配才修改。沿路径复制，其他块、行内样式和附件保持原样。
export function toggleTask(blocks: unknown[], task: NoteTask): unknown[] | null {
  const visit = (items: unknown[], depth: number): unknown[] | null => {
    const index = task.path[depth]
    if (index === undefined) return null
    const block = items[index] as Block | undefined
    if (!block) return null
    const next = items.slice()
    if (depth === task.path.length - 1) {
      if (block.type !== "checkListItem" || (block.id ?? "") !== task.id || !!block.props?.checked !== task.checked) return null
      next[index] = { ...block, props: { ...block.props, checked: !task.checked } }
    } else {
      const children = block.children && visit(block.children, depth + 1)
      if (!children) return null
      next[index] = { ...block, children }
    }
    return next
  }
  return visit(blocks, 0)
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

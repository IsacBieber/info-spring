import type { Node as PMNode } from "@tiptap/pm/model"
import type { Transaction } from "@tiptap/pm/state"

export type Hit = { from: number; to: number }

// 字面匹配，允许跨越加粗、字体等样式。链接、硬换行、单元格和段落之间不拼接。
export function findText(doc: PMNode, query: string, sensitive: boolean): Hit[] {
  if (!query) return []
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), sensitive ? "gu" : "giu")
  const hits: Hit[] = []
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return
    let text = "",
      start = 0,
      link: string | undefined
    const finish = () => {
      if (!text) return
      for (const match of text.matchAll(pattern)) {
        const from = start + match.index!
        hits.push({ from, to: from + match[0].length })
      }
      text = ""
    }
    node.forEach((child, offset) => {
      const href = child.marks.find((m) => m.type.name === "link")?.attrs.href
      if (!child.isText || href !== link) finish()
      if (!child.isText) return
      if (!text) start = pos + 1 + offset
      link = href
      text += child.text
    })
    finish()
    return false
  })
  return hits
}

// 从后向前替换，保留命中首字的文本标记（包括链接地址）。调用方一次提交，支持整批撤销。
export function replaceHits(tr: Transaction, hits: Hit[], value: string) {
  for (let i = hits.length - 1; i >= 0; i--) {
    const { from, to } = hits[i]!
    if (!value) tr.delete(from, to)
    else {
      const marks = tr.doc.resolve(from).nodeAfter?.marks
      tr.replaceWith(from, to, tr.doc.type.schema.text(value, marks))
    }
  }
  return tr
}

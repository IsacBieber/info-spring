import type { Derived } from "./derive"

export type LibraryRow = { id: string; depth: number; isOpen: boolean; hasChildren: boolean }

/** 隐藏旧记录时仍穿过它，保留有效后代；展开深树时不依赖 JS 调用栈。 */
export function libraryRows(d: Derived, tops: readonly string[], expanded: Record<string, boolean>, showOld: boolean): LibraryRow[] {
  const visible = (ids: readonly string[]) => {
    const out: string[] = []
    const stack = [...ids].reverse()
    while (stack.length) {
      const id = stack.pop()!
      const record = d.byId[id]
      if (!record) continue
      if (showOld || !record.supersededBy) out.push(id)
      else {
        const kids = d.children[id] ?? []
        for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]!)
      }
    }
    return out
  }
  const rows: LibraryRow[] = []
  const stack = visible(tops).reverse().map((id) => ({ id, depth: 0 }))
  while (stack.length) {
    const { id, depth } = stack.pop()!
    const kids = visible(d.children[id] ?? [])
    const isOpen = expanded[id] ?? depth < 2
    rows.push({ id, depth, isOpen, hasChildren: kids.length > 0 })
    if (isOpen) for (let i = kids.length - 1; i >= 0; i--) stack.push({ id: kids[i]!, depth: depth + 1 })
  }
  return rows
}

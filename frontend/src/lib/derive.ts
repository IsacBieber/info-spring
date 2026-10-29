import type { RecordItem, Relation } from "../data/types"

// 派生值：只由程序从记录算出，界面不直接改。
export type Derived = ReturnType<typeof derive>

export function derive(records: RecordItem[], relations: Relation[]) {
  const byId = Object.fromEntries(records.map((r) => [r.id, r])) as Record<string, RecordItem>
  const children: Record<string, string[]> = {}
  for (const r of records) if (r.parent) (children[r.parent] ??= []).push(r.id)

  const isCurrent = (id: string) => !!byId[id] && !byId[id].supersededBy
  const roots = records.filter((r) => r.root).map((r) => r.id)
  const orphans = records.filter((r) => !r.root && !r.parent).map((r) => r.id)

  // 阅读路径：从根按树的顺序列出当前有效的记录
  const readingPath = (rootId: string | undefined) => {
    const out: string[] = []
    if (!rootId || !byId[rootId]) return out
    const stack = [rootId]
    const seen = new Set<string>()
    while (stack.length) {
      const id = stack.pop()!
      if (seen.has(id) || !byId[id]) continue
      seen.add(id)
      if (isCurrent(id)) out.push(id)
      const kids = children[id] ?? []
      for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]!)
    }
    return out
  }

  const rootOf = (id: string) => {
    let cur = byId[id]
    while (cur?.parent) cur = byId[cur.parent]
    return cur?.id ?? id
  }

  const ancestors = (id: string) => {
    const out: RecordItem[] = []
    let cur: RecordItem | undefined = byId[id]
    while (cur) {
      out.push(cur)
      cur = cur.parent ? byId[cur.parent] : undefined
    }
    return out.reverse()
  }

  const relationsByRecord = new Map<string, Relation[]>()
  for (const relation of relations) {
    for (const id of relation.from === relation.to ? [relation.from] : [relation.from, relation.to]) {
      const list = relationsByRecord.get(id)
      if (list) list.push(relation)
      else relationsByRecord.set(id, [relation])
    }
  }
  const relationsOf = (id: string) => {
    const linked = relationsByRecord.get(id) ?? []
    return {
      supportedBy: linked.filter((x) => x.type === "supports" && x.to === id).map((x) => x.from),
      supports: linked.filter((x) => x.type === "supports" && x.from === id).map((x) => x.to),
      contradicts: linked.filter((x) => x.type === "contradicts" && (x.from === id || x.to === id)).map((x) => (x.from === id ? x.to : x.from)),
      replaces: linked.filter((x) => x.type === "supersedes" && x.from === id).map((x) => x.to),
      replacedBy: linked.filter((x) => x.type === "supersedes" && x.to === id).map((x) => x.from),
      cites: linked.filter((x) => x.type === "cites" && x.from === id).map((x) => x.to),
      citedBy: linked.filter((x) => x.type === "cites" && x.to === id).map((x) => x.from),
      related: linked.filter((x) => x.type === "related" && (x.from === id || x.to === id)).map((x) => (x.from === id ? x.to : x.from)),
    }
  }

  return { byId, children, roots, orphans, isCurrent, readingPath, rootOf, ancestors, relationsOf }
}

import { isOpenStatus, REVIEW_GROUPS, type Proposal, type ReviewGroup } from "../data/types"

export type Bucket = "待处理" | "稍后看" | "历史"
export type Filter = "全部类型" | "关键改动" | "有前置条件" | "自动生效" | ReviewGroup
export type Batch = { group: ReviewGroup; name: "accept_group" | "accept_lossless"; items: Proposal[] }

export function organize(proposals: Proposal[], later: ReadonlySet<string>) {
  const buckets: Record<Bucket, Proposal[]> = { 待处理: [], 稍后看: [], 历史: [] }
  const byId = new Map<string, Proposal>()
  const byTarget = new Map<string, Proposal[]>()
  const dependents = new Map<string, Proposal[]>()
  const pending: Proposal[] = []
  for (const item of proposals) {
    byId.set(item.proposal_id, item)
    if (item.status === "已失效（被取代）") continue
    if (!isOpenStatus(item.status)) {
      buckets.历史.push(item)
      continue
    }
    pending.push(item)
    const siblings = byTarget.get(item.target) ?? []
    siblings.push(item)
    byTarget.set(item.target, siblings)
    buckets[later.has(item.proposal_id) ? "稍后看" : "待处理"].push(item)
    for (const id of item.dependencies) {
      const list = dependents.get(id) ?? []
      list.push(item)
      dependents.set(id, list)
    }
  }
  buckets.历史.sort((a, b) => b.seq - a.seq)
  return { buckets, byId, byTarget, dependents, pending }
}

export function filterQueue(items: Proposal[], filter: Filter, text: string) {
  const query = text.trim().toLowerCase()
  return items.filter(p => {
    if (filter === "关键改动" && p.group !== "涉及你的决定" && p.group !== "含义变动") return false
    if (filter === "有前置条件" && p.status !== "需先接受依赖") return false
    if (filter === "自动生效" && !p.decided?.auto && !p.autoApplied) return false
    if (REVIEW_GROUPS.some(g => g.group === filter) && p.group !== filter) return false
    return !query || [p.summary, p.target_title, p.reason, p.before, p.after, p.target, p.decided?.comment,
      ...p.cites.map(c => c.quote)].some(s => s?.toLowerCase().includes(query))
  })
}

// 只呈现后端支持的整批操作。筛选、稍后看隐藏了任一受影响项时，不给出这批的确认按钮。
export function availableBatches(pending: Proposal[], shown: Proposal[]): Batch[] {
  const ids = new Set(shown.map(p => p.proposal_id))
  const batches: Batch[] = []
  for (const { group } of REVIEW_GROUPS) {
    if (group === "涉及你的决定") continue
    const items = pending.filter(p => p.group === group)
    const move = group === "位置变动"
    const candidates = move ? items : items.filter(p => p.losslessBatch)
    if (candidates.length < 2 || candidates.some(p => !ids.has(p.proposal_id) || p.choice || p.status !== "待处理")) continue
    batches.push({ group, name: move ? "accept_group" : "accept_lossless", items: candidates })
  }
  return batches
}

export function batchMatches(a: Batch, b: Batch) {
  return a.name === b.name && a.group === b.group && a.items.length === b.items.length &&
    a.items.every((p, i) => p.proposal_id === b.items[i]?.proposal_id && p.seq === b.items[i]?.seq &&
      p.before === b.items[i]?.before && p.after === b.items[i]?.after)
}

export function unmetDependencies(p: Proposal, byId: Map<string, Proposal>) {
  if (p.status !== "需先接受依赖") return []
  return p.dependencies.filter(id => {
    const decision = byId.get(id)?.decided?.decision
    return !decision || decision === "拒绝"
  })
}

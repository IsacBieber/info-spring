import { expect, test } from "bun:test"
import type { Proposal } from "../../../frontend/src/data/types"
import { availableBatches, batchMatches, filterQueue, organize, unmetDependencies } from "../../../frontend/src/lib/reviewQueue"

function row(id: string, patch: Partial<Proposal> = {}): Proposal {
  return {
    proposal_id: id, seq: Number(id), run_id: "1", group: "位置变动", kind: "record_moved", target: "r" + id,
    target_title: "课题" + id, status: "待处理", summary: "移动", reason: "便于查阅", cites: [],
    lossless: false, losslessBatch: false, submitter: "reviewer", goal: "好找",
    before: null, after: null, decided: null, check: null, choice: null, dependencies: [], ...patch,
  }
}

test("稍后看和过滤只改变显示，依赖顺序、待定总数与历史独立", () => {
  const items = [
    row("1"), row("2", {group:"含义变动", status:"需先接受依赖", target:"r1", dependencies:["1"]}),
    row("3", {status:"已失效（被取代）"}), row("4", {status:"已接受", autoApplied:true}),
  ]
  const model = organize(items, new Set(["1", "4"]))
  expect(model.pending).toEqual(items.slice(0, 2))
  expect(model.buckets.待处理).toEqual([items[1]!])
  expect(model.buckets.稍后看).toEqual([items[0]!])
  expect(model.buckets.历史).toEqual([items[3]!])
  expect(model.byTarget.get("r1")).toHaveLength(2)
  expect(model.dependents.get("1")).toEqual([items[1]!])
  expect(filterQueue(model.pending, "关键改动", "便于")).toEqual([items[1]!])
  expect(filterQueue(model.buckets.历史, "自动生效", "移动")).toHaveLength(1)
})

test("修改后接受和二选一同样满足依赖，拒绝或缺失的前项仍被指出", () => {
  const list = ["修改后接受", "二选一", "拒绝"].map((decision, i) =>
    row(String(i), {decided:{decision, decision_id:"d"+i, comment:null}}))
  const item = row("8", {status:"需先接受依赖", dependencies:["0","1","2","3"]})
  expect(unmetDependencies(item, organize(list, new Set()).byId)).toEqual(["2","3"])
})

test("批量预览不包含隐藏、受阻或涉及本人决定的项，预览绑定当前列表", () => {
  const all = [row("1"),row("2")]
  const first = availableBatches(all, all)[0]!
  expect(first.items).toHaveLength(2)
  expect(availableBatches(all, all.slice(0, 1))).toHaveLength(0)
  const added = [...all, row("3")]
  expect(batchMatches(first, availableBatches(added, added)[0]!)).toBe(false)
  const changed = [row("1"), row("2", { after:"新上级" })]
  expect(batchMatches(first, availableBatches(changed,changed)[0]!)).toBe(false)
  const blocked = [...all, row("3", {status:"需先接受依赖"})]
  expect(availableBatches(blocked,blocked)).toHaveLength(0)
  const sensitive = all.map(p => row(p.proposal_id, {group:"涉及你的决定",losslessBatch:true}))
  expect(availableBatches(sensitive,sensitive)).toHaveLength(0)
})

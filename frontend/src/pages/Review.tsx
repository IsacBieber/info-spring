import { useState } from "react"
import { diffChars } from "diff"
import { Check, ChevronDown } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Progress } from "@/components/ui/progress"
import { Textarea } from "@/components/ui/textarea"
import { PageHeader } from "@/components/Section"
import { REVIEW_GROUPS, isOpenStatus, type DiffPart, type Proposal, type ReviewGroupInfo, type ReviewRun } from "@/data/types"
import { op, reasonOf } from "@/lib/api"
import { useData, useReviewState } from "@/state/data"
import { cn } from "@/lib/utils"

// 评审页（前端页面说明 2.4、评审页对接）。状态全部由服务判定；页面只显示、只把你的决定交给服务。

const monthDay = (iso: string) => {
  const t = new Date(iso)
  return Number.isNaN(t.getTime()) ? iso : `${t.getMonth() + 1} 月 ${t.getDate()} 日`
}
const clock = (iso: string) => {
  const t = new Date(iso)
  return Number.isNaN(t.getTime()) ? "" : `${monthDay(iso)} ${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`
}

/** 交一个决定；失败时弹出原因，返回服务的结果。 */
async function submit(name: string, input: Record<string, unknown>, refresh: () => Promise<void>) {
  const result = await op<Record<string, unknown>>(name, input)
  await refresh()
  return result
}

export function Review() {
  const { runs, loaded } = useData()
  const { visible, pending, keyPending } = useReviewState()
  const total = visible.length
  const finished = total - pending.length
  const severalRuns = new Set(visible.map((p) => p.run_id)).size > 1

  const groups = REVIEW_GROUPS.map((g) => {
    const items = visible.filter((p) => p.group === g.group)
    return { ...g, items, left: items.filter((p) => isOpenStatus(p.status)) }
  }).filter((g) => g.items.length > 0)

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 md:px-8">
      <PageHeader title="待评审的改动" />

      {runs.length > 0 && <Timeline runs={runs} />}

      <div className="mb-6 grid grid-cols-3 gap-3">
        <Stat label="待处理" value={String(pending.length)} />
        <Stat label="关键改动" value={String(keyPending.length)} />
        <Stat label="已处理" value={`${finished} / ${total}`}>
          <Progress value={total ? (finished / total) * 100 : 0} className="mt-3 h-1.5" />
        </Stat>
      </div>

      {loaded && total === 0 ? (
        <p className="text-muted-foreground">还没有待评审的改动。新开一个 Agent 窗口说“复核一下 Info Spring”，它会自动查完全库，提出的改动出现在这里：接受就照做，拒绝就丢弃。</p>
      ) : (
        <div className="space-y-3">
          {groups.map((g) => (
            <Group key={g.group} group={g} runs={runs} showRun={severalRuns} />
          ))}
        </div>
      )}
    </div>
  )
}

// 复核时间线：每次复核一行，新的在上；全部处理完的旧轮次收成一行
function Timeline({ runs }: { runs: ReviewRun[] }) {
  const [showOld, setShowOld] = useState(false)
  const { refresh } = useData()
  const endRun = async (r: ReviewRun) => {
    if (!window.confirm(`结束这次复核？已查的部分都会保留，下次复核从没查过的接着查。`)) return
    const result = await op("review_end", { run_id: r.run_id })
    if (!result.ok) {
      toast.error(reasonOf(result))
      return
    }
    await refresh()
    toast.success("这一轮复核已结束，进度保留")
  }
  const active = runs.filter((r, i) => i === 0 || !r.finished || r.pending > 0)
  const old = runs.filter((r) => !active.includes(r))
  const row = (r: ReviewRun) => (
    <li key={r.run_id} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-4 py-2.5">
      <span className="font-medium">{monthDay(r.started_at)}开始</span>
      <span className="text-body text-muted-foreground">
        {r.finished ? "已结束" : "未结束"}，{r.goals.map((g) => `${g.goal} ${g.checked}/${g.total}${g.goal === "好读成体系" ? " 棵" : " 条"}`).join("，")}
        {!r.finished && `，最后活动 ${clock(r.last_activity)}`}
      </span>
      <span className={cn("text-body tabular-nums", !r.finished && "ml-auto")}>
        提出 {r.proposals} 处{r.auto_applied ? `（自动生效 ${r.auto_applied} 处）` : ""}，待处理 {r.pending}
      </span>
      {!r.finished && (
        <Button size="sm" variant="outline" className="h-7 px-2 text-meta" title="结束这一轮复核；已查的判断保留，下次接着查" onClick={() => void endRun(r)}>
          结束本轮
        </Button>
      )}
    </li>
  )
  return (
    <section className="mb-4 overflow-hidden rounded-lg border bg-card">
      <header className="border-b px-4 py-2.5 text-body font-semibold">复核时间线</header>
      <ul className="divide-y">
        {active.map(row)}
        {old.length > 0 &&
          (showOld ? old.map(row) : (
            <li className="px-4 py-2.5 text-body text-muted-foreground">
              更早 {old.length} 次，已全部处理 <button className="text-primary hover:underline" onClick={() => setShowOld(true)}>点开看</button>
            </li>
          ))}
      </ul>
    </section>
  )
}

function Stat({ label, value, children }: { label: string; value: string; children?: React.ReactNode }) {
  return (
    <div className="rounded-lg border bg-card px-4 py-3">
      <div className="text-meta text-muted-foreground">{label}</div>
      <div className="text-title font-semibold leading-tight tabular-nums">{value}</div>
      {children}
    </div>
  )
}

function Group({ group, runs, showRun }: { group: ReviewGroupInfo & { items: Proposal[]; left: Proposal[] }; runs: ReviewRun[]; showRun: boolean }) {
  const [open, setOpen] = useState(group.key && group.left.length > 0)
  const { refresh } = useData()
  // 整组接受只对位置变动组（G16）：组内全部是“待处理”（没有没接受的依赖）
  const canAcceptAll = group.group === "位置变动" && group.left.length > 1 && group.left.every((p) => p.status === "待处理")
  // 信息无损的简介改写：被删的字在正文里还查得到，可以一次接受（G16 补充）
  const lossless = group.left.filter((p) => p.losslessBatch)

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="overflow-hidden rounded-lg border bg-card">
      <CollapsibleTrigger className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-muted">
        <div className="min-w-0 flex-1">
          <div className="text-heading font-semibold leading-snug">{group.group}</div>
          <div className="text-body text-muted-foreground">{group.desc}</div>
        </div>
        <span className="shrink-0 text-body tabular-nums">
          {group.left.length ? `${group.left.length} 处待处理` : <span className="text-muted-foreground">已处理完</span>}
        </span>
        <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="divide-y border-t">
          {lossless.length > 0 && (
            <div className="flex items-center justify-between gap-3 bg-muted/50 px-4 py-2.5">
              <span className="text-body">
                其中 {lossless.length} 处只是把细节挪进正文，被删的字在正文里还查得到。
              </span>
              <Button size="sm" onClick={async () => {
                const result = await submit("accept_lossless", { group: group.group }, refresh)
                if (result.ok) toast.success(`已接受 ${lossless.length} 处信息无损的改写`)
                else toast.error(reasonOf(result))
              }}>接受这 {lossless.length} 处</Button>
            </div>
          )}
          {canAcceptAll && (
            <div className="flex items-center justify-between gap-3 bg-muted/50 px-4 py-2.5">
              <span className="text-body">这一组只是挪位置，内容不变。</span>
              <Button size="sm" onClick={async () => {
                const result = await submit("accept_group", { group: group.group }, refresh)
                if (result.ok) toast.success(`已接受 ${group.left.length} 处改动`)
                else toast.error(reasonOf(result))
              }}>全部接受</Button>
            </div>
          )}
          {group.items.map((p) => (
            <ChangeRow key={p.proposal_id} p={p} runLabel={showRun ? runs.find((r) => r.run_id === p.run_id)?.started_at : undefined} />
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

type Closure = { items: { kind: string; text: string }[]; seqs: number[] }

function ChangeRow({ p, runLabel }: { p: Proposal; runLabel?: string }) {
  const { d, proposals, refresh } = useData()
  const [expanded, setExpanded] = useState(false)
  const [mode, setMode] = useState<"idle" | "reject" | "edit">("idle")
  const [comment, setComment] = useState("")
  const [edited, setEdited] = useState(p.after ?? "")
  const [editError, setEditError] = useState<string | null>(null)
  const [closure, setClosure] = useState<Closure | null>(null)
  const [busy, setBusy] = useState(false)

  const summaryOf = (id: string) => proposals.find((x) => x.proposal_id === id)?.summary ?? id
  const titleOf = (id: string) => d.byId[id]?.title ?? id
  const blockedBy = p.status === "需先接受依赖" ? p.dependencies.filter((dep) => proposals.find((x) => x.proposal_id === dep)?.decided?.decision !== "接受") : []
  const decided = p.decided
  const canEdit = p.kind === "content_revised" && p.after !== null

  const decide = async (decision: string, options: Record<string, unknown>, done: string) => {
    setBusy(true)
    const result = await submit("decide", { proposal_id: p.proposal_id, decision, options }, refresh)
    setBusy(false)
    if (result.ok) {
      setMode("idle")
      setEditError(null)
      toast.success(done)
    } else if (decision === "修改后接受") setEditError(reasonOf(result))
    else toast.error(reasonOf(result))
  }

  // 撤回（G18）：有牵连时服务不动数据、给出清单；你确认后带着清单再交一次
  const undo = async (confirm?: number[]) => {
    if (!decided) return
    setBusy(true)
    const result = await submit("undo", { decision_id: decided.decision_id, ...(confirm ? { confirm } : {}) }, refresh)
    setBusy(false)
    if (result.ok) {
      setClosure(null)
      toast("已撤回")
      return
    }
    const blocked = result.errors[0]?.code === "UNDO_BLOCKED" ? (result.result as { closure?: Closure["items"]; closure_seqs?: number[] } | undefined) : undefined
    if (blocked?.closure && blocked.closure_seqs) setClosure({ items: blocked.closure, seqs: blocked.closure_seqs })
    else toast.error(reasonOf(result))
  }

  const commentOption = comment.trim() ? { comment: comment.trim() } : {}

  return (
    <div className="px-4 py-3.5">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <p className="font-medium">{p.summary}</p>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 text-body">
            {p.status === "已失效（依赖被拒）" ? (
              <span className="text-warning">依赖的“{summaryOf(p.dependencies[0] ?? "")}”被拒绝，这处改动已失效</span>
            ) : p.status === "需重新检查" ? (
              <span className="text-muted-foreground">记录在这之后改过，下次复核重新检查</span>
            ) : decided ? null : p.choice ? (
              <span className="text-destructive">需要你选一个</span>
            ) : p.check && p.check.findings.length > 0 ? (
              <span className="text-destructive">{p.check.findings.join("；")}</span>
            ) : p.group === "文字润色" ? (
              <span className="inline-flex items-center gap-1 text-muted-foreground"><Check className="size-4" />检查通过</span>
            ) : null}
            <span className="text-meta text-muted-foreground">{p.target_title || titleOf(p.target)}</span>
            <span className="rounded border px-1 text-meta text-muted-foreground" title="提出它的复核目标">{p.goal}</span>
            {runLabel && <span className="text-meta text-muted-foreground">{monthDay(runLabel)}复核</span>}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {decided ? (
            <>
              <span className={cn("text-body", decided.decision === "拒绝" ? "text-muted-foreground" : "text-primary")}>
                {decided.decision === "拒绝" ? "已拒绝" : decided.auto ? "自动生效" : "已接受"}
              </span>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => void undo()}>撤回</Button>
            </>
          ) : !isOpenStatus(p.status) || p.choice || mode !== "idle" ? null : (
            <>
              <Button size="sm" disabled={busy || blockedBy.length > 0} onClick={() => void decide("接受", commentOption, "已接受，写入了新版本")}>接受</Button>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => { setMode("reject"); setExpanded(true) }}>拒绝</Button>
            </>
          )}
        </div>
      </div>

      {blockedBy.length > 0 && <p className="mt-1 text-meta text-muted-foreground">先接受“{summaryOf(blockedBy[0])}”</p>}

      {p.choice && !decided && isOpenStatus(p.status) && (
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          {[p.choice.a, p.choice.b].map((id) => (
            <button key={id} disabled={busy} className="rounded-md border px-3 py-2.5 text-left hover:border-primary hover:bg-accent"
              onClick={() => void decide("二选一", { keptRecord: id }, `已保留：${titleOf(id)}`)}>
              保留：{titleOf(id)}
            </button>
          ))}
          <button disabled={busy} className="rounded-md border px-3 py-2.5 text-left hover:border-primary hover:bg-accent"
            onClick={() => void decide("二选一", { notContradiction: true }, "已记下：两条都对，不矛盾")}>
            两条都对，不矛盾
          </button>
        </div>
      )}

      {decided?.comment && (
        <p className="mt-2 rounded-md bg-muted px-3 py-2 text-body">你的意见：{decided.comment}<span className="text-muted-foreground"> · 下次复核会先读到</span></p>
      )}

      {(p.before !== null || p.after !== null || p.reason) && (
        <button className="mt-2 text-meta text-muted-foreground hover:text-foreground" onClick={() => setExpanded((e) => !e)}>
          {expanded ? "收起对照" : "展开对照"}
        </button>
      )}

      {expanded && (
        <div className="mt-2 space-y-3">
          {mode === "edit" ? (
            <div>
              <Textarea id={`edit-${p.proposal_id}`} value={edited} onChange={(e) => setEdited(e.target.value)} className="min-h-24 text-body" />
              {editError && <p className="mt-1 text-body text-destructive">{editError}</p>}
            </div>
          ) : p.check ? (
            <GroupDiff groups={p.check.diff} />
          ) : p.before !== null || p.after !== null ? (
            <InlineDiff before={p.before ?? ""} after={p.after ?? ""} />
          ) : null}
          <div className="space-y-1">
            <div className="text-meta text-muted-foreground">复核说为什么改</div>
            <p className="text-body leading-relaxed">
              {p.reason}
              {p.cites.map((c) => <span key={c.source_id + c.quote}> 原始记录写着“{c.quote}”。</span>)}
            </p>
          </div>

          {mode === "reject" && (
            <div className="space-y-2">
              <Textarea id={`comment-${p.proposal_id}`} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="给下次复核的意见，可以不写。例如：这个条件是故意省略的，不要补。" className="min-h-16" />
              <div className="flex gap-2">
                <Button variant="destructive" size="sm" disabled={busy} onClick={() => void decide("拒绝", commentOption, "已拒绝")}>确认拒绝</Button>
                <Button variant="ghost" size="sm" onClick={() => setMode("idle")}>取消</Button>
              </div>
            </div>
          )}

          {mode === "edit" && (
            <div className="space-y-2">
              <Textarea id={`edit-comment-${p.proposal_id}`} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="给下次复核的意见，可以不写。" className="min-h-16" />
              <div className="flex gap-2">
                <Button size="sm" disabled={busy} onClick={() => void decide("修改后接受", { editedValue: edited, ...commentOption }, "已按你改的文字接受")}>保存并接受</Button>
                <Button variant="ghost" size="sm" onClick={() => { setMode("idle"); setEdited(p.after ?? ""); setEditError(null) }}>取消</Button>
              </div>
            </div>
          )}

          {mode === "idle" && !decided && p.status === "待处理" && canEdit && (
            <Button variant="outline" size="sm" onClick={() => setMode("edit")}>修改后接受</Button>
          )}
        </div>
      )}

      <Dialog open={closure !== null} onOpenChange={(o) => !o && setClosure(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>撤回“{p.summary}”需要同时撤回</DialogTitle>
            <DialogDescription>这些内容建立在它上面，只撤回它会留下对不上的东西。</DialogDescription>
          </DialogHeader>
          <ul className="space-y-1.5 text-body">
            {closure?.items.map((item, i) => <li key={i}>· {item.kind}：{item.text}</li>)}
          </ul>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setClosure(null)}>取消</Button>
            <Button disabled={busy} onClick={() => closure && void undo(closure.seqs)}>一起撤回</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

// 一句话的左右对照：左边原文、右边改后；删的标旧色，加的标新色
type Segment = { kind: "same" | "add" | "del"; text: string }

function sideOf(parts: readonly Segment[], keep: "old" | "new") {
  return parts
    .filter((part) => (keep === "old" ? part.kind !== "add" : part.kind !== "del"))
    .map((part, i) => ({ key: i, text: part.text, changed: part.kind !== "same" }));
}

function DiffText({ parts, side }: { parts: readonly Segment[]; side: "old" | "new" }) {
  return (
    <p className="whitespace-pre-wrap break-words leading-[1.85]">
      {sideOf(parts, side).map((part) =>
        part.changed ? (
          <span key={part.key} className={cn("rounded-sm", side === "old" ? "bg-diff-del text-muted-foreground line-through" : "bg-diff-add")}>
            {part.text}
          </span>
        ) : (
          <span key={part.key}>{part.text}</span>
        ),
      )}
    </p>
  )
}

/** 左右对照的容器：一行标题“改之前 / 改之后”，下面每句一行两栏。 */
function SideBySide({ rows }: { rows: readonly (readonly Segment[])[] }) {
  return (
    <div className="overflow-hidden rounded-md border bg-background">
      <div className="grid grid-cols-2 border-b px-3 py-1.5 text-meta text-muted-foreground">
        <span>改之前</span>
        <span className="border-l pl-3">改之后</span>
      </div>
      {rows.map((parts, row) => (
        <div key={row} className="grid grid-cols-2 border-b px-3 py-2 last:border-b-0">
          <div className="pr-2"><DiffText parts={parts} side="old" /></div>
          <div className="border-l pl-3"><DiffText parts={parts} side="new" /></div>
        </div>
      ))}
    </div>
  )
}

// 程序算好的逐组差异（文字修订）：每组一行，左右对照
function GroupDiff({ groups }: { groups: DiffPart[][] }) {
  return <SideBySide rows={groups} />
}

// 其余改动（移动、新建等）：前后两段文字直接按字比较，同样左右对照
function InlineDiff({ before, after }: { before: string; after: string }) {
  const segments: Segment[] = diffChars(before, after).map((part) => ({
    kind: part.added ? "add" : part.removed ? "del" : "same",
    text: part.value,
  }))
  return <SideBySide rows={[segments]} />
}

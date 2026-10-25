import { useState } from "react"
import { diffChars } from "diff"
import { Check, ChevronDown } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Progress } from "@/components/ui/progress"
import { Textarea } from "@/components/ui/textarea"
import { PageHeader } from "@/components/Section"
import { CHANGES, CHANGE_KINDS, REVIEW_RUN, isTextEffect, type Change, type ChangeKindInfo } from "@/data/sample"
import { useData, useReviewState } from "@/state/data"
import { cn } from "@/lib/utils"

const monthDay = (s: string) => {
  const [m, d] = s.slice(0, 5).split("-")
  return `${Number(m)} 月 ${Number(d)} 日`
}

export function Review() {
  const { pending, keyPending, done } = useReviewState()
  const total = CHANGES.length
  const finished = total - pending.length

  const groups = CHANGE_KINDS.map((k) => {
    const items = CHANGES.filter((c) => c.kind === k.kind)
    return { ...k, items, left: items.filter((c) => !done(c.id)) }
  }).filter((g) => g.items.length > 0)

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 md:px-8">
      <PageHeader title="待评审的改动" meta={`来自 ${monthDay(REVIEW_RUN.startedAt)}开始的复核`} />

      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="已查记录" value={`${REVIEW_RUN.checked} / ${REVIEW_RUN.total}`} />
        <Stat label="提出改动" value={String(total)} />
        <Stat label="已处理" value={`${finished} / ${total}`}>
          <Progress value={(finished / total) * 100} className="mt-3 h-1.5" />
        </Stat>
        <Stat label="关键改动" value={String(keyPending.length)} />
      </div>

      <div className="space-y-3">
        {groups.map((g) => (
          <Group key={g.kind} group={g} />
        ))}
      </div>
    </div>
  )
}

function Stat({ label, value, hint, children }: { label: string; value: string; hint?: string; children?: React.ReactNode }) {
  return (
    <div className="rounded-lg border bg-card px-4 py-3">
      <div className="text-meta text-muted-foreground">{label}</div>
      <div className="text-title font-semibold leading-tight tabular-nums">{value}</div>
      {hint && <div className="mt-1 text-meta text-muted-foreground">{hint}</div>}
      {children}
    </div>
  )
}

function Group({ group }: { group: ChangeKindInfo & { items: Change[]; left: Change[] } }) {
  const [open, setOpen] = useState(group.key && group.left.length > 0)
  const { decide } = useData()
  const canAcceptAll = group.kind === "wording" && group.left.length > 1 && group.left.every((c) => !c.problem)

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="overflow-hidden rounded-lg border bg-card">
      <CollapsibleTrigger className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-muted">
        <div className="min-w-0 flex-1">
          <div className="text-heading font-semibold leading-snug">{group.title}</div>
          <div className="text-body text-muted-foreground">{group.desc}</div>
        </div>
        <span className="shrink-0 text-body tabular-nums">
          {group.left.length ? `${group.left.length} 处待处理` : <span className="text-muted-foreground">已处理完</span>}
        </span>
        <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="divide-y border-t">
          {canAcceptAll && (
            <div className="flex items-center justify-between gap-3 bg-muted/50 px-4 py-2.5">
              <span className="text-body">这一组全部检查通过。</span>
              <Button size="sm" onClick={() => {
                group.left.forEach((c) => decide(c.id, { state: "accepted" }))
                toast.success(`已接受 ${group.left.length} 处改动`)
              }}>全部接受</Button>
            </div>
          )}
          {group.items.map((c) => (
            <ChangeRow key={c.id} change={c} />
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

function ChangeRow({ change: c }: { change: Change }) {
  const { decisions, decide, d } = useData()
  const { invalid } = useReviewState()
  const [expanded, setExpanded] = useState(false)
  const [mode, setMode] = useState<"idle" | "reject" | "edit">("idle")
  const [comment, setComment] = useState("")
  const [edited, setEdited] = useState(c.after)

  const decision = decisions[c.id]
  const isInvalid = invalid(c.id)
  const blockedBy = (c.deps ?? []).filter((dep) => decisions[dep]?.state !== "accepted")
  const depSummary = (id: string) => CHANGES.find((x) => x.id === id)?.summary ?? id

  const accept = (extra?: { chosen?: string; edited?: string }) => {
    decide(c.id, { state: "accepted", comment: comment.trim() || undefined, ...extra })
    setMode("idle")
    toast.success(extra?.chosen ? `已按你的决定保留：${extra.chosen}` : "已接受，写入了新版本")
  }

  return (
    <div className="px-4 py-3.5">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <p className="font-medium">{c.summary}</p>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 text-body">
            {isInvalid ? (
              <span className="text-warning">依赖的“{depSummary(c.deps![0])}”被拒绝，这处改动已失效</span>
            ) : c.choice ? (
              <span className="text-destructive">需要你选一个</span>
            ) : c.problem ? (
              <span className="text-destructive">{c.problem}</span>
            ) : c.kind === "wording" ? (
              <span className="inline-flex items-center gap-1 text-muted-foreground"><Check className="size-4" />检查通过</span>
            ) : null}
            <span className="text-meta text-muted-foreground">{d.byId[c.target]?.title}</span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {decision ? (
            <>
              <span className={cn("text-body", decision.state === "accepted" ? "text-primary" : "text-muted-foreground")}>
                {decision.state === "accepted" ? "已接受" : "已拒绝"}
              </span>
              <Button variant="ghost" size="sm" onClick={() => { decide(c.id, null); toast("已撤回") }}>撤回</Button>
            </>
          ) : isInvalid || c.choice || mode !== "idle" ? null : (
            <>
              <Button size="sm" disabled={blockedBy.length > 0} onClick={() => accept()}>接受</Button>
              <Button variant="outline" size="sm" onClick={() => { setMode("reject"); setExpanded(true) }}>拒绝</Button>
            </>
          )}
        </div>
      </div>

      {!decision && blockedBy.length > 0 && !isInvalid && (
        <p className="mt-1 text-meta text-muted-foreground">先接受“{depSummary(blockedBy[0])}”</p>
      )}

      {c.choice && !decision && (
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          {[c.choice.a, c.choice.b].map((opt) => (
            <button key={opt} className="rounded-md border px-3 py-2.5 text-left hover:border-primary hover:bg-accent" onClick={() => accept({ chosen: opt })}>
              保留：{opt}
            </button>
          ))}
        </div>
      )}

      {decision?.comment && (
        <p className="mt-2 rounded-md bg-muted px-3 py-2 text-body">你的意见：{decision.comment}<span className="text-muted-foreground"> · 下次复核会先读到</span></p>
      )}

      {!c.choice && (
        <button className="mt-2 text-meta text-muted-foreground hover:text-foreground" onClick={() => setExpanded((e) => !e)}>
          {expanded ? "收起对照" : "展开对照"}
        </button>
      )}

      {expanded && !c.choice && (
        <div className="mt-2 space-y-3">
          {mode === "edit" ? (
            <Textarea id={`edit-${c.id}`} value={edited} onChange={(e) => setEdited(e.target.value)} className="min-h-24 text-body" />
          ) : (
            <InlineDiff before={c.before} after={c.after} />
          )}
          <p className="text-body">
            {c.why}
            {c.cite && <> 原始记录写着“{c.cite}”。</>}
          </p>

          {mode === "reject" && (
            <div className="space-y-2">
              <Textarea id={`comment-${c.id}`} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="给下次复核的意见，可以不写。例如：这个条件是故意省略的，不要补。" className="min-h-16" />
              <div className="flex gap-2">
                <Button variant="destructive" size="sm" onClick={() => {
                  decide(c.id, { state: "rejected", comment: comment.trim() || undefined })
                  setMode("idle")
                  toast("已拒绝" + (CHANGES.some((x) => x.deps?.includes(c.id)) ? "，依赖它的改动随之失效" : ""))
                }}>确认拒绝</Button>
                <Button variant="ghost" size="sm" onClick={() => setMode("idle")}>取消</Button>
              </div>
            </div>
          )}

          {mode === "edit" && (
            <div className="space-y-2">
              <Textarea id={`edit-comment-${c.id}`} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="给下次复核的意见，可以不写。" className="min-h-16" />
              <div className="flex gap-2">
                <Button size="sm" onClick={() => accept({ edited })}>保存并接受</Button>
                <Button variant="ghost" size="sm" onClick={() => { setMode("idle"); setEdited(c.after) }}>取消</Button>
              </div>
            </div>
          )}

          {mode === "idle" && !decision && !isInvalid && isTextEffect(c.effect) && (
            <Button variant="outline" size="sm" onClick={() => setMode("edit")}>修改后接受</Button>
          )}
        </div>
      )}
    </div>
  )
}

// 单栏对照：删去的划线，加上的标底色（jsdiff 按字符比较）
function InlineDiff({ before, after }: { before: string; after: string }) {
  const parts = diffChars(before, after)
  return (
    <div className="rounded-md border bg-background px-3 py-2.5 leading-[1.85]">
      {parts.map((p, i) =>
        p.added ? (
          <ins key={i} className="rounded-sm bg-diff-add no-underline">{p.value}</ins>
        ) : p.removed ? (
          <del key={i} className="rounded-sm bg-diff-del text-muted-foreground">{p.value}</del>
        ) : (
          <span key={i}>{p.value}</span>
        ),
      )}
    </div>
  )
}

import { useEffect, useRef, useState } from "react"
import { AlertTriangle, ArrowRight, Check, ChevronLeft, ChevronRight, Clock3, CornerUpLeft, List, MessageSquare, PencilLine, Undo2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { useData } from "@/state/data"
import { isOpenStatus, type Proposal } from "@/data/types"
import { unmetDependencies, type organize } from "@/lib/reviewQueue"
import { usePersistentState } from "@/lib/usePersistentState"
import type { useDecisions } from "./useDecisions"
import { Compare } from "./Compare"
import { Evidence, RecordContext } from "./Evidence"
import { clock } from "./time"

type DetailProps = {
  p: Proposal
  model: ReturnType<typeof organize>
  actions: ReturnType<typeof useDecisions>
  index: number
  count: number
  back: () => void
  step: (delta: number) => void
  jump: (id: string) => void
  defer: () => void
  later: boolean
  navigationLocked: (locked: boolean) => void
}

export function Detail({ p, actions, model, index, count, back, step, jump, defer, later, navigationLocked }: DetailProps) {
  const { d, runs } = useData()
  const [split, setSplit] = usePersistentState("spring-diff-split", true)
  const [edit, setEdit] = useState(false)
  const [note, setNote] = useState(false)
  const [comment, setComment] = useState("")
  const [text, setText] = useState(p.after ?? "")
  const [error, setError] = useState("")
  const accept = useRef<HTMLButtonElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const { busy, undo, decide } = actions
  const open = isOpenStatus(p.status)
  const canAccept = p.status === "待处理"
  const canEdit = canAccept && p.kind === "content_revised" && p.after !== null
  const deps = unmetDependencies(p, model.byId)
  const sameRecord = model.byTarget.get(p.target)?.filter(r => r.proposal_id !== p.proposal_id) ?? []
  const related = model.dependents.get(p.proposal_id) ?? []
  const run = runs.find(r => r.run_id === p.run_id)
  const dirty = !!comment.trim() || (edit && text !== p.after)
  const status = p.decided?.auto || p.autoApplied ? "自动生效" : p.status

  useEffect(() => {
    navigationLocked(dirty)
    return () => navigationLocked(false)
  }, [dirty, navigationLocked])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || e.repeat || e.isComposing || e.shiftKey || e.altKey ||
        e.defaultPrevented || document.querySelector('[role="dialog"]') || !body.current?.getClientRects().length ||
        (e.target instanceof Element && e.target.closest("textarea, input, select, [contenteditable]"))) return
      if (!accept.current || busy || edit || note) return
      e.preventDefault()
      accept.current.click()
    }
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  }, [busy, edit, note])

  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [dirty])

  const choose = (decision: string, label: string, extra: Record<string, unknown> = {}) => {
    if (busy || !open) return
    if ((decision === "拒绝" || extra.notContradiction) && related.length > 0 &&
      !window.confirm("这会让直接依赖它的 " + related.length + " 条建议失效，可能影响后续建议。继续吗？")) return
    setError("")
    void decide(p.proposal_id, p.summary, decision, { ...extra, ...(comment.trim() ? { comment: comment.trim() } : {}) }, label,
      problem => {
        if (problem) setError(problem)
        else { setComment(""); setEdit(false); setNote(false) }
      })
  }
  const title = (id: string) => d.byId[id]?.title || id
  return <article className="flex h-full min-w-0 flex-col bg-card" aria-label="建议详情" data-review-dirty={dirty}>
    <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3 text-meta text-muted-foreground md:px-5">
      <Button variant="ghost" size="sm" onClick={back} className="review-list-return" disabled={busy}><List/>列表</Button>
      <span className="truncate">目标 · {p.goal} · {p.submitter.replace(/^agent:/, "")}{run && " · " + clock(run.started_at)}</span>
      <span className="ml-auto shrink-0 tabular-nums">{index + 1} / {count}</span>
      <Button variant="ghost" size="icon-sm" disabled={busy || index <= 0} aria-label="上一条" title="上一条 K" onClick={() => step(-1)}><ChevronLeft /></Button>
      <Button variant="ghost" size="icon-sm" disabled={busy || index >= count - 1} aria-label="下一条" title="下一条 J" onClick={() => step(1)}><ChevronRight /></Button>
    </header>
    <div ref={body} className="review-body min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="spring-enter mx-auto max-w-[960px] space-y-5 px-4 py-5 [overflow-wrap:anywhere] md:px-7 md:py-6">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
            <span className="review-tag" data-group={p.group}>{p.group}</span>
            {!open && <span>{status}</span>}<span>{p.target_title || title(p.target)}</span>
          </div>
          <h2 className="mt-2 text-[clamp(21px,3.6cqw,25px)] font-semibold leading-snug">{p.summary}</h2>
        </div>
        {p.status === "需重新检查" && <p className="text-list text-warning">记录已有新版本，下次复核需要重新检查。</p>}
        {p.status === "已失效（依赖被拒）" && <p className="text-list text-warning">前置建议已被拒绝，这条建议随之失效。</p>}
        {deps.length > 0 && <div className="rounded-lg bg-warning-soft p-3 text-list text-warning">
          先处理以下建议
          {deps.map(id => <button key={id} disabled={busy || !model.byId.has(id)} className="mt-1 flex w-full items-center gap-2 text-left font-medium hover:underline" onClick={() => jump(id)}>
            {model.byId.get(id)?.summary || id}<ArrowRight size={14} /></button>)}
        </div>}
        {!!p.check?.findings.length && <div className="flex gap-2 rounded-lg bg-warning-soft px-3 py-2 text-list text-warning">
          <AlertTriangle className="mt-1 size-4 shrink-0"/><div>{p.check.findings.map((x,i) => <p key={i}>{x}</p>)}</div>
        </div>}
        {p.choice && <div className="grid gap-3 sm:grid-cols-2">
          {[p.choice.a,p.choice.b].map(id => <section key={id} className="flex min-w-0 flex-col gap-3 rounded-lg border p-4 text-list">
            {d.byId[id] ? <RecordContext record={d.byId[id]} /> : <p>{id} · 记录不可用</p>}
            {open && <Button variant="outline" className="mt-auto" disabled={busy || !canAccept || !d.byId[id]} onClick={() => choose("二选一", "已保留「" + title(id) + "」", {keptRecord:id})}>保留这条</Button>}
          </section>)}
        </div>}
        <Compare p={p} split={split} onSplit={setSplit}/>
        {edit && open && <div>
          <label htmlFor="review-edit" className="mb-2 block text-body font-semibold">修改建议文字</label>
          <Textarea id="review-edit" autoFocus value={text} onChange={e => setText(e.target.value)} className="min-h-32 text-body" />
        </div>}
        <Evidence p={p}/>
        {sameRecord.length > 0 && <details className="rounded-lg bg-muted/60 px-3 py-2 text-list">
          <summary className="cursor-pointer font-medium">同一记录还有 {sameRecord.length} 条待处理建议</summary>
          {sameRecord.map(other => <button key={other.proposal_id} onClick={() => jump(other.proposal_id)} className="mt-2 flex w-full items-center justify-between gap-3 text-left text-primary hover:underline">
            {other.summary}<ArrowRight className="size-4 shrink-0"/></button>)}
        </details>}
        {related.length > 0 && <details className="text-list"><summary className="cursor-pointer text-warning">{related.length} 条待处理建议依赖此项</summary>
          {related.map(child => <button key={child.proposal_id} onClick={() => jump(child.proposal_id)} className="mt-2 block text-left hover:underline">{child.summary}</button>)}
        </details>}
        {p.decided?.comment && <p className="rounded-lg bg-muted p-3 text-list">我的意见 · {p.decided.comment}</p>}
      </div>
    </div>
    <footer className="shrink-0 border-t bg-card px-3 py-3 md:px-5">
      {error && <p role="alert" className="mb-2 text-list text-destructive">{error}</p>}
      {open && note && <Textarea autoFocus placeholder="留给下次复核的意见，随决定提交" aria-label="评审意见" className="mb-3 max-h-28 min-h-16" value={comment} onChange={e => setComment(e.target.value)}/>}
      <div className="flex flex-wrap items-center gap-1.5">
        {p.decided ? <>
          <span className="mr-auto text-list text-muted-foreground">{status}</span>
          <Button variant="outline" disabled={busy} onClick={() => void undo(p.decided!.decision_id, p.summary)}><Undo2/>撤回</Button>
        </> : !open ? <span className="text-list text-muted-foreground">{status}</span> : <>
          {!edit && <Button variant="ghost" size="sm" disabled={busy} title={later ? "移回待处理" : "稍后看 H"} onClick={defer}>
            {later ? <CornerUpLeft/> : <Clock3/>}{later ? "移回待处理" : "稍后"}</Button>}
          <Button variant={note || comment ? "secondary" : "ghost"} size="icon-sm" title="留意见" aria-label="留意见" disabled={busy} onClick={() => setNote(!note)}><MessageSquare/></Button>
          <span className="flex-1"/>
          {edit ? <>
            <Button variant="ghost" disabled={busy} onClick={() => {setEdit(false);setText(p.after ?? "");setError("")}}>取消修改</Button>
            <Button disabled={busy || !text.trim() || !canEdit} onClick={() => choose("修改后接受", "已按修改后的文字接受", {editedValue:text})}><Check/>保存并接受</Button>
          </> : p.choice ? <Button variant="outline" disabled={busy || !canAccept} onClick={() => choose("二选一","已标记为不矛盾",{notContradiction:true})}>两条都对，不矛盾</Button> :
          <>
            {canEdit && <Button variant="ghost" size="sm" disabled={busy} onClick={() => setEdit(true)}><PencilLine/>修改</Button>}
            <Button variant="outline" disabled={busy} onClick={() => choose("拒绝","已拒绝")}><X/>拒绝</Button>
            <Button ref={accept} title="接受当前建议 Ctrl + Enter" disabled={busy || !canAccept} onClick={() => choose("接受","已接受")}><Check/>接受</Button>
          </>}
        </>}
      </div>
    </footer>
  </article>
}

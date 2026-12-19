import { useEffect, useMemo, useState } from "react"
import { CheckCheck, Clock3, History, Inbox, Layers, Search, X } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { REVIEW_GROUPS, type Proposal } from "@/data/types"
import { reasonOf } from "@/lib/api"
import { availableBatches, batchMatches, filterQueue, organize, type Batch, type Bucket, type Filter } from "@/lib/reviewQueue"
import { usePersistentState } from "@/lib/usePersistentState"
import { useData } from "@/state/data"
import { cn } from "@/lib/utils"
import { Detail } from "./review/Detail"
import { Compare } from "./review/Compare"
import { Timeline } from "./review/Timeline"
import { QueueList } from "./review/QueueList"
import { useDecisions } from "./review/useDecisions"

const tabs = ["待处理", "稍后看", "历史"] as const

export function Review() {
  const { proposals, runs, loaded, error, refresh } = useData()
  const [laterIds, setLaterIds] = usePersistentState<string[]>("spring-review-later", [])
  const later = useMemo(() => new Set(laterIds), [laterIds])
  const model = useMemo(() => organize(proposals, later), [proposals, later])
  const { buckets, pending } = model
  const [tab, setTab] = useState<Bucket>("待处理")
  const [filter, setFilter] = useState<Filter>("全部类型")
  const [query, setQuery] = useState("")
  const [cursor, setCursor] = useState({id: "", index: 0})
  const [showList, setShowList] = useState(false)
  const [timeline, setTimeline] = useState(false)
  const [preview, setPreview] = useState<Batch | null>(null)
  const [dirty, setDirty] = useState(false)
  const actions = useDecisions()
  const { busy, closure, setClosure, undo } = actions
  const rows = useMemo(() => filterQueue(buckets[tab], filter, query), [buckets, tab, filter, query])
  const batches = useMemo(() => tab === "待处理" ? availableBatches(pending, rows) : [], [pending, rows, tab])
  const found = rows.findIndex(p => p.proposal_id === cursor.id)
  const index = found >= 0 ? found : Math.min(cursor.index, rows.length - 1)
  const current: Proposal | undefined = rows[index]
  const keyCount = pending.filter(p => p.group === "涉及你的决定" || p.group === "含义变动").length
  const filtered = filter !== "全部类型" || query !== ""
  const previewValid = preview && batches.some(item => batchMatches(item, preview))

  useEffect(() => {
    if (current && (cursor.id !== current.proposal_id || cursor.index !== index)) {
      setCursor({id: current.proposal_id, index})
    }
  }, [current, cursor, index])

  const leave = () => !busy && (!dirty || window.confirm("有尚未提交的修改或意见，放弃后离开吗？"))
  const choose = (i: number) => {
    if (!rows[i] || (i !== index && !leave())) return
    setCursor({id: rows[i].proposal_id, index:i})
    setShowList(false)
  }
  const switchTo = (next: Bucket, id = "") => {
    if (!leave()) return
    setTab(next)
    setQuery("")
    setFilter("全部类型")
    setCursor({id, index: 0})
    setShowList(false)
  }
  const jump = (id: string) => {
    const target = tabs.find(key => buckets[key].some(p => p.proposal_id === id))
    if (target) switchTo(target, id)
    else toast("该建议已被取代，请查看最新记录")
  }
  const defer = () => {
    if (!current || tab === "历史" || !leave()) return
    const id = current.proposal_id
    const activeIds = new Set(pending.map(p => p.proposal_id))
    setLaterIds(prev => (later.has(id) ? prev.filter(x => x !== id) : [...prev, id]).filter(x => activeIds.has(x)))
    toast(later.has(id) ? "已移回待处理" : "已移到稍后看，未提交决定")
  }

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || busy || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ||
        (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]")) ||
        document.querySelector('[role="dialog"]')) return
      const k = e.key.toLowerCase()
      if (k === "j" || k === "k") {
        e.preventDefault()
        choose(index + (k === "j" ? 1 : -1))
      } else if (k === "h" && !e.repeat && !showList) {
        e.preventDefault()
        defer()
      }
    }
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  })

  const acceptBatch = async () => {
    if (!preview || !previewValid || busy) return
    await actions.send(preview.name, { group: preview.group, proposal_ids: preview.items.map(x => x.proposal_id) }, result => {
      if (result.ok) {
        setPreview(null)
        toast.success("本批已处理，可在历史中逐条撤回")
      } else toast.error(reasonOf(result))
    }, preview)
  }

  return <div data-view="review" className="spring-enter flex h-full min-h-0 flex-col bg-card">
    <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-2 border-b px-3 py-2 md:gap-x-4 md:px-6">
      <h1 className="text-[20px] font-semibold leading-7">评审</h1>
      <span className="text-meta text-muted-foreground" aria-live="polite">待定 {pending.length} 条</span>
      {keyCount > 0 && <button aria-pressed={filter === "关键改动"} className={cn("rounded-md px-2 py-1 text-meta font-medium", filter === "关键改动" ? "bg-primary text-primary-foreground" : "bg-warning-soft text-warning")}
        title="切换关键改动筛选" onClick={() => {
          if (!leave()) return
          const next = filter === "关键改动" ? "全部类型" : "关键改动"
          const remaining = filterQueue(buckets.待处理, "关键改动", "")
          setTab(next === "关键改动" && !remaining.length ? "稍后看" : "待处理")
          setQuery("")
          setFilter(next)
          setCursor({ id: "", index: 0 })
          setShowList(false)
        }}>关键 {keyCount} 条</button>}
      <div className="ml-auto flex items-center gap-2">
        {!!runs.length && <Button size="sm" variant="ghost" className="px-1.5" onClick={() => setTimeline(true)}><History/>复核进度</Button>}
      </div>
    </div>
    {error && <div role="alert" className="bg-destructive-soft px-4 py-1 text-list text-destructive">{error} <button className="underline" onClick={() => void refresh()}>重试</button></div>}
    <div className="review-layout min-h-0 flex-1" data-list={showList || !current}>
      <section className="review-list min-h-0 min-w-0 flex-col border-r bg-background">
        <div className="shrink-0 border-b px-3 pb-3 pt-2">
          <div className="mb-2 flex justify-between gap-1">
            {tabs.map(key => <button key={key} aria-pressed={key === tab} onClick={() => switchTo(key)}
              className={cn("flex min-w-0 items-center gap-1 rounded-md px-2 py-1.5 text-list transition-colors", key === tab ? "bg-card font-semibold text-primary shadow-xs" : "text-muted-foreground hover:bg-muted")}>
              {key}<span className="text-[13px] tabular-nums">{buckets[key].length}</span>
            </button>)}
          </div>
          <div className="flex items-center gap-1.5">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border bg-card px-2 focus-within:ring-2 focus-within:ring-primary/30">
              <Search className="size-4 shrink-0 text-muted-foreground"/>
              <input value={query} aria-label="搜索建议" placeholder="搜索建议" disabled={busy || dirty}
                onChange={e => { setQuery(e.target.value); setCursor({id:"",index:0}) }}
                className="h-8 w-full min-w-0 text-list outline-none"/>
              {query && <button disabled={busy || dirty} aria-label="清空搜索" onClick={() => setQuery("")}><X size={14}/></button>}
            </div>
            <select aria-label="筛选建议" className="h-[34px] max-w-[116px] rounded-md border bg-card px-1 text-meta" value={filter} disabled={busy || dirty}
              onChange={e => { setFilter(e.target.value as Filter); setCursor({id:"",index:0}) }}>
              <option>全部类型</option>
              {tab !== "历史" && <option>关键改动</option>}
              {REVIEW_GROUPS.map(g => <option key={g.group} title={g.desc}>{g.group}</option>)}
              <option>{tab === "历史" ? "自动生效" : "有前置条件"}</option>
            </select>
          </div>
        </div>
        {batches.map(batch => <button key={batch.group} disabled={busy || dirty} className="flex shrink-0 items-center gap-2 border-b px-4 py-2 text-left text-meta font-medium text-primary hover:bg-accent"
          onClick={() => setPreview(batch)}><Layers size={15}/>预览 {batch.items.length} 条{batch.name === "accept_group" ? "位置变动" : "简介改写"}</button>)}
        {current ? <QueueList rows={rows} index={index} choose={choose} busy={busy}/> :
          <div className="p-6 text-center text-list text-muted-foreground">
            {!loaded ? "正在读取…" : filtered ? "没有匹配的建议" : tab === "待处理" ? "待处理列表已清空" : tab === "稍后看" ? "没有暂存的建议" : "还没有历史记录"}
            {filtered && <button className="mt-2 block w-full text-primary" onClick={() => switchTo(tab)}>清除筛选</button>}
          </div>}
        <div className="review-keys shrink-0 items-center justify-between border-t px-4 py-3 text-xs text-muted-foreground">
          <span><kbd>J</kbd> <kbd>K</kbd> 切换</span><span><kbd>H</kbd> 稍后</span><span><kbd>Ctrl ↵</kbd> 接受</span>
        </div>
      </section>
      <div className="review-right min-h-0 min-w-0">
        {current ? <Detail key={current.proposal_id} p={current} model={model} actions={actions} index={index} count={rows.length}
          back={() => setShowList(true)} step={delta => choose(index + delta)} jump={jump} defer={defer} later={later.has(current.proposal_id)}
          navigationLocked={setDirty}/> :
          <div className="grid h-full place-content-center justify-items-center gap-3 px-6 text-center">
            {filtered ? <Search className="size-8 text-muted-foreground"/> : tab === "待处理" && !pending.length ? <CheckCheck className="size-9 text-primary"/> : <Inbox className="size-9 text-primary"/>}
            <h2 className="text-heading font-semibold">{!loaded ? "正在读取…" : filtered ? "没有匹配的建议" : tab === "待处理" && !pending.length ? "没有待评审的改动" : "这里暂时没有建议"}</h2>
            {!filtered && !!buckets.稍后看.length && tab === "待处理" && <Button variant="outline" onClick={() => switchTo("稍后看")}><Clock3/>继续看暂存的 {buckets.稍后看.length} 条</Button>}
            {!filtered && !!buckets.历史.length && tab !== "历史" && <Button variant="ghost" onClick={() => switchTo("历史")}><History/>查看历史</Button>}
            {!proposals.length && loaded && <p className="max-w-sm text-list text-muted-foreground">在新的 Agent 对话里说“复核一下 Info Spring”，建议会出现在这里。</p>}
          </div>}
      </div>
    </div>
    <Dialog open={timeline} onOpenChange={setTimeline}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>复核进度</DialogTitle><DialogDescription>按轮次查看检查范围、待处理建议和自动生效的改动。</DialogDescription></DialogHeader>
        <Timeline runs={runs}/>
      </DialogContent>
    </Dialog>
    <Dialog open={!!preview} onOpenChange={o => !o && !busy && setPreview(null)}>
      <DialogContent className="flex max-h-[86dvh] flex-col sm:max-w-3xl">
        <DialogHeader><DialogTitle>确认这 {preview?.items.length} 条{preview?.group}</DialogTitle>
          <DialogDescription>{preview?.name === "accept_group" ? "仅涉及位置或关联调整。" : "正文仍保留被删细节，请检查新增表述。"}请先核对下面每条改动。</DialogDescription></DialogHeader>
        <div className="min-h-0 space-y-4 overflow-auto">{preview?.items.map(p => <div key={p.proposal_id} className="space-y-1">
          <h3 className="font-medium">{p.summary}</h3><p className="text-list text-muted-foreground">{p.target_title} · {p.reason}</p><Compare p={p} split/>
        </div>)}</div>
        {!previewValid && <p role="alert" className="text-warning">队列已变化，请关闭后重新预览。</p>}
        <DialogFooter><Button variant="outline" onClick={() => setPreview(null)} disabled={busy}>取消</Button>
          <Button disabled={!previewValid || busy} onClick={() => void acceptBatch()}>接受这 {preview?.items.length} 条</Button></DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={!!closure} onOpenChange={o => !o && setClosure(null)}>
      <DialogContent className="max-h-[85dvh] overflow-auto">
        <DialogHeader><DialogTitle>撤回「{closure?.title}」会同时撤回以下改动</DialogTitle>
          <DialogDescription>这些内容依赖这项决定，请核实范围。</DialogDescription></DialogHeader>
        <ul className="space-y-2 text-list">{closure?.items.map((item, i) => <li key={i}>{item.kind} · {item.text}</li>)}</ul>
        <DialogFooter><Button variant="ghost" onClick={() => setClosure(null)}>取消</Button>
          <Button variant="destructive" disabled={busy} onClick={() => closure && void undo(closure.id, closure.title, closure.seqs)}>一起撤回</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
}

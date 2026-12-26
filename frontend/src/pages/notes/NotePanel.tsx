import { useEffect, useRef, useState } from "react"
import { BookOpen, ChevronRight, FileText, ListTree, Network, X } from "lucide-react"
import { reference, type NoteInfo, type Target } from "@/lib/noteDocument"
import { useData } from "@/state/data"
import { cn } from "@/lib/utils"
import { excerptOf, matchName } from "@/lib/search"
import { indexMessage, useSearch } from "@/lib/useSearch"

function Suggestions({ id, rev, refs, incoming, follow }: {
  id: string; rev: number; refs: Target[]; incoming: string[]; follow: (target: Target) => void
}) {
  const request = useSearch("/api/notes/related?note_id=" + encodeURIComponent(id) + "&rev=" + rev, true, 250)
  const skip = new Set([...refs.map(reference), ...incoming.map(id => reference({ kind: "note", id }))])
  const result = request?.data
  const hits = result?.hits.filter(h => h.kind !== "source" && !skip.has(reference({ kind: h.kind, id: h.id }))).slice(0, 5) ?? []
  return <>
    <h3 className="mt-4 border-t px-2 pt-4 pb-1.5 text-meta font-medium text-muted-foreground">可能相关</h3>
    {!request && <p role="status" className="px-2 text-meta text-muted-foreground">正在查找…</p>}
    {request?.error && <p className="px-2 text-meta text-muted-foreground">暂时无法获取建议</p>}
    {result && !hits.length && <p className="px-2 text-meta text-muted-foreground">还没找到相近的内容。</p>}
    {hits.map(hit => {
      if (hit.kind === "source") return null
      const target = { kind: hit.kind, id: hit.id }
      const Icon = target.kind === "note" ? FileText : BookOpen
      const detail = excerptOf(hit)
      return <button key={reference(target)} onClick={() => follow(target)} className="my-1 block w-full rounded-lg p-2 text-left hover:bg-muted">
        <span className="flex items-center gap-1.5 text-list font-medium">
          <Icon className="size-4 shrink-0 text-primary"/><span className="truncate">{hit.title || "无标题笔记"}</span>
        </span>
        {detail && <span className="mt-1 line-clamp-2 text-meta break-words text-muted-foreground">{detail}</span>}
        <span className="mt-1 block text-[13px] text-primary">{matchName(hit)}</span>
      </button>
    })}
    {result && <p className="mt-2 px-2 text-[13px] leading-5 text-muted-foreground">{indexMessage(result) || "基于已保存内容推荐，不会自动添加引用。"}</p>}
  </>
}

export type Panel = "outline" | "links"
export function NotePanel({ mode, setMode, id, info, folded, hidden, toggle, top, jump, follow }: {
  mode: Panel; setMode: (mode: Panel | null) => void; id: string; info: NoteInfo; folded: Set<string>; hidden: Set<string>
  toggle: (id: string) => void; top: React.RefObject<HTMLDivElement | null>; jump: (id: string) => void; follow: (target: Target) => void
}) {
  const { noteLinks, notes, d } = useData()
  const incoming = noteLinks.incoming.get(reference({kind: "note", id})) ?? []
  const baseLevel = info.headings.some(h => h.level === 1) ? 1 : 2
  const [active, setActive] = useState("")
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = top.current
    if (!element || mode !== "outline") return
    const elements = new Map(Array.from(element.querySelectorAll<HTMLElement>(".bn-block-outer[data-id]"), el => [el.dataset.id, el]))
    const nodes = info.headings.filter(h => !hidden.has(h.id)).map(h => elements.get(h.id)).filter((n): n is HTMLElement => !!n)
    let frame = 0
    function track() {
      frame = 0
      const y = element!.getBoundingClientRect().top + 72
      let left = 0, right = nodes.length
      while (left < right) {
        const mid = Math.floor((left + right) / 2)
        if (nodes[mid].getBoundingClientRect().top <= y) left = mid + 1
        else right = mid
      }
      const bottom = element!.scrollTop > 0 && element!.scrollTop + element!.clientHeight >= element!.scrollHeight - 2
      setActive(nodes[bottom ? nodes.length - 1 : Math.max(0,left - 1)]?.dataset.id ?? "")
    }
    const update = () => { if (!frame) frame = requestAnimationFrame(track) }
    update()
    element.addEventListener("scroll", update)
    const observer = new ResizeObserver(update)
    observer.observe(element)
    const paper = element.querySelector(".note-paper")
    if (paper) observer.observe(paper)
    return () => { element.removeEventListener("scroll", update); observer.disconnect(); cancelAnimationFrame(frame) }
  }, [mode, info, top, hidden])

  useEffect(() => {
    panel.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" })
  }, [active])
  function link(target: Target) {
    const title = target.kind === "note" ? notes.find(n => n.id === target.id)?.title : d.byId[target.id]?.title
    return <button key={reference(target)} onClick={() => follow(target)} disabled={title === undefined}
      className="flex w-full items-start gap-2 rounded-md px-2 py-2 text-left text-list leading-5 hover:bg-muted disabled:text-muted-foreground">
      {target.kind === "note" ? <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground"/> : <BookOpen className="mt-0.5 size-4 shrink-0 text-primary"/>}
      <span className="break-all">{title === undefined ? "引用目标已不可用" : title || "无标题笔记"}</span>
    </button>
  }
  return <>
    <button className="note-scrim absolute inset-0 z-10 bg-black/15" aria-label="关闭侧面板" onClick={() => setMode(null)}/>
    <aside className="note-panel flex min-h-0 shrink-0 flex-col overflow-hidden border-l bg-background" aria-label="笔记辅助面板">
      <div className="flex shrink-0 items-center gap-1 px-3 pt-4 pb-3">
        {(["outline", "links"] as const).map((tab,i) => <button key={tab} aria-pressed={tab === mode} onClick={() => setMode(tab)}
          className={cn("flex items-center gap-1.5 rounded-md px-2 py-1.5 text-list", tab === mode ? "bg-accent font-medium text-accent-foreground" : "text-muted-foreground hover:bg-muted")}>
          {i === 0 ? <ListTree size={14}/> : <Network size={14}/>}{i === 0 ? "大纲" : "关联"}</button>)}
        <button className="ml-auto rounded p-1 text-muted-foreground hover:bg-muted" aria-label="关闭面板" onClick={() => setMode(null)}><X size={15}/></button>
      </div>
      <div ref={panel} className="min-h-0 flex-1 overflow-y-auto px-3 pb-6">
        {mode === "outline" ? <>
          {!info.headings.length && <p className="px-2 pt-2 text-meta text-muted-foreground">行首输入 # 加空格创建标题，章节会显示在这里。</p>}
          {info.headings.map((h,i) => {
            if (hidden.has(h.id)) return null
            const canFold = (info.headings[i+1]?.index ?? info.ids.length) > h.index + 1 || info.headings[i+1]?.level > h.level
            return <div key={h.id} className={cn("my-0.5 flex items-center rounded-md hover:bg-muted", h.level <= baseLevel ? "text-list font-medium" : "text-meta text-muted-foreground", active === h.id && "bg-accent font-medium text-accent-foreground")} style={{paddingLeft: Math.max(0, h.level - baseLevel) * 14}}>
              {canFold ? <button onClick={() => toggle(h.id)} className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:bg-card" aria-label={(folded.has(h.id) ? "展开 " : "折叠 ") + h.title} aria-expanded={!folded.has(h.id)}>
                <ChevronRight size={13} className={cn("transition-transform", !folded.has(h.id) && "rotate-90")}/></button> : <span className="w-6 shrink-0"/>}
              <button className="min-w-0 flex-1 truncate py-1.5 pr-2 text-left" title={h.title} aria-current={active === h.id} onClick={() => jump(h.id)}>{h.title}</button>
            </div>
          })}
        </> : <>
          <h3 className="px-2 py-1.5 text-meta font-medium text-muted-foreground">本文引用 · {info.refs.length}</h3>
          {info.refs.map(link)}
          {!info.refs.length && <p className="px-2 py-1 text-meta text-muted-foreground">在正文输入 [[ 插入引用。</p>}
          <h3 className="mt-4 border-t px-2 pt-4 pb-1.5 text-meta font-medium text-muted-foreground">提到本文的笔记 · {incoming.length}</h3>
          {incoming.map(id => link({ kind: "note", id }))}
          {!incoming.length && <p className="px-2 py-1 text-meta text-muted-foreground">还没有笔记引用本文。</p>}
          <Suggestions id={id} rev={notes.find(note => note.id === id)?.rev ?? 0} refs={info.refs} incoming={incoming} follow={follow}/>
        </>}
      </div>
    </aside>
  </>
}

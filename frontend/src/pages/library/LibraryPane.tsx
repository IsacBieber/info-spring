import { useEffect, useState } from "react"
import { ChevronRight, Focus, ListTree, Network } from "lucide-react"
import { Checkbox } from "@/components/ui/checkbox"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { BAR, CollapseButton } from "@/components/PaneButtons"
import { TrustDot } from "@/components/TrustDot"
import { useData } from "@/state/data"
import { useUi, type LibraryView } from "@/state/ui"
import { cn } from "@/lib/utils"

// 资料页的目录栏：目录 / 图切换、显示旧记录、记录树、没挂在树上的记录
export function LibraryPane() {
  const { d } = useData()
  const { currentRecord: current, openRecord, libraryView, setLibraryView, focus, setFocus, setDrawerOpen } = useUi()
  const [showOld, setShowOld] = useState(false)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const oldCount = Object.values(d.byId).filter((r) => r.supersededBy).length
  const tops = focus ? [focus] : d.roots

  // 当前记录所在的路径自动展开
  useEffect(() => {
    const path = d.ancestors(current).map((a) => a.id)
    setExpanded((e) => ({ ...e, ...Object.fromEntries(path.map((id) => [id, true])) }))
  }, [current, d])

  const node = (id: string, depth: number) => {
    const r = d.byId[id]
    const kids = (d.children[id] ?? []).filter((k) => showOld || d.isCurrent(k))
    const isOpen = expanded[id] ?? depth < 2
    return (
      <div key={id}>
        <div
          className={cn("group flex items-center gap-1.5 rounded-md pr-1 text-list leading-snug", current === id ? "bg-accent text-accent-foreground" : "hover:bg-muted")}
          style={{ paddingLeft: 4 + depth * 14 }}
        >
          <button
            className={cn("grid size-5 shrink-0 place-items-center text-muted-foreground", !kids.length && "invisible")}
            aria-label={isOpen ? "收起" : "展开"}
            onClick={() => setExpanded((e) => ({ ...e, [id]: !isOpen }))}
          >
            <ChevronRight className={cn("size-3.5 transition-transform", isOpen && "rotate-90")} />
          </button>
          <button className="flex min-w-0 flex-1 items-center gap-2 py-[5px] text-left" onClick={() => openRecord(id)}>
            {!r.root && <TrustDot trust={r.trust} />}
            <span className={cn("truncate", r.root && "font-semibold", r.supersededBy && "text-muted-foreground line-through")}>{r.title}</span>
            {r.decision && <span className="shrink-0 text-badge text-muted-foreground/80">决定</span>}
          </button>
          {kids.length > 0 && depth > 0 && (
            <button
              className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground opacity-0 hover:bg-card hover:text-primary focus-visible:opacity-100 group-hover:opacity-100"
              title="以它为中心展开"
              aria-label="以它为中心展开"
              onClick={() => setFocus(id)}
            >
              <Focus className="size-3.5" />
            </button>
          )}
        </div>
        {isOpen && kids.map((k) => node(k, depth + 1))}
      </div>
    )
  }

  return (
    <div className="flex min-h-0 w-full flex-col">
      <div className={cn("flex items-center gap-2 px-3", BAR)}>
        <Tabs value={libraryView} onValueChange={(v) => { setLibraryView(v as LibraryView); setDrawerOpen(false) }} className="flex-1">
          <TabsList className="grid h-8 w-full grid-cols-2">
            <TabsTrigger value="tree"><ListTree className="size-4" />目录</TabsTrigger>
            <TabsTrigger value="graph"><Network className="size-4" />图</TabsTrigger>
          </TabsList>
        </Tabs>
        <CollapseButton />
      </div>
      {/* 被新记录取代的旧记录默认不显示；一条都没有时连开关也不显示 */}
      {oldCount > 0 && (
        <label className="flex cursor-pointer items-center gap-1.5 border-b px-4 py-2 text-meta text-muted-foreground" title="记录被新记录取代后，默认不在目录里显示">
          <Checkbox checked={showOld} onCheckedChange={(v) => setShowOld(!!v)} id="show-old" />
          显示被取代的记录（{oldCount} 条）
        </label>
      )}
      {focus && (
        <div className="border-b bg-muted px-4 py-2 text-meta text-muted-foreground">
          <button className="text-primary underline-offset-4 hover:underline" onClick={() => setFocus(null)}>全部</button>
          {d.ancestors(focus).map((a) => (
            <span key={a.id}>
              {" / "}
              <button className={cn(a.id === focus ? "text-foreground" : "hover:underline")} onClick={() => setFocus(a.root ? null : a.id)}>{a.title}</button>
            </span>
          ))}
        </div>
      )}
      <nav className="min-h-0 flex-1 overflow-auto p-2">
        {tops.map((id) => node(id, 0))}
        {!focus && d.orphans.length > 0 && (
          <>
            <div className="px-2 pt-4 pb-1 text-meta text-muted-foreground">没有挂在树上的记录</div>
            {d.orphans.map((id) => node(id, 0))}
          </>
        )}
      </nav>
    </div>
  )
}

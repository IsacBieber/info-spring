import { Suspense, useEffect, useState } from "react"
import icon from "@/assets/info-spring.png"
import { PanelLeftClose, PanelLeftOpen, Search } from "lucide-react"
import { Toaster } from "@/components/ui/sonner"
import { SearchDialog } from "@/components/SearchDialog"
import { DraftNotice } from "@/components/DraftNotice"
import { BAR, GLIDE } from "@/components/PaneButtons"
import { PAGES, pageDef, type PageDef, type PageId } from "@/app/pages"
import { PaneHost } from "@/app/PaneHost"
import { useReviewState } from "@/state/data"
import { useUi } from "@/state/ui"
import { useMediaQuery } from "@/lib/useMediaQuery"
import { usePersistentState } from "@/lib/usePersistentState"
import { cn } from "@/lib/utils"

export default function App() {
  const { page, go, notebook, search, setSearch } = useUi()
  const writing = page === "notes" && notebook.writing
  const { pending } = useReviewState()
  const narrow = useMediaQuery("(max-width: 1120px)")
  const setSearchOpen = (open: boolean) => setSearch(open ? {} : null)
  const [navCollapsed, setNavCollapsed] = usePersistentState("info-spring-nav-collapsed", false)
  // 进入有目录栏的页面时主导航收成图标栏，保证同时只有一个宽侧栏；在这类页面里也可临时展开
  const [navPeek, setNavPeek] = useState(false)
  const def = pageDef(page)
  const ownPane = !!def.Pane || (page === "review" && narrow)

  useEffect(() => setNavPeek(false), [page])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.isComposing && !e.repeat && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault()
        setSearch(o => o ? null : {})
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [setSearch])

  const rail = ownPane ? !navPeek : navCollapsed
  const toggle = () => (ownPane ? setNavPeek((o) => !o) : setNavCollapsed((c) => !c))
  const badge = (id: string) => (id === "review" && pending.length > 0 ? pending.length : 0)

  // 收起时图标位置不变，只有文字淡出、宽度连续变化
  const label = (text: string) => (
    <span className={cn("overflow-hidden whitespace-nowrap transition-opacity", GLIDE, rail ? "opacity-0" : "opacity-100")}>{text}</span>
  )

  const navButton = (p: PageDef) => {
    const Icon = p.icon
    const active = page === p.id
    const count = badge(p.id)
    return (
      <button
        key={p.id}
        onClick={() => go(p.id as PageId)}
        aria-label={p.label}
        aria-current={active ? "page" : undefined}
        title={rail ? p.label : undefined}
        className={cn(
          "relative flex h-11 items-center gap-3 rounded-lg px-[10px] text-[16px] font-medium transition-colors",
          active ? "bg-card text-accent-foreground shadow-xs ring-1 ring-inset ring-border/60" : "text-muted-foreground hover:bg-card hover:text-foreground",
        )}
      >
        <Icon className="size-5 shrink-0" />
        {label(p.label)}
        {count > 0 && (
          <span className={cn("absolute rounded-full bg-destructive px-1.5 text-badge leading-[18px] text-white tabular-nums transition-all dark:text-black", GLIDE, rail ? "top-0 right-0" : "top-[12px] right-2.5")}>
            {count}
          </span>
        )}
      </button>
    )
  }

  const Main = def.Main

  return (
    <div className="flex h-full flex-col md:flex-row">
      {!writing && <aside className={cn("hidden shrink-0 flex-col gap-1.5 overflow-hidden border-r bg-sidebar px-3 pb-3 transition-[width] md:flex", GLIDE)} style={{ width: rail ? 64 : 206 }}>
        <div className={cn("-mx-3 mb-2 flex items-center gap-2 px-3", BAR)}>
          <button onClick={toggle} aria-label={rail ? "展开侧栏" : "收起侧栏"} title={rail ? "展开侧栏" : "收起侧栏"} className="group relative grid size-10 shrink-0 place-items-center rounded-md hover:bg-accent">
            <img src={icon} alt="" className="size-[30px] group-hover:hidden" />
            {rail ? <PanelLeftOpen className="hidden size-4 group-hover:block"/> : <PanelLeftClose className="hidden size-4 group-hover:block"/>}
          </button>
          <span className={cn("overflow-hidden whitespace-nowrap text-[19px] font-semibold tracking-tight transition-opacity", GLIDE, rail ? "opacity-0" : "opacity-100")}>Info Spring</span>
        </div>
        <button onClick={() => setSearchOpen(true)} aria-label="搜索" title="搜索 (Ctrl+K)" className="mb-2 flex h-10 shrink-0 items-center gap-3 rounded-lg border bg-card px-[11px] text-list text-muted-foreground shadow-xs hover:border-primary/50">
          <Search className="size-[17px] shrink-0" />
          {label("搜索")}
          {!rail && <kbd className="ml-auto whitespace-nowrap">Ctrl K</kbd>}
        </button>
        {PAGES.filter((p) => p.placement === "main").map(navButton)}
        <div className="flex-1" />
        {PAGES.filter((p) => p.placement === "bottom").map(navButton)}
      </aside>}

      {!writing && <PaneHost />}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <DraftNotice />
        <main key={page} className="min-h-0 min-w-0 flex-1 overflow-auto">
          <Suspense fallback={<p className="p-6 text-muted-foreground" role="status">正在载入…</p>}>
            <Main />
          </Suspense>
        </main>
      </div>

      {!writing && <nav className="flex justify-around border-t bg-card px-1 pt-1.5 pb-[calc(6px+env(safe-area-inset-bottom))] md:hidden">
        <button aria-label="搜索" onClick={() => setSearchOpen(true)} className="flex flex-col items-center gap-0.5 px-2 py-1.5 text-xs text-muted-foreground"><Search size={18}/>搜索</button>
        {PAGES.map((p) => {
          const Icon = p.icon
          const active = page === p.id
          const count = badge(p.id)
          return (
            <button key={p.id} onClick={() => go(p.id)} aria-current={active ? "page" : undefined}
              className={cn("relative flex flex-col items-center gap-0.5 rounded-md px-2 py-1.5 text-xs font-medium", active ? "bg-accent text-accent-foreground" : "text-muted-foreground")}>
              <Icon className="size-[18px]" />
              {p.label}
              {count > 0 && <span className="absolute -top-0.5 right-1 rounded-full bg-destructive px-1.5 text-badge leading-[18px] text-white dark:text-black">{count}</span>}
            </button>
          )
        })}
      </nav>}

      <SearchDialog key={search?.notes ? "notes" : "global"} open={!!search} noteQuery={search?.notes} onOpenChange={setSearchOpen} />
      <Toaster position={page === "review" ? "bottom-left" : "top-right"} mobileOffset={{bottom: 138, left: 12, right: 12}} closeButton />
    </div>
  )
}

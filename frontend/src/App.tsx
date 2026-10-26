import { Suspense, useEffect, useState } from "react"
import { ChevronsLeft, ChevronsRight, Search } from "lucide-react"
import { Toaster } from "@/components/ui/sonner"
import { SearchDialog } from "@/components/SearchDialog"
import { BAR, GLIDE } from "@/components/PaneButtons"
import { PAGES, pageDef, type PageDef, type PageId } from "@/app/pages"
import { PaneHost } from "@/app/PaneHost"
import { useReviewState } from "@/state/data"
import { useUi } from "@/state/ui"
import { usePersistentState } from "@/lib/usePersistentState"
import { cn } from "@/lib/utils"

export default function App() {
  const { page, go } = useUi()
  const { pending } = useReviewState()
  const [searchOpen, setSearchOpen] = useState(false)
  const [navCollapsed, setNavCollapsed] = usePersistentState("info-spring-nav-collapsed", false)
  // 进入有目录栏的页面时主导航收成图标栏，保证同时只有一个宽侧栏；在这类页面里也可临时展开
  const [navPeek, setNavPeek] = useState(false)
  const def = pageDef(page)
  const ownPane = !!def.Pane

  useEffect(() => setNavPeek(false), [page])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault()
        setSearchOpen((o) => !o)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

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
        aria-current={active ? "page" : undefined}
        title={rail ? p.label : undefined}
        className={cn(
          "relative flex h-9 items-center gap-3 rounded-md px-[11px] text-body font-medium transition-colors",
          active ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-card hover:text-foreground",
        )}
      >
        <Icon className="size-[18px] shrink-0" />
        {label(p.label)}
        {count > 0 && (
          <span className={cn("absolute rounded-full bg-destructive px-1.5 text-badge leading-[18px] text-white tabular-nums transition-all dark:text-black", GLIDE, rail ? "top-0 right-0" : "top-[9px] right-2")}>
            {count}
          </span>
        )}
      </button>
    )
  }

  const Main = def.Main

  return (
    <div className="flex h-full flex-col md:flex-row">
      <aside className={cn("hidden shrink-0 flex-col gap-1 overflow-hidden border-r bg-sidebar px-3 pb-3 transition-[width] md:flex", GLIDE)} style={{ width: rail ? 64 : 208 }}>
        <div className={cn("-mx-3 mb-3 flex items-center gap-2 px-3", BAR)}>
          <button className="grid size-10 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-card hover:text-foreground" onClick={toggle} aria-label={rail ? "展开侧栏" : "收起侧栏"} title={rail ? "展开侧栏" : "收起侧栏"}>
            {rail ? <ChevronsRight className="size-4" /> : <ChevronsLeft className="size-4" />}
          </button>
          <span className={cn("overflow-hidden whitespace-nowrap text-body font-semibold transition-opacity", GLIDE, rail ? "opacity-0" : "opacity-100")}>Info Spring</span>
        </div>
        <button onClick={() => setSearchOpen(true)} title={rail ? "搜索记录" : undefined} className="mb-3 flex h-9 items-center gap-3 rounded-md border bg-card px-[11px] text-list text-muted-foreground hover:text-foreground">
          <Search className="size-4 shrink-0" />
          {label("搜索记录")}
        </button>
        {PAGES.filter((p) => p.placement === "main").map(navButton)}
        <div className="flex-1" />
        {PAGES.filter((p) => p.placement === "bottom").map(navButton)}
      </aside>

      <PaneHost />

      <main className="min-h-0 min-w-0 flex-1 overflow-auto">
        <Suspense fallback={<p className="p-6 text-muted-foreground" role="status">正在载入…</p>}>
          <Main />
        </Suspense>
      </main>

      <nav className="flex justify-around border-t bg-sidebar px-2 pt-1.5 pb-[calc(6px+env(safe-area-inset-bottom))] md:hidden">
        {PAGES.filter((p) => p.placement === "main").map((p) => {
          const Icon = p.icon
          const active = page === p.id
          const count = badge(p.id)
          return (
            <button key={p.id} onClick={() => go(p.id)} aria-current={active ? "page" : undefined}
              className={cn("relative flex flex-col items-center gap-0.5 rounded-md px-3 py-1.5 text-xs font-medium", active ? "bg-accent text-accent-foreground" : "text-muted-foreground")}>
              <Icon className="size-[18px]" />
              {p.label}
              {count > 0 && <span className="absolute -top-0.5 right-1 rounded-full bg-destructive px-1.5 text-badge leading-[18px] text-white dark:text-black">{count}</span>}
            </button>
          )
        })}
      </nav>

      <SearchDialog open={searchOpen} onOpenChange={setSearchOpen} />
      <Toaster position="bottom-right" />
    </div>
  )
}

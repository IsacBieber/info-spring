import { useEffect, useState, type TransitionEvent } from "react"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { GLIDE } from "@/components/PaneButtons"
import { pageDef, type PageId } from "@/app/pages"
import { useUi } from "@/state/ui"
import { REDUCED_MOTION, useMediaQuery, WIDE } from "@/lib/useMediaQuery"
import { cn } from "@/lib/utils"

const PANE_WIDTH = 296
const CLOSE_FALLBACK_MS = 280 // 比 GLIDE 的 200ms 稍长
const SWAP_OUT_MS = 100

type Phase = "open" | "swapping-out" | "closing" | "closed"

// 唯一的目录栏。按两种不同的空间关系做最自然的过渡：
// - 无目录 ↔ 有目录（首页/评审 ↔ 笔记/资料）：整条目录栏平滑滑开或收起（宽度 0 ↔ 296px）；
// - 有目录 ↔ 有目录（笔记 ↔ 资料）：外框保持 296px 稳住不动，只让旧内容淡出微移、新内容淡入归位；
// - 收起途中立刻切到另一个有目录页：直接反向展开并交叉换上新内容，不等收到底。
// 手机宽度或开启“减少动态效果”时直接切换。
export function PaneHost() {
  const { page, isPaneOpen, drawerOpen, setDrawerOpen } = useUi()
  const wide = useMediaQuery(WIDE)
  const reduced = useMediaQuery(REDUCED_MOTION)
  const def = pageDef(page)

  const wanted: PageId | null = def.Pane && isPaneOpen(page) ? page : null
  const [shown, setShown] = useState<PageId | null>(wanted)
  const [phase, setPhase] = useState<Phase>(wanted ? "open" : "closed")
  const [entering, setEntering] = useState(false)

  useEffect(() => {
    if (wanted === shown) {
      const target = wanted ? "open" : "closed"
      if (phase !== target) setPhase(target)
      return
    }
    if (!shown || phase === "closed" || !wide || reduced) {
      setShown(wanted)
      setPhase(wanted ? "open" : "closed")
      return
    }
    if (wanted) {
      setPhase("swapping-out")
      return
    }
    if (phase !== "closing") setPhase("closing")
  }, [wanted, shown, phase, wide, reduced])

  const finishClosing = () => {
    setShown(wanted)
    setPhase(wanted ? "open" : "closed")
  }

  const onTransitionEnd = (e: TransitionEvent) => {
    if (e.target !== e.currentTarget || e.propertyName !== "width" || phase !== "closing") return
    finishClosing()
  }

  // 有目录 ↔ 有目录：旧内容淡出后换上新内容并淡入归位
  useEffect(() => {
    if (phase !== "swapping-out") return
    const t = window.setTimeout(() => {
      setShown(wanted)
      setPhase(wanted ? "open" : "closed")
      if (wanted) setEntering(true)
    }, SWAP_OUT_MS)
    return () => window.clearTimeout(t)
  }, [phase, wanted])

  useEffect(() => {
    if (!entering) return
    let id2 = 0
    const id1 = window.requestAnimationFrame(() => {
      id2 = window.requestAnimationFrame(() => setEntering(false))
    })
    return () => {
      window.cancelAnimationFrame(id1)
      if (id2) window.cancelAnimationFrame(id2)
    }
  }, [entering])

  // 兜底：窗口在后台时浏览器可能不运行动画、也不发 transitionend，过了动画时长就照样完成
  useEffect(() => {
    if (phase !== "closing") return
    const t = window.setTimeout(() => {
      setShown(wanted)
      setPhase(wanted ? "open" : "closed")
    }, CLOSE_FALLBACK_MS)
    return () => window.clearTimeout(t)
  }, [phase, wanted])

  const ShownPane = shown ? pageDef(shown).Pane : undefined
  const CurrentPane = def.Pane

  if (!wide) {
    return CurrentPane ? (
      <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
        <SheetContent side="left" showCloseButton={false} className="w-[min(86vw,320px)] gap-0 p-0">
          <SheetTitle className="sr-only">{def.label}目录</SheetTitle>
          <CurrentPane />
        </SheetContent>
      </Sheet>
    ) : null
  }

  const open = !!shown && (phase === "open" || phase === "swapping-out")
  const swappingOut = phase === "swapping-out"
  return (
    <div
      aria-hidden={!open}
      inert={!open}
      onTransitionEnd={onTransitionEnd}
      className={cn("min-h-0 shrink-0 overflow-hidden bg-card transition-[width,border-color]", GLIDE, open ? "border-r" : "border-r border-transparent")}
      style={{ width: open ? PANE_WIDTH : 0 }}
    >
      <div
        className={cn(
          "flex h-full transition-[opacity,transform] motion-reduce:transition-none",
          swappingOut ? "duration-100 ease-out opacity-0 -translate-x-1.5" : entering ? "duration-0 opacity-0 translate-x-1.5" : "duration-200 ease-out opacity-100 translate-x-0",
        )}
        style={{ width: PANE_WIDTH }}
      >
        {ShownPane && <ShownPane />}
      </div>
    </div>
  )
}

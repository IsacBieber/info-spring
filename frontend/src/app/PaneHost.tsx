import { useEffect, useState, type TransitionEvent } from "react"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"
import { GLIDE } from "@/components/PaneButtons"
import { pageDef, type PageId } from "@/app/pages"
import { useUi } from "@/state/ui"
import { REDUCED_MOTION, useMediaQuery, WIDE } from "@/lib/useMediaQuery"
import { cn } from "@/lib/utils"

const PANE_WIDTH = 296
const CLOSE_FALLBACK_MS = 400 // 比 GLIDE 的 300ms 稍长

type Phase = "open" | "closing" | "closed"

// 唯一的目录栏。它对页面一无所知，只看“当前页想显示哪个目录”：
// - 换成另一个页面的目录：先带着旧内容滑动收起，收到底再换内容滑开；
// - 去没有目录的页面：滑动收起；
// - 从无到有：直接换内容滑开。
// 由宽度动画的 transitionend 驱动；手机宽度或开启“减少动态效果”时直接切换。
export function PaneHost() {
  const { page, isPaneOpen, drawerOpen, setDrawerOpen } = useUi()
  const wide = useMediaQuery(WIDE)
  const reduced = useMediaQuery(REDUCED_MOTION)
  const def = pageDef(page)

  const wanted: PageId | null = def.Pane && isPaneOpen(page) ? page : null
  const [shown, setShown] = useState<PageId | null>(wanted)
  const [phase, setPhase] = useState<Phase>(wanted ? "open" : "closed")

  useEffect(() => {
    if (wanted === shown) {
      // 收起途中又切回原页面：直接反向展开，不等收到底
      const target = wanted ? "open" : "closed"
      if (phase !== target) setPhase(target)
      return
    }
    if (!shown || phase === "closed" || !wide || reduced) {
      setShown(wanted)
      setPhase(wanted ? "open" : "closed")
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

  const open = phase === "open" && !!shown
  return (
    <div
      aria-hidden={!open}
      inert={!open}
      onTransitionEnd={onTransitionEnd}
      className={cn("min-h-0 shrink-0 overflow-hidden bg-card transition-[width,border-color]", GLIDE, open ? "border-r" : "border-r border-transparent")}
      style={{ width: open ? PANE_WIDTH : 0 }}
    >
      <div className="flex h-full" style={{ width: PANE_WIDTH }}>
        {ShownPane && <ShownPane />}
      </div>
    </div>
  )
}

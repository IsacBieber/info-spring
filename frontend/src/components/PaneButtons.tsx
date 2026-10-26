import { ChevronsLeft, ChevronsRight } from "lucide-react"
import { useUi } from "@/state/ui"
import { useMediaQuery, WIDE } from "@/lib/useMediaQuery"
import { cn } from "@/lib/utils"

// 全站唯一的侧栏动画：约 300ms，先快后慢地停住，像在冰面上滑行
export const GLIDE = "duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none"

// 所有顶栏统一高度，保证主导航、目录栏、内容区的第一条横线连成一线
export const BAR = "h-12 shrink-0 border-b"

// 所有底栏统一高度（与顶栏同一个数），保证目录栏与内容区最后一条横线也连成一线
export const FOOT = "h-12 shrink-0 items-center border-t"

const iconButton = "grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"

// 收起当前页的目录栏（放在目录栏顶部）
export function CollapseButton() {
  const { page, setPaneOpen, setDrawerOpen } = useUi()
  return (
    <button className={iconButton} onClick={() => { setPaneOpen(page, false); setDrawerOpen(false) }} aria-label="收起" title="收起">
      <ChevronsLeft className="size-4" />
    </button>
  )
}

// 展开当前页的目录栏（放在内容区顶栏最左边）；宽屏且目录已展开时不显示，窄屏时打开抽屉
export function ExpandButton() {
  const { page, isPaneOpen, setPaneOpen, setDrawerOpen } = useUi()
  const wide = useMediaQuery(WIDE)
  if (wide && isPaneOpen(page)) return null
  return (
    <button className={cn(iconButton)} onClick={() => (wide ? setPaneOpen(page, true) : setDrawerOpen(true))} aria-label="展开目录" title="展开目录">
      <ChevronsRight className="size-4" />
    </button>
  )
}

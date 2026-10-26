import { lazy, Suspense } from "react"
import { useUi } from "@/state/ui"
import { Reader } from "@/pages/library/Reader"

const GraphView = lazy(() => import("@/pages/library/GraphView").then((m) => ({ default: m.GraphView })))

// 资料页的内容区：按目录栏里选的视图显示阅读区或关系图
export function LibraryMain() {
  const { libraryView } = useUi()
  return libraryView === "graph" ? (
    <Suspense fallback={<p className="p-6 text-muted-foreground" role="status">正在载入关系图…</p>}><GraphView /></Suspense>
  ) : <Reader />
}

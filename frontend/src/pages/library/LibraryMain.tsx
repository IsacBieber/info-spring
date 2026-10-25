import { useUi } from "@/state/ui"
import { Reader } from "@/pages/library/Reader"
import { GraphView } from "@/pages/library/GraphView"

// 资料页的内容区：按目录栏里选的视图显示阅读区或关系图
export function LibraryMain() {
  const { libraryView } = useUi()
  return libraryView === "graph" ? <GraphView /> : <Reader />
}

import type { ComponentType } from "react"
import { BookOpen, GitPullRequestArrow, Home as HomeIcon, NotebookPen, Settings as SettingsIcon, type LucideIcon } from "lucide-react"
import { Home } from "@/pages/Home"
import { LibraryMain } from "@/pages/library/LibraryMain"
import { LibraryPane } from "@/pages/library/LibraryPane"
import { NotesMain } from "@/pages/notes/NotesMain"
import { NotesPane } from "@/pages/notes/NotesPane"
import { Review } from "@/pages/Review"
import { Settings } from "@/pages/Settings"

// 页面注册表：导航、路由、目录栏都从这里派生。新增页面只改这一处。
export type PageDef = {
  id: string
  label: string
  icon: LucideIcon
  Main: ComponentType
  Pane?: ComponentType // 有目录栏的页面提供；进入这类页面时主导航自动收成图标栏
  paneDefaultOpen?: boolean
  placement: "main" | "bottom" // 主导航中的位置
}

export const PAGES = [
  { id: "home", label: "首页", icon: HomeIcon, Main: Home, placement: "main" },
  { id: "notes", label: "笔记", icon: NotebookPen, Main: NotesMain, Pane: NotesPane, paneDefaultOpen: true, placement: "main" },
  { id: "library", label: "资料", icon: BookOpen, Main: LibraryMain, Pane: LibraryPane, paneDefaultOpen: true, placement: "main" },
  { id: "review", label: "评审", icon: GitPullRequestArrow, Main: Review, placement: "main" },
  { id: "settings", label: "设置", icon: SettingsIcon, Main: Settings, placement: "bottom" },
] as const satisfies readonly PageDef[]

export type PageId = (typeof PAGES)[number]["id"]

export const PAGE_IDS: readonly PageId[] = PAGES.map((p) => p.id)

export const PANE_DEFAULTS: Partial<Record<PageId, boolean>> = Object.fromEntries(
  PAGES.filter((p) => "Pane" in p).map((p) => [p.id, "paneDefaultOpen" in p ? p.paneDefaultOpen : false]),
)

// 按页面查定义（返回宽类型，便于读取可选的 Pane 等字段）
export const pageDef = (id: PageId): PageDef => PAGES.find((p) => p.id === id)!

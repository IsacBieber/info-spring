import { createContext, useContext, useState, type ReactNode } from "react"
import type { PageId } from "@/app/pages"

export type LibraryView = "tree" | "graph"

// 界面状态：当前页面、各页目录开合、资料页的视图与中心、当前打开的笔记。与数据无关。
type Ui = {
  page: PageId
  go: (page: PageId, recordId?: string) => void
  // 某页的目录栏是否展开（没设置过则用该页的默认值）
  isPaneOpen: (page: PageId) => boolean
  setPaneOpen: (page: PageId, open: boolean) => void
  drawerOpen: boolean
  setDrawerOpen: (open: boolean) => void
  currentRecord: string
  openRecord: (id: string) => void
  libraryView: LibraryView
  setLibraryView: (v: LibraryView) => void
  focus: string | null
  setFocus: (id: string | null) => void
  currentNote: string | undefined
  setCurrentNote: (id: string | undefined) => void
  /** 笔记页选中的文件夹：新建笔记、新建文件夹放到这里；null 是最上级。 */
  noteFolder: string | null
  setNoteFolder: (id: string | null) => void
}

const UiContext = createContext<Ui | null>(null)

export function UiProvider({ pageIds, paneDefaults, children }: {
  pageIds: readonly PageId[]
  paneDefaults: Partial<Record<PageId, boolean>>
  children: ReactNode
}) {
  const fromHash = pageIds.find((p) => p === location.hash.slice(1))
  const [page, setPage] = useState<PageId>(fromHash ?? pageIds[0])
  const [paneOpen, setPaneOpenMap] = useState<Partial<Record<PageId, boolean>>>({})
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [currentRecord, setCurrentRecord] = useState("")
  const [libraryView, setLibraryView] = useState<LibraryView>("tree")
  const [focus, setFocus] = useState<string | null>(null)
  const [currentNote, setCurrentNote] = useState<string | undefined>(undefined)
  const [noteFolder, setNoteFolder] = useState<string | null>(null)

  const go = (p: PageId, recordId?: string) => {
    setPage(p)
    setDrawerOpen(false)
    if (recordId) {
      setCurrentRecord(recordId)
      if (p === "library") {
        setFocus(null)
        setLibraryView("tree")
      }
    }
    history.replaceState(null, "", "#" + p)
  }

  const value: Ui = {
    page,
    go,
    isPaneOpen: (p) => paneOpen[p] ?? paneDefaults[p] ?? false,
    setPaneOpen: (p, open) => setPaneOpenMap((m) => ({ ...m, [p]: open })),
    drawerOpen,
    setDrawerOpen,
    currentRecord,
    openRecord: (id) => {
      setCurrentRecord(id)
      setDrawerOpen(false)
    },
    libraryView,
    setLibraryView,
    focus,
    setFocus,
    currentNote,
    setCurrentNote: (id) => {
      setCurrentNote(id)
      setDrawerOpen(false)
    },
    noteFolder,
    setNoteFolder,
  }
  return <UiContext.Provider value={value}>{children}</UiContext.Provider>
}

export function useUi() {
  const ctx = useContext(UiContext)
  if (!ctx) throw new Error("useUi 必须在 UiProvider 内使用")
  return ctx
}

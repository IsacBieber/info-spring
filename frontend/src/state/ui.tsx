import { createContext, useContext, useEffect, useState, type ReactNode, type Dispatch, type SetStateAction } from "react"
import { useData } from "./data"
import { useNotebook } from "@/lib/notebook"
import type { PageId } from "@/app/pages"
import type { Hit } from "@/lib/search"

export type LibraryView = "tree" | "graph"
type SearchRequest = { notes?: string } | null

// 界面状态：当前页面、各页目录开合、资料页的视图与中心、当前打开的笔记。与数据无关。
type Ui = {
  page: PageId
  search: SearchRequest
  setSearch: Dispatch<SetStateAction<SearchRequest>>
  go: (page: PageId, recordId?: string, hit?: Hit) => void
  recordHit?: Hit
  setRecordHit: (hit?: Hit) => void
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
  notebook: ReturnType<typeof useNotebook>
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
  const [search, setSearch] = useState<SearchRequest>(null)
  const [paneOpen, setPaneOpenMap] = useState<Partial<Record<PageId, boolean>>>({})
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [currentRecord, setCurrentRecord] = useState("")
  const [recordHit, setRecordHit] = useState<Hit>()
  const [libraryView, setLibraryView] = useState<LibraryView>("tree")
  const [focus, setFocus] = useState<string | null>(null)
  const { notes, loaded } = useData()
  const notebook = useNotebook(notes, loaded)
  const { current: currentNote, setWriting } = notebook
  const [noteFolder, setNoteFolder] = useState<string | null>(null)

  const currentFolder = notes.find(note => note.id === currentNote)?.folderId
  useEffect(() => {
    if (currentFolder !== undefined) setNoteFolder(currentFolder)
    if (!currentNote && loaded) setWriting(false)
  }, [currentFolder, currentNote, loaded, setWriting])

  const go = (p: PageId, recordId?: string, hit?: Hit) => {
    if (page === "review" && p !== page && document.querySelector('[data-review-dirty="true"]') &&
      !window.confirm("有尚未提交的修改或意见，放弃后离开评审吗？")) return
    if (p !== "notes") setWriting(false)
    setRecordHit(p === "library" ? hit : undefined)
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
    search,
    setSearch,
    go,
    isPaneOpen: (p) => paneOpen[p] ?? paneDefaults[p] ?? false,
    setPaneOpen: (p, open) => setPaneOpenMap((m) => ({ ...m, [p]: open })),
    drawerOpen,
    setDrawerOpen,
    currentRecord,
    recordHit,
    setRecordHit,
    openRecord: (id) => {
      setRecordHit(undefined)
      setCurrentRecord(id)
      setDrawerOpen(false)
    },
    libraryView,
    setLibraryView,
    focus,
    setFocus,
    notebook,
    currentNote,
    setCurrentNote: (id) => {
      notebook.select(id)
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

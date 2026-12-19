import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { useCreateBlockNote } from "@blocknote/react"
import { BlockNoteView } from "@blocknote/mantine"
import { zh } from "@blocknote/core/locales"

// 空行占位符换成人话：直接写、贴图、打斜杠出命令；原来 BlockNote 自带的“输入 '/' 以使用命令”和
// 页面下方另写的一行提示重复，还让人以为下边那行点了能继续写。
const noteDictionary = {
  ...zh,
  placeholders: { ...zh.placeholders, default: "直接写，或粘贴文字和图片；打 / 出命令" },
}
import type { PartialBlock } from "@blocknote/core"
import "@blocknote/core/fonts/inter.css"
import "@blocknote/mantine/style.css"
import { toast } from "sonner"
import { BookOpen, Copy, Download, FileCode2, Link2, ListTree, Maximize2, Minimize2, Network, Star } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Toolbar, IconButton, type Ed } from "./Toolbar"
import { NotePanel, type Panel } from "./NotePanel"
import { InsertDialog, type InsertMode } from "./InsertDialog"
import { inspectNote, foldedBlocks, parseReference, type Target } from "@/lib/noteDocument"
import { readPosition, savePosition } from "@/lib/notebook"
import { noteSession } from "@/lib/noteSessions"
import { useUi } from "@/state/ui"
import { useNotes } from "./useNotes"
import type { Note } from "@/data/types"
import { noteSchema } from "@/lib/noteSchema"
import { usePersistentState } from "@/lib/usePersistentState"
import { cn } from "@/lib/utils"
import { useData } from "@/state/data"
import { useSettings } from "@/state/settings"

// 编辑器配色在 index.css 里直接引用全站令牌，这里只决定浅色还是深色

// 粘贴或拖入的图片内嵌成 data URL：备份、导出、换机器都自带，不依赖服务端上传，
// 也不会因为服务重启后口令变化而失效。单张上限 8MB。
const MAX_IMAGE_BYTES = 8 * 1024 * 1024

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error("读取图片失败"))
    reader.readAsDataURL(file)
  })
}

export function NoteEditor({ note, path }: { note: Note; path: string[] }) {
  const { id } = note
  const { notes, d } = useData()
  const { go, notebook } = useUi()
  const { open } = useNotes()
  const { resolvedTheme } = useSettings()
  const [session, setSession] = useState(() => noteSession(note))
  const status = useSyncExternalStore(session.subscribe, session.snapshot)
  const [title, setTitle] = useState(session.draft.title)
  const latest = useRef(title)
  const timer = useRef<number | undefined>(undefined)
  const scroller = useRef<HTMLDivElement>(null)
  const [dialog, setDialog] = useState<InsertMode | null>(null)
  const [folded, setFolded] = useState(new Set<string>())
  const reading = folded.size > 0
  const { writing, setWriting } = notebook
  const pinned = notebook.pins.includes(id)
  const initial = session.draft.blocks.length ? (session.draft.blocks as PartialBlock[]) : undefined
  const editor = useCreateBlockNote({
    schema: noteSchema,
    dictionary: noteDictionary,
    heading: { levels: [1, 2, 3, 4, 5, 6] },
    initialContent: initial,
    uploadFile: async (file: File) => {
      if (file.size > MAX_IMAGE_BYTES) {
        toast.error("图片太大（超过 8MB），先压缩一下再贴")
        throw new Error("图片超过 8MB")
      }
      return await fileToDataUrl(file)
    },
  }, [session])
  const width = usePaperWidth()
  const [info, setInfo] = useState(() => inspectNote(editor.document))
  const hidden = useMemo(() => foldedBlocks(info, folded), [info, folded])
  const [mode, setMode] = useState<Panel | null>(() => window.innerWidth >= 1300 && info.headings.length >= 2 ? "outline" : null)
  const [preview, setPreview] = useState<string | null>(null)
  const dirty = useRef(false)

  const flush = useCallback((leaving = false) => {
    window.clearTimeout(timer.current)
    if (dirty.current) {
      dirty.current = false
      const blocks = editor.document
      session.capture({ title: latest.current, blocks })
      if (!leaving) setInfo(inspectNote(blocks))
    }
    void session.flush()
  }, [editor, session])
  const update = () => {
    session.mark()
    dirty.current = true
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => flush(), 600)
  }
  useLayoutEffect(() => {
    const area = scroller.current!
    area.scrollTop = readPosition(id)
    const hide = () => { if (document.hidden) flush() }
    document.addEventListener("visibilitychange", hide)
    return () => {
      document.removeEventListener("visibilitychange", hide)
      savePosition(id, area.scrollTop, true)
      flush(true)
    }
  }, [id, flush])
  useLayoutEffect(() => {
    // 只改变阅读视图，绝不移动或重写块。折叠时停用编辑，避免跨过看不见的段落删除内容。
    if (!hidden.size) return
    const elements = Array.from(scroller.current!.querySelectorAll<HTMLElement>(".bn-block-outer[data-id]"))
      .filter(el => hidden.has(el.dataset.id!))
    elements.forEach(el => el.classList.add("note-folded"))
    return () => elements.forEach(el => el.classList.remove("note-folded"))
  }, [hidden])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" && !e.ctrlKey && !e.metaKey) return
      if (e.isComposing || e.defaultPrevented || preview || dialog || document.querySelector('[role="dialog"],[role="menu"],[role="listbox"]')) return
      if (e.key === "Escape") {
        if (mode && !writing) setMode(null)
        else if (reading) setFolded(new Set())
        else if (writing) setWriting(false)
      }
      if (!e.ctrlKey && !e.metaKey) return
      if (e.key.toLowerCase() === "s") { e.preventDefault(); flush() }
      if (e.shiftKey && e.key.toLowerCase() === "f") { e.preventDefault(); setWriting(!writing) }
    }
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  }, [flush, mode, writing, setWriting, reading, preview, dialog])

  function follow(target: Target) {
    if (target.kind === "record") {
      if (d.byId[target.id]) go("library", target.id)
      else toast.error("这条知识记录已不可用")
    } else if (notes.some(n => n.id === target.id)) open(target.id)
    else toast.error("找不到这篇笔记，可能已移到回收站")
  }
  function jump(block: string) {
    const area = scroller.current!
    const heading = area.querySelector<HTMLElement>('.bn-block-outer[data-id="' + CSS.escape(block) + '"]')
    if (!heading) return
    if (area.parentElement!.clientWidth < 840) setMode(null)
    area.scrollTo({ top: area.scrollTop + heading.getBoundingClientRect().top - area.getBoundingClientRect().top - 24,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" })
  }
  function toggle(block: string) {
    flush()
    setFolded(prev => {
      const next = new Set(prev)
      if (next.has(block)) next.delete(block)
      else next.add(block)
      return next
    })
  }
  function recover() {
    if (note.rev <= session.revision) { toast.error("正在等待最新版本，请稍后重试"); return }
    if (!window.confirm("丢弃本窗口的未保存草稿并载入最新版本？请先复制要保留的内容。")) return
    dirty.current = false
    window.clearTimeout(timer.current)
    session.discard()
    setSession(noteSession(note))
    latest.current = note.title
    setTitle(note.title)
    setInfo(inspectNote(note.blocks))
    setFolded(new Set())
  }

  const readMins = Math.max(1, Math.round(info.chars / 350))
  async function buildMarkdown() {
    const body = await editor.blocksToMarkdownLossy(editor.document)
    const head = latest.current.trim() ? `# ${latest.current.trim()}\n\n` : ""
    return head + body
  }
  async function copyMarkdown() {
    try {
      await navigator.clipboard.writeText(await buildMarkdown())
      toast.success("已复制为 Markdown")
    } catch {
      toast.error("复制失败，请检查剪贴板权限")
    }
  }
  async function exportMarkdown() {
    try {
      const md = await buildMarkdown()
      const name = (latest.current.trim() || "未命名笔记").replace(/[\\/:*?"<>|]/g, "_")
      const blob = new Blob([md], { type: "text/markdown;charset=utf-8" })
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      a.download = `${name}.md`
      a.click()
      URL.revokeObjectURL(url)
      toast.success(`已导出 ${name}.md`)
    } catch {
      toast.error("导出失败")
    }
  }

  return <>
    <div className="note-tools flex h-11 shrink-0 items-center gap-1 border-b px-2">
      {reading ? <div className="flex min-w-0 flex-1 items-center gap-2 pl-2 text-meta text-muted-foreground"><BookOpen size={15}/>
        <span className="truncate">折叠阅读</span><button className="shrink-0 text-primary" onClick={() => setFolded(new Set())}>展开并编辑</button>
      </div> : <>
        {!writing && <div className="note-formatting min-w-0 flex-1 overflow-x-auto"><Toolbar editor={editor as Ed}/></div>}
        {writing && <span className="min-w-0 flex-1 truncate pl-3 text-meta text-muted-foreground">专注写作</span>}
        <div className="flex items-center border-l pl-1">
          <IconButton label="插入 Markdown" onClick={() => setDialog("markdown")}><FileCode2 size={16}/></IconButton>
          <IconButton label="引用笔记或记录" onClick={() => setDialog("link")}><Link2 size={16}/></IconButton>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="size-8 shrink-0 text-muted-foreground hover:text-foreground" aria-label="复制或导出 Markdown" title="复制或导出 Markdown" onMouseDown={e => e.preventDefault()}>
                <Download size={15}/>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => void copyMarkdown()}><Copy className="size-4"/>复制为 Markdown</DropdownMenuItem>
              <DropdownMenuItem onClick={() => void exportMarkdown()}><Download className="size-4"/>导出 .md 文件</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </>}
      {!writing && <>
        <IconButton label={pinned ? "取消置顶" : "置顶收藏"} active={pinned} onClick={() => notebook.togglePin(id)}><Star size={15} className={pinned ? "fill-current" : ""}/></IconButton>
        <IconButton label="章节大纲" active={mode === "outline"} onClick={() => setMode(mode === "outline" ? null : "outline")}><ListTree size={16}/></IconButton>
        <IconButton label="关联笔记与记录" active={mode === "links"} onClick={() => setMode(mode === "links" ? null : "links")}><Network size={16}/></IconButton>
      </>}
      <IconButton label={writing ? "退出专注" : "专注写作"} active={writing} onClick={() => setWriting(!writing)}>{writing ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}</IconButton>
    </div>
    <div className="relative flex min-h-0 flex-1">
      <div className="note-scroll min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto" ref={scroller} onScroll={e => savePosition(id,e.currentTarget.scrollTop)}>
      <div className="note-paper relative mx-auto min-h-full w-full pb-32" style={{ maxWidth: width.value }}>
        <WidthHandle side="left" width={width} />
        <WidthHandle side="right" width={width} />
        <div className="note-heading">
          <div className="truncate text-meta text-muted-foreground">{["笔记", ...path].join("  /  ")}</div>
          <input
            id="note-title"
            autoFocus={note.rev === 0 && !note.title && !session.draft.blocks.length}
            aria-label="笔记标题"
            value={title}
            readOnly={reading}
            onKeyDown={e => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && !reading) {
                e.preventDefault()
                editor.setTextCursorPosition(editor.document[0], "start")
                editor.focus()
              }
            }}
            onChange={(e) => {
              setTitle(e.target.value)
              latest.current = e.target.value
              update()
            }}
            placeholder="无标题笔记"
            className="mt-2 w-full bg-transparent text-display font-semibold leading-snug tracking-tight outline-none placeholder:text-muted-foreground/50"
          />
          <div className="mt-4 h-px bg-border/40" aria-hidden />
        </div>
        <div
          className="mt-5"
          onClickCapture={e => {
            const anchor = (e.target as Element).closest("a")
            const ref = parseReference(anchor?.getAttribute("href") ?? "")
            if (ref) { e.preventDefault(); e.stopPropagation(); follow(ref) }
          }}
          onKeyDownCapture={(e) => {
            if (reading || e.nativeEvent.isComposing) return
            if (e.key === "[" && !e.ctrlKey && !e.metaKey) {
              const { selection, tr } = editor.prosemirrorState
              if (selection.empty && selection.$from.parent.type.name !== "codeBlock" &&
                  selection.$from.parentOffset > 0 && selection.$from.parent.textBetween(selection.$from.parentOffset - 1, selection.$from.parentOffset) === "[") {
                e.preventDefault()
                e.stopPropagation()
                editor.prosemirrorView?.dispatch(tr.delete(selection.from - 1, selection.from))
                setDialog("link")
              }
              return
            }
            if (e.key !== "Tab") return
            // Tab 一律当缩进用：插四个空格，不做块嵌套，也不让浏览器把焦点移出编辑器。
            // Shift+Tab 反着来：删掉光标前最多四个空格。
            e.preventDefault()
            const view = editor.prosemirrorView
            if (view === undefined) return
            const { state } = view
            const { from, to } = state.selection
            if (!e.shiftKey) {
              view.dispatch(state.tr.insertText("    ", from, to))
              return
            }
            const before = state.doc.textBetween(Math.max(0, from - 4), from)
            let remove = 0
            while (remove < 4 && before[before.length - 1 - remove] === " ") remove++
            if (remove > 0) view.dispatch(state.tr.delete(from - remove, from))
          }}
          onDoubleClick={(e) => {
            const target = e.target as HTMLElement
            if (target.tagName !== "IMG") return
            // 先让编辑器失焦，把它的浮动工具条收起来，免得盖在大图上
            ;(document.activeElement as HTMLElement | null)?.blur()
            setPreview((target as HTMLImageElement).src)
          }}
        >
          <BlockNoteView
            editor={editor}
            theme={resolvedTheme}
            editable={!reading}
            onChange={update}
          />
        </div>
      </div>
      </div>
      {mode && !writing && <NotePanel mode={mode} setMode={setMode} id={id} info={info} folded={folded} hidden={hidden}
        toggle={toggle} top={scroller} jump={jump} follow={follow}/>}
    </div>
    <footer className="flex min-h-9 shrink-0 flex-wrap items-center justify-center gap-x-3 border-t bg-card px-3 py-1 text-meta text-muted-foreground">
      <span className="tabular-nums">{info.chars} 字 · 约 {readMins} 分钟</span>
      <span className={cn((status.state === "conflict" || status.state === "error") && "text-destructive")}>
        {status.state === "saved" ? "已保存" : status.state === "saving" ? "正在保存…" : status.state === "conflict" ? "版本冲突，请先复制当前修改" : "没保存 · " + status.reason}
      </span>
      {status.state === "error" && <button className="underline" onClick={() => flush()}>重试保存</button>}
      {status.state === "conflict" && <button className="underline" onClick={recover}>载入最新版本</button>}
      {!writing && !reading && <span className="note-hint flex items-center gap-4 border-l pl-3">
        <span>/ 命令</span>
        <button className="hover:text-primary" onMouseDown={e => e.preventDefault()} onClick={() => setDialog("link")}>[[ 引用</button>
        <button className="hover:text-primary" onClick={() => setWriting(true)}>Ctrl + Shift + F 专注</button>
      </span>}
    </footer>
    {preview && <ImageViewer src={preview} onClose={() => setPreview(null)} />}
    {dialog && <InsertDialog editor={editor as Ed} mode={dialog} close={() => setDialog(null)}/>}
  </>
}

// 写作区宽度：拖动左右边缘调整，记在本机浏览器里
const DEFAULT_WIDTH = 850
function usePaperWidth() {
  const [value, setValue] = usePersistentState("info-spring-paper-width", DEFAULT_WIDTH)
  const save = (v: number) => setValue(Math.round(Math.min(1400, Math.max(480, v))))
  return { value, save }
}

function WidthHandle({ side, width }: { side: "left" | "right"; width: ReturnType<typeof usePaperWidth> }) {
  const onPointerDown = (e: React.PointerEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = width.value
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) * (side === "right" ? 1 : -1)
      width.save(startW + dx * 2) // 居中排版，两侧同时伸缩
    }
    const up = () => {
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
      document.body.style.cursor = ""
    }
    document.body.style.cursor = "col-resize"
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
  }
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="拖动调整写作区宽度"
      title="拖动调整宽度，双击恢复默认"
      onPointerDown={onPointerDown}
      onDoubleClick={() => width.save(DEFAULT_WIDTH)}
      className={cn(
        "group absolute top-0 bottom-0 hidden w-3 cursor-col-resize md:block",
        side === "left" ? "-left-1.5" : "-right-1.5",
      )}
    >
      {/* 平时是一条很淡的竖线，鼠标移上去变清楚；中间的小握把提示这里可以横向拖 */}
      <div className="mx-auto h-full w-px bg-border/40 transition-colors group-hover:bg-border/80 group-active:bg-primary/50" />
      <div className="pointer-events-none absolute top-1/2 left-1/2 h-10 w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-border/60 transition-colors group-hover:bg-primary/40" />
    </div>
  )
}

/** 笔记图片的大图查看：滚轮缩放（对着光标）、拖动平移、双击复位，Esc 或点空白关闭。 */
function ImageViewer({ src, onClose }: { src: string; onClose: () => void }) {
  const boxRef = useRef<HTMLDivElement>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const fit = useRef(1)
  const [scale, setScale] = useState(1)
  const scaleRef = useRef(scale)
  scaleRef.current = scale
  const [pos, setPos] = useState({ x: 0, y: 0 })
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null)

  const fitToWindow = () => {
    const img = imgRef.current
    if (!img || img.naturalWidth === 0) return
    const s = Math.min((window.innerWidth * 0.92) / img.naturalWidth, (window.innerHeight * 0.86) / img.naturalHeight, 1)
    fit.current = s
    setScale(s)
    setPos({ x: 0, y: 0 })
  }

  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const old = scaleRef.current
      const next = Math.min(8, Math.max(fit.current * 0.4, old * (e.deltaY > 0 ? 0.9 : 1.1)))
      const cx = e.clientX - window.innerWidth / 2
      const cy = e.clientY - window.innerHeight / 2
      const k = next / old
      setPos((p) => ({ x: cx - (cx - p.x) * k, y: cy - (cy - p.y) * k }))
      setScale(next)
    }
    box.addEventListener("wheel", onWheel, { passive: false })
    const onResize = () => fitToWindow()
    window.addEventListener("resize", onResize)
    return () => {
      box.removeEventListener("wheel", onWheel)
      window.removeEventListener("resize", onResize)
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose()
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [onClose])

  return (
    <div
      ref={boxRef}
      className="fixed inset-0 z-[1100] overflow-hidden bg-black/75"
      role="dialog"
      aria-modal="true"
      aria-label="查看大图"
      onClick={onClose}
    >
      <div className="absolute inset-0 flex items-center justify-center p-6">
      <img
        ref={imgRef}
        src={src}
        alt=""
        draggable={false}
        onLoad={fitToWindow}
        onDragStart={(e) => e.preventDefault()}
        style={{ transform: `translate(${pos.x}px, ${pos.y}px) scale(${scale})` }}
        className="max-w-none cursor-grab rounded-lg bg-card shadow-2xl active:cursor-grabbing"
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => {
          e.stopPropagation()
          fitToWindow()
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { x: e.clientX, y: e.clientY, px: pos.x, py: pos.y }
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (d === null) return
          setPos({ x: d.px + (e.clientX - d.x), y: d.py + (e.clientY - d.y) })
        }}
        onPointerUp={() => {
          drag.current = null
        }}
        onPointerCancel={() => {
          drag.current = null
        }}
      />
      </div>
      <p className="pointer-events-none absolute inset-x-0 bottom-4 text-center text-meta text-white/70">滚轮缩放 · 拖动平移 · 双击复位 · Esc 或点空白关闭</p>
    </div>
  )
}

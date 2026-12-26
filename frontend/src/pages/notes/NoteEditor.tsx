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
import { docToBlocks, type PartialBlock } from "@blocknote/core"
import "@blocknote/mantine/style.css"
import { toast } from "sonner"
import { BookOpen, Check, ChevronRight, CircleAlert, Copy, Folder, Download, FileCode2, Link2, ListTree, LoaderCircle, Maximize2, Minimize2, Network, PencilLine, Search, Star } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Toolbar, IconButton, type Ed } from "./Toolbar"
import { NoteFind } from "./NoteFind"
import { NotePanel, type Panel } from "./NotePanel"
import { InsertDialog, type InsertMode } from "./InsertDialog"
import { inspectNote, foldedBlocks, parseReference, type Target } from "@/lib/noteDocument"
import { readPosition, savePosition } from "@/lib/notebook"
import { noteSession } from "@/lib/noteSessions"
import { protectChanges } from "@/lib/leaveGuard"
import { editorSelection, nameSelection, watchNoteComposition } from "@/lib/noteComposition"
import { cancelledSelection, compositionChanged, isCompositionKey } from "@/lib/noteInput"
import { saveClock, type NoteSaveStatus } from "@/lib/noteSave"
import { useUi } from "@/state/ui"
import { useNotes } from "./useNotes"
import type { Note } from "@/data/types"
import { noteSchema } from "@/lib/noteSchema"
import { PaperPopover } from "@/components/PaperSettings"
import { defaults, paperStyle } from "@/lib/typography"
import { NoteHeader } from "./NoteTabs"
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
  const [find,setFind] = useState<"find"|"replace"|null>(null)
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
  const { layout, changeLayout } = notebook
  const [info, setInfo] = useState(() => inspectNote(editor.document))
  const hidden = useMemo(() => foldedBlocks(info, folded), [info, folded])
  const [mode, setMode] = useState<Panel | null>(() => window.innerWidth >= 1300 && info.headings.length >= 2 ? "outline" : null)
  // 从并排布局缩到抽屉时收起面板，避免突然遮住正在写的内容。仍可手动打开。
  useLayoutEffect(() => {
    const workspace = scroller.current?.closest(".note-workspace")
    if (!workspace) return
    let sideBySide = true
    const observer = new ResizeObserver(([entry]) => {
      const wide = entry.contentRect.width >= 840
      if (sideBySide && !wide) setMode(null)
      sideBySide = wide
    })
    observer.observe(workspace)
    return () => observer.disconnect()
  }, [])
  const [preview, setPreview] = useState<string | null>(null)
  const dirty = useRef(false)
  const composing = useRef(false)
  const [choosing, setChoosing] = useState(false)
  const [receipt, setReceipt] = useState<"written" | "clean" | null>(null)
  const receiptTimer = useRef<number | undefined>(undefined)
  const attempt = useRef(0)

  const flush = useCallback((leaving = false) => {
    if (composing.current) return Promise.resolve()
    window.clearTimeout(timer.current)
    if (dirty.current) {
      dirty.current = false
      const blocks = editor.document
      session.capture({ title: latest.current, blocks })
      if (!leaving) setInfo(inspectNote(blocks))
    }
    return session.flush()
  }, [editor, session])
  const saveNow = useCallback(() => {
    if (composing.current) return
    const current = ++attempt.current
    const clean = !dirty.current && session.status.state === "saved"
    void flush().then(() => {
      if (current !== attempt.current || session.status.state !== "saved") return
      window.clearTimeout(receiptTimer.current)
      setReceipt(clean ? "clean" : "written")
      receiptTimer.current = window.setTimeout(() => setReceipt(null), 2100)
    })
  }, [flush, session])
  const cancelReceipt = useCallback(() => {
    attempt.current++
    window.clearTimeout(receiptTimer.current)
  }, [])
  const update = useCallback(() => {
    if (composing.current) return
    cancelReceipt()
    setReceipt(null)
    session.mark()
    dirty.current = true
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => flush(), 600)
  }, [cancelReceipt, flush, session])
  useLayoutEffect(() => {
    const area = scroller.current!
    area.scrollTop = readPosition(id)
    const stop = watchNoteComposition(area, (field, selected) => {
      cancelReceipt()
      setReceipt(null)
      window.clearTimeout(timer.current)
      const release = protectChanges("note")
      // 保留不可变文档引用，正常选字不必每次把整篇笔记转换成块数组。
      const before = editor.prosemirrorState
      const previousTitle = latest.current
      const inTitle = field instanceof HTMLTextAreaElement
      const restoreTitle = inTitle ? nameSelection(field, selected) : undefined
      const range = !inTitle && selected ? editorSelection(editor.prosemirrorView) : undefined
      composing.current = true
      setChoosing(true)
      return result => {
        if (result === "cancelled" && selected) {
          if (inTitle) {
            const value = restoreTitle?.()
            if (value !== undefined) {
              latest.current = value
              setTitle(value)
            }
          } else {
            const restore = cancelledSelection(before, editor.prosemirrorState, selected, range)
            if (restore) editor.prosemirrorView?.dispatch(restore)
          }
        }
        composing.current = false
        setChoosing(false)
        if (result !== "interrupted") {
          // 取消选字且内容未变时不写空版本。选字之前已有的输入仍需继续保存。
          if (dirty.current || latest.current !== previousTitle ||
            compositionChanged(before.doc, editor.prosemirrorState.doc, result === "cancelled")) update()
        } else if (dirty.current) {
          // 选字被卸载打断时，只提交开始前已经确定的内容。
          dirty.current = false
          session.capture({ title: previousTitle, blocks: docToBlocks(before.doc, editor.pmSchema) })
          void session.flush()
        }
        release()
      }
    })
    // 隐藏或切页只提交尚未捕获的新输入。失败的同一稿留给显式重试，避免反复报错。
    const hide = () => { if (document.hidden && dirty.current) void flush() }
    document.addEventListener("visibilitychange", hide)
    return () => {
      stop()
      cancelReceipt()
      document.removeEventListener("visibilitychange", hide)
      savePosition(id, area.scrollTop, true)
      if (dirty.current) void flush(true)
    }
  }, [id, editor, session, flush, cancelReceipt, update])
  useLayoutEffect(() => {
    // 只改变阅读视图，绝不移动或重写块。折叠时停用编辑，避免跨过看不见的段落删除内容。
    if (!hidden.size) return
    const elements = Array.from(scroller.current!.querySelectorAll<HTMLElement>(".bn-block-outer[data-id]"))
      .filter(el => hidden.has(el.dataset.id!))
    elements.forEach(el => el.classList.add("note-folded"))
    return () => elements.forEach(el => el.classList.remove("note-folded"))
  }, [hidden])

  const { location, setLocation } = notebook
  useEffect(() => {
    if (!location) return
    if (reading) { setFolded(new Set()); return }
    if (scroller.current && scroller.current.parentElement!.clientWidth < 840) setMode(null)
    const frame = requestAnimationFrame(() => {
      const area = scroller.current
      let blockId = location.id
      if (!blockId) {
        let blocks = editor.document
        for (const i of location.path) {
          const block = blocks[i]
          if (!block) { blockId = ""; break }
          blockId = block.id
          blocks = block.children
        }
      }
      const el = area?.querySelector<HTMLElement>('.bn-block-outer[data-id="' + CSS.escape(blockId) + '"]')
      if (el && area) {
        area.scrollTop += el.getBoundingClientRect().top - area.getBoundingClientRect().top - area.clientHeight / 3
        el.animate([{ backgroundColor: getComputedStyle(area).getPropertyValue("--accent") }, { backgroundColor: "transparent" }],
          {duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 1600})
      }
      setLocation(undefined)
    })
    return () => cancelAnimationFrame(frame)
  }, [location, setLocation, editor, reading])

  useEffect(() => {
    // 在富文本编辑器和 WebView 默认的“网页另存为”之前接管，只处理本篇笔记。
    const save = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "s") return
      if (e.defaultPrevented || preview || dialog || document.querySelector('[role="dialog"]')) return
      e.preventDefault()
      if (!isCompositionKey(e, composing.current) && !e.repeat) saveNow()
    }
    window.addEventListener("keydown", save, true)
    return () => window.removeEventListener("keydown", save, true)
  }, [saveNow, preview, dialog])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" && !e.ctrlKey && !e.metaKey) return
      if (isCompositionKey(e, composing.current) || e.defaultPrevented || preview || dialog || document.querySelector('[role="dialog"],[role="menu"],[role="listbox"]')) return
      if (e.key === "Escape") {
        if (find) setFind(null)
        else if (mode && !writing) setMode(null)
        else if (reading) setFolded(new Set())
        else if (writing) setWriting(false)
      }
      if (!e.ctrlKey && !e.metaKey) return
      if (!e.shiftKey && !e.altKey && ["f","h"].includes(e.key.toLowerCase())) {
        e.preventDefault()
        setFolded(new Set())
        setFind(e.key.toLowerCase()==="h"?"replace":"find")
        document.querySelector<HTMLInputElement>('.note-workspace [role="search"] input')?.select()
      }
      if (e.shiftKey && e.key.toLowerCase() === "f") { e.preventDefault(); setWriting(!writing) }
    }
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  }, [mode, writing, setWriting, reading, preview, dialog, find])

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
    setFind(null)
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
    if (session.status.state !== "saved" && !window.confirm("丢弃本窗口的未保存草稿并载入最新版本？请先复制要保留的内容。")) return
    setReceipt(null)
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

  const files = (
    <div className="flex items-center gap-0.5 border-l pl-1">
      <IconButton label="插入 Markdown" onClick={() => setDialog("markdown")}><FileCode2 size={16}/></IconButton>
      <IconButton label="引用笔记或记录" onClick={() => setDialog("link")}><Link2 size={16}/></IconButton>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="size-8 shrink-0 text-muted-foreground hover:text-foreground" aria-label="复制或导出 Markdown" title="复制或导出 Markdown" onMouseDown={e => e.preventDefault()}>
            <Download size={16}/>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => void copyMarkdown()}><Copy className="size-4"/>复制为 Markdown</DropdownMenuItem>
          <DropdownMenuItem onClick={() => void exportMarkdown()}><Download className="size-4"/>导出 .md 文件</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )

  return <>
    <NoteHeader>
      <div className={cn("note-actions flex items-center gap-0.5", writing && "h-12 flex-1")}>
        {writing && <span className="min-w-0 flex-1 truncate pl-2 text-meta font-medium text-muted-foreground">专注写作</span>}
        {writing && !reading && files}
        <PaperPopover/>
        <div className="mx-1 h-4 w-px bg-border"/>
        <IconButton label="查找与替换" active={!!find} onClick={()=>{setFolded(new Set());setFind(find?null:"find")}}><Search size={16}/></IconButton>
        {!writing && <>
          <IconButton label={pinned ? "取消置顶" : "置顶收藏"} active={pinned} onClick={() => notebook.togglePin(id)}><Star size={15} className={pinned ? "fill-current" : ""}/></IconButton>
          <IconButton label="章节大纲" active={mode === "outline"} onClick={() => setMode(mode === "outline" ? null : "outline")}><ListTree size={16}/></IconButton>
          <IconButton label="关联笔记与记录" active={mode === "links"} onClick={() => setMode(mode === "links" ? null : "links")}><Network size={16}/></IconButton>
        </>}
        <IconButton label={writing ? "退出专注" : "专注写作"} active={writing} onClick={() => setWriting(!writing)}>{writing ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}</IconButton>
      </div>
    </NoteHeader>
    {(!writing || reading) && <div className="note-tools flex h-12 shrink-0 items-center gap-1 border-b px-2">
      {reading ? <div className="flex min-w-0 flex-1 items-center gap-2 pl-2 text-meta text-muted-foreground"><BookOpen size={16}/>
        <span className="truncate">折叠阅读</span><button className="shrink-0 text-primary" onClick={() => setFolded(new Set())}>展开并编辑</button>
      </div> : <>
        <Toolbar editor={editor as Ed} size={layout.size}/>
        {files}
      </>}
    </div>}
    {find && <NoteFind editor={editor as Ed} withReplace={find==="replace"} scroller={scroller} close={()=>setFind(null)}/>}
    <div className="relative flex min-h-0 flex-1">
      <div className="note-scroll min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto" ref={scroller} onScroll={e => savePosition(id,e.currentTarget.scrollTop)}>
      <div className="note-paper relative mx-auto min-h-full w-full" style={paperStyle(layout)}>
        <WidthHandle side="left" width={layout.width} save={width => changeLayout({ width })} />
        <WidthHandle side="right" width={layout.width} save={width => changeLayout({ width })} />
        <div className="note-heading">
          <div className="flex items-center gap-2 text-meta text-muted-foreground">
            <Folder size={15} className="shrink-0"/>
            <span>笔记</span>
            {!!path.length && <><ChevronRight size={14} className="shrink-0"/><span className="truncate">{path.join(" / ")}</span></>}
          </div>
          <textarea
            rows={1}
            id="note-title"
            autoFocus={note.rev === 0 && !note.title && !session.draft.blocks.length}
            aria-label="笔记标题"
            value={title}
            readOnly={reading}
            onKeyDown={e => {
              if (e.key === "Enter" && !isCompositionKey(e.nativeEvent, composing.current) && !reading) {
                e.preventDefault()
                editor.setTextCursorPosition(editor.document[0], "start")
                editor.focus()
              }
            }}
            onChange={(e) => {
              // 长标题只在屏幕上折行，粘贴多行文字时仍然存成单行标题。
              const next = e.target.value.replace(/[\r\n]+/g, " ")
              setTitle(next)
              latest.current = next
              update()
            }}
            placeholder="无标题笔记"
            className="mt-3 block max-h-[40vh] w-full resize-none field-sizing-content bg-transparent text-display font-semibold leading-snug outline-none placeholder:text-muted-foreground/50"
          />
          <div className="mt-4 h-px bg-border" aria-hidden />
        </div>
        <div
          className="mt-4"
          onClickCapture={e => {
            const anchor = (e.target as Element).closest("a")
            const ref = parseReference(anchor?.getAttribute("href") ?? "")
            if (ref) { e.preventDefault(); e.stopPropagation(); follow(ref) }
          }}
          onKeyDownCapture={(e) => {
            if (reading || isCompositionKey(e.nativeEvent, composing.current)) return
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
    <footer className="note-status flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 border-t bg-card px-4 py-1 text-meta text-muted-foreground">
      {choosing ? <div role="status" className="note-save px-2" data-state="composing">正在选字，请先确认或取消</div> :
        <SaveIndicator status={status} receipt={receipt} newer={note.rev > session.revision}
          save={saveNow} recover={recover}/>}
      <span className="shrink-0 tabular-nums">{info.chars} 字<span className="note-minutes"> · 约 {readMins} 分钟</span></span>
      {!writing && !reading && <span className="note-hint ml-auto flex items-center gap-4">
        <span><kbd>/</kbd> 命令</span>
        <button className="hover:text-primary" onMouseDown={e => e.preventDefault()} onClick={() => setDialog("link")}><kbd>[[</kbd> 引用</button>
        <button className="hover:text-primary" onClick={() => setWriting(true)}><kbd>Ctrl Shift F</kbd> 专注</button>
      </span>}
    </footer>
    {preview && <ImageViewer src={preview} onClose={() => setPreview(null)} />}
    {dialog && <InsertDialog editor={editor as Ed} mode={dialog} close={() => setDialog(null)}/>}
  </>
}

function SaveIndicator({status, receipt, newer, save, recover}: {
  status: NoteSaveStatus
  receipt: "written" | "clean" | null
  newer: boolean
  save: () => void
  recover: () => void
}) {
  const clock = saveClock(status.savedAt, new Date())
  const state = newer && status.state === "saved" ? "newer" : status.state
  const problem = state === "conflict" || state === "error" || state === "newer"
  const label = {
    saved: receipt === "clean" ? "没有新修改" : "已保存",
    pending: "待保存",
    saving: "正在保存",
    newer: "其他窗口有更新",
    conflict: "版本冲突，请先复制草稿",
    error: "保存失败 · " + status.reason,
  }[state]
  const Icon = problem ? CircleAlert : state === "saving" ? LoaderCircle : state === "pending" ? PencilLine : Check
  const content = <>
    <Icon aria-hidden size={16} className={cn("shrink-0", state === "saved" && "text-primary", state === "saving" && "motion-safe:animate-spin")}/>
    <span>{label}</span>
    {clock && <time dateTime={status.savedAt} className="whitespace-nowrap tabular-nums">
      {state !== "saved" && "上次 "}{clock.brief}
    </time>}
  </>
  return <div className="note-save flex min-w-0 flex-wrap items-center gap-x-2" data-state={state}>
    <div role="status" aria-live="polite" aria-atomic="true">
      {problem ? <span className="inline-flex flex-wrap items-center gap-1.5 text-destructive">{content}</span> :
        <button type="button" aria-keyshortcuts="Control+s Meta+s" onMouseDown={e => e.preventDefault()} onClick={save}
          className={cn("inline-flex min-h-8 flex-wrap items-center gap-1.5 rounded-md px-2 font-medium transition-colors hover:bg-accent hover:text-accent-foreground",
            state === "saved" && receipt && "bg-accent text-accent-foreground")}
          title={(clock ? "上次保存于 " + clock.full + " · " : "") + "立即保存 (Ctrl+S)"}>
          {content}
        </button>}
    </div>
    {state === "error" && <button className="font-medium text-primary underline" onClick={save}>重试保存</button>}
    {(state === "conflict" || state === "newer") && <button className="font-medium text-primary underline" onClick={recover}>载入最新版本</button>}
  </div>
}

// 拖动时只更新纸张预览，放开鼠标再记住宽度，避免逐帧写桌面配置。
function WidthHandle({ side, width, save }: { side: "left" | "right"; width: number; save: (value: number) => void }) {
  const onPointerDown = (e: React.PointerEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const paper = e.currentTarget.parentElement!
    let next = width
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) * (side === "right" ? 1 : -1)
      next = Math.round(Math.min(1400, Math.max(480, width + dx * 2)))
      paper.style.maxWidth = next + "px"
    }
    const up = () => {
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
      window.removeEventListener("pointercancel", up)
      save(next)
      document.body.style.cursor = ""
    }
    document.body.style.cursor = "col-resize"
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
    window.addEventListener("pointercancel", up)
  }
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="拖动调整写作区宽度"
      title="拖动调整宽度，双击恢复默认"
      onPointerDown={onPointerDown}
      onDoubleClick={() => save(defaults.width)}
      className={cn(
        "group absolute top-0 bottom-0 hidden w-3 cursor-col-resize md:block",
        side === "left" ? "left-0" : "right-0",
      )}
    >
      {/* 悬停在纸张边缘时才显示拖动手柄。 */}
      <div className="mx-auto h-full w-px bg-transparent transition-colors group-hover:bg-border/80 group-active:bg-primary/50" />
      <div className="pointer-events-none absolute top-1/2 left-1/2 h-10 w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-transparent transition-colors group-hover:bg-primary/40" />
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

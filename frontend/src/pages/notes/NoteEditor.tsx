import { useEffect, useRef, useState } from "react"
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
import { FOOT } from "@/components/PaneButtons"
import { noteSchema } from "@/lib/noteSchema"
import { op } from "@/lib/api"
import { usePersistentState } from "@/lib/usePersistentState"
import { cn } from "@/lib/utils"
import { useData } from "@/state/data"
import { useSettings } from "@/state/settings"
import type { Ed } from "@/pages/notes/Toolbar"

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

// 从编辑器内容里数字数（中文按字、英文按词粗略计）
function countChars(blocks: unknown[]): number {
  let n = 0
  const walk = (x: unknown) => {
    if (typeof x === "string") return
    if (Array.isArray(x)) return x.forEach(walk)
    if (x && typeof x === "object") {
      const o = x as Record<string, unknown>
      if (o.type === "text" && typeof o.text === "string") n += o.text.replace(/\s/g, "").length
      walk(o.content)
      walk(o.children)
    }
  }
  walk(blocks)
  return n
}

export function NoteEditor({ id, path, onReady }: { id: string; path: string[]; onReady: (e: Ed) => void }) {
  const { notes } = useData()
  const { resolvedTheme } = useSettings()
  const note = notes.find((n) => n.id === id)!
  const [title, setTitle] = useState(note.title)
  const [status, setStatus] = useState<"saved" | "saving" | "conflict">("saved")
  const timer = useRef<number | undefined>(undefined)
  // 保存带“基于第几版”（规则 I4）：每次保存成功版本加一；同一时间只有一次保存在路上
  const rev = useRef(note.rev)
  const draft = useRef<{ title: string; blocks: unknown[] } | null>(null)
  const inFlight = useRef(false)

  const initial = note.blocks.length ? (note.blocks as PartialBlock[]) : undefined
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
  })
  const width = usePaperWidth()
  const [chars, setChars] = useState(() => countChars(editor.document))
  // 双击正文里的图片：盖一层看大图（点任意处或按 Esc 关掉）
  const [preview, setPreview] = useState<string | null>(null)

  useEffect(() => {
    onReady(editor as unknown as Ed)
  }, [editor, onReady])
  useEffect(() => {
    if (!preview) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPreview(null)
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [preview])
  // 关掉这篇（换笔记、离开页面）时，没保存的立刻存
  useEffect(
    () => () => {
      window.clearTimeout(timer.current)
      void flush()
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  const flush = async () => {
    if (inFlight.current || !draft.current) return
    const next = draft.current
    draft.current = null
    inFlight.current = true
    const result = await op("note_save", { note_id: id, base_rev: rev.current, title: next.title, blocks: next.blocks })
    inFlight.current = false
    if (!result.ok) {
      setStatus("conflict")
      return
    }
    rev.current += 1
    if (draft.current) void flush()
    else setStatus("saved")
  }

  const update = (patch: { title?: string }) => {
    if (status === "conflict") return
    draft.current = { title: patch.title ?? title, blocks: editor.document }
    setStatus("saving")
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void flush(), 600)
  }

  return (
    <div className="flex min-h-full flex-col">
      <div className="relative mx-auto w-full flex-1 px-4 pt-10 pb-16 md:px-6" style={{ maxWidth: width.value }}>
        <WidthHandle side="left" width={width} />
        <WidthHandle side="right" width={width} />
        <div className="px-[54px]">
          <div className="h-5 text-list text-muted-foreground">{path.length ? path.join(" / ") : "最上级"}</div>
          <input
            id="note-title"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value)
              update({ title: e.target.value })
            }}
            placeholder="无标题笔记"
            className="mt-1 w-full bg-transparent text-display font-semibold leading-snug outline-none placeholder:text-muted-foreground/50"
          />
          <div className="mt-4 h-px bg-border/40" aria-hidden />
        </div>
        <div
          className="mt-5"
          onKeyDownCapture={(e) => {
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
            onChange={() => {
              update({})
              setChars(countChars(editor.document))
            }}
          />
        </div>
      </div>
      {/* 贴在底部：笔记再长，底栏也和目录栏的底栏对齐 */}
      <footer className={cn("sticky bottom-0 flex justify-center gap-3 bg-card px-4 text-meta text-muted-foreground", FOOT)}>
        <span className="tabular-nums">{chars} 字</span>
        <span className={cn(status === "conflict" && "text-destructive")}>
          {status === "saved" ? "已保存" : status === "saving" ? "正在保存…" : "没保存：这篇笔记在别处改过，刷新页面看最新版本"}
        </span>
        <span>自动保存到本地知识库</span>
      </footer>
      {preview && <ImageViewer src={preview} onClose={() => setPreview(null)} />}
    </div>
  )
}

// 写作区宽度：拖动左右边缘调整，记在本机浏览器里
const DEFAULT_WIDTH = 760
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

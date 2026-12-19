import { Minus, Plus, RotateCcw, TextCursorInput, X } from "lucide-react"
import { Popover } from "radix-ui"
import { defaults, faces, paperStyle, spacings } from "@/lib/typography"
import { useUi } from "@/state/ui"

export function PaperSettings({ preview = false }: { preview?: boolean }) {
  const { notebook: { layout, changeLayout } } = useUi()
  const { face, size, leading, width } = layout
  return (
    <div className="paper-settings">
      {preview && (
        <div className="mb-5 rounded-xl border bg-background px-5 py-4">
          <p className="mx-auto break-words" style={paperStyle(layout)}>
            昨夜下过雨，清早推开窗，巷口的树叶还在滴水。<br />
            沿着河岸走了十分钟，云就散了。
          </p>
        </div>
      )}
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-3.5 text-list">
        <span>字体</span>
        <div className="paper-choices" role="group" aria-label="正文字体">
          {faces.map((f, index) => (
            <button key={f.label} aria-pressed={face === index} onClick={() => changeLayout({ face: index })}
              style={{ fontFamily: f.family }}>{f.label}</button>
          ))}
        </div>
        <span>字号</span>
        <div className="flex h-10 items-center justify-between rounded-lg border bg-card p-0.5" role="group" aria-label="正文字号">
          <button disabled={size <= 16} onClick={() => changeLayout({ size: size - 1 })} aria-label="减小字号"><Minus size={16}/></button>
          <output className="tabular-nums">{size} px</output>
          <button disabled={size >= 24} onClick={() => changeLayout({ size: size + 1 })} aria-label="增大字号"><Plus size={16}/></button>
        </div>
        <span>行距</span>
        <div className="paper-choices" role="group" aria-label="正文行距">
          {spacings.map((n, index) => (
            <button key={n} aria-pressed={leading === n} title={n / 100 + " 倍行距"}
              onClick={() => changeLayout({ leading: n })}>{["紧凑","标准","宽松"][index]}</button>
          ))}
        </div>
        <label htmlFor="paper-width">最大页宽</label>
        <div className="flex items-center gap-3">
          <input className="h-8 min-w-0 flex-1 cursor-pointer accent-primary" type="range" id="paper-width"
            min="480" max="1400" value={width} onChange={e => changeLayout({ width: e.target.valueAsNumber })} />
          <output className="w-[4.5em] text-right text-meta tabular-nums">{width} px</output>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-meta">
        <span className="text-muted-foreground">仅调整本机笔记显示</span>
        <button className="flex items-center gap-1 text-primary hover:underline" onClick={() => changeLayout(defaults)}>
          <RotateCcw size={14}/>恢复默认
        </button>
      </div>
    </div>
  )
}

export function PaperPopover() {
  return (
    <Popover.Root>
      <Popover.Trigger className="paper-trigger flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-meta font-medium text-muted-foreground hover:bg-muted hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-primary"
        title="阅读排版" aria-label="阅读排版">
        <TextCursorInput size={17}/><span>排版</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content aria-label="阅读排版" align="end" sideOffset={10} collisionPadding={8}
          className="spring-enter z-[100] max-h-[var(--radix-popover-content-available-height)] w-[min(336px,94vw)] overflow-y-auto rounded-xl border bg-popover p-5 text-popover-foreground shadow-xl">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-body font-semibold">阅读排版</h2>
            <Popover.Close aria-label="关闭排版" className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-muted"><X size={16}/></Popover.Close>
          </div>
          <PaperSettings/>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

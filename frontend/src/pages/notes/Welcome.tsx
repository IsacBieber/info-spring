import { LayoutTemplate, NotebookPen, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useNotes } from "./useNotes"
import { useData } from "@/state/data"

export function Welcome({ onNew }: { onNew: () => void }) {
  const { compose } = useNotes()
  const { loaded } = useData()
  if (!loaded) return <p className="mx-auto max-w-xl px-6 py-16 text-list text-muted-foreground">正在打开笔记…</p>
  return (
    <div className="spring-enter mx-auto max-w-[680px] px-6 pt-[9vh] pb-12 sm:px-10">
      <NotebookPen className="mb-5 size-9 text-primary" strokeWidth={1.6}/>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[28px] font-semibold tracking-tight">第一篇笔记</h1>
        <Button onClick={onNew}><Plus/>新建笔记</Button>
      </div>
      <Button variant="outline" onClick={()=>compose("templates")} className="mt-4"><LayoutTemplate/>模板与导入</Button>
      <div className="mt-8 space-y-3 text-list text-muted-foreground">
        <p><kbd>#</kbd> 加空格创建章节，打开大纲可跳转和折叠。</p>
        <p>在正文输入 <kbd>#标签</kbd>，在总览里跨文件夹筛选。</p>
        <p><kbd>[[</kbd> 引用其他笔记或知识库里的结论。</p>
        <p><kbd>Ctrl + Shift + F</kbd> 进入专注写作，按 <kbd>Esc</kbd> 退出。</p>
      </div>
    </div>
  )
}

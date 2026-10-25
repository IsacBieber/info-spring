import { PenLine } from "lucide-react"
import { Button } from "@/components/ui/button"

// 没有打开笔记时的启动页，文案沿用旧版
export function Welcome({ onNew }: { onNew: () => void }) {
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center px-6 pt-[22vh] pb-16 text-center">
      <div className="grid size-12 place-items-center rounded-full border text-muted-foreground">
        <PenLine className="size-5" />
      </div>
      <p className="mt-6 text-meta tracking-[0.2em] text-muted-foreground">留下一点想法</p>
      <h2 className="mt-2 text-display font-semibold leading-snug">写下来，再慢慢连起来。</h2>
      <p className="mt-3 text-body text-muted-foreground">一段想法，一页记录，或一个还没想完的问题。</p>
      <Button className="mt-8" onClick={onNew}>新建笔记</Button>
    </div>
  )
}

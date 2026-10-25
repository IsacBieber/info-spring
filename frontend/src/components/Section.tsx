import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

// 带标题栏的内容卡片：所有内容分区统一用它。卡片内不再套带边框的卡片。
export function Section({ title, aside, children, className, bodyClassName }: {
  title?: ReactNode
  aside?: ReactNode
  children: ReactNode
  className?: string
  bodyClassName?: string
}) {
  return (
    <section className={cn("overflow-hidden rounded-lg border bg-card", className)}>
      {title && (
        <header className="flex items-baseline justify-between gap-3 border-b px-4 py-3">
          <h2 className="text-body font-semibold leading-snug">{title}</h2>
          {aside && <div className="text-meta text-muted-foreground">{aside}</div>}
        </header>
      )}
      <div className={bodyClassName}>{children}</div>
    </section>
  )
}

export function PageHeader({ title, meta, children }: { title: string; meta?: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        {meta && <div className="text-meta text-muted-foreground">{meta}</div>}
        <h1 className="text-title font-semibold leading-snug">{title}</h1>
      </div>
      {children}
    </div>
  )
}

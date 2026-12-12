import { ArrowRight, BookOpen, Check, CircleHelp, ChevronRight, ListChecks, NotebookPen, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Section } from "@/components/Section"
import { useData, useReviewState } from "@/state/data"
import { useNotes } from "@/pages/notes/useNotes"
import { useUi } from "@/state/ui"

const today = () => {
  const t = new Date()
  return `${t.getMonth() + 1} 月 ${t.getDate()} 日`
}

export function Home() {
  const { d, notes, archive, loaded, error } = useData()
  const { go } = useUi()
  const { open } = useNotes()
  const { pending, keyPending } = useReviewState()
  const trees = d.roots
    .map((id) => ({ id, title: d.byId[id].title, progress: d.byId[id].state?.progress ?? "", updated: d.byId[id].updated }))
    .sort((a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0))
  const actionable = pending.filter(p => p.status === "待处理").length

  return (
    <div className="spring-enter mx-auto max-w-[1152px] px-4 py-7 md:px-9 md:py-10">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="mb-1 text-meta font-medium text-muted-foreground">{today()} · {trees.length} 个课题 · {notes.length} 篇笔记</div>
          <h1 className="text-[27px] font-semibold leading-snug tracking-tight">我的知识库</h1>
        </div>
        <Button variant="outline" onClick={() => go("notes")}><NotebookPen/>打开笔记</Button>
      </header>
      {error && <div className="mb-6 rounded-lg border border-destructive/30 px-4 py-3 text-destructive">{error}</div>}

      {loaded && <section className="home-review mb-7 flex flex-wrap items-center gap-4 overflow-hidden rounded-2xl border px-5 py-5 md:px-6 md:py-6">
        <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-card/90 text-primary shadow-xs"><ListChecks size={23}/></div>
        <div className="min-w-40 flex-1">
          <h2 className="text-heading font-semibold">{pending.length ? pending.length + " 条建议待评审" : "评审已清空"}</h2>
          <p className="mt-1 text-list text-muted-foreground">{pending.length ?
            "其中 " + keyPending.length + " 条涉及决定或含义，" + actionable + " 条可直接处理" : "当前没有待处理的建议，可以回看之前的决定。"}</p>
        </div>
        <Button onClick={() => go("review")} className="rounded-lg">{pending.length ? "开始评审" : "查看评审"}<ArrowRight/></Button>
      </section>}

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Section title="最近活动的课题" className="rounded-xl shadow-xs" aside={<button onClick={() => go("library")} className="flex items-center gap-1 text-primary hover:underline">全部资料<ChevronRight size={14}/></button>}>
          {loaded && trees.length === 0 ? (
            <p className="px-4 py-3 text-muted-foreground">库里还没有课题。在 Agent 的对话里说“开一个新课题：……”，它会在这里建第一棵树。</p>
          ) : (
            <ul className="divide-y">
              {trees.slice(0, 6).map((t) => (
                <li key={t.id}>
                  <button onClick={() => go("library", d.readingPath(t.id)[0])} className="group flex w-full gap-3 px-4 py-4 text-left hover:bg-muted/70">
                    <BookOpen size={17} className="mt-1.5 shrink-0 text-primary"/><div className="min-w-0 flex-1"><div className="flex items-baseline justify-between gap-3">
                      <span className="truncate font-medium group-hover:text-primary">{t.title}</span>
                      <time className="shrink-0 font-mono text-meta text-muted-foreground tabular-nums">{t.updated}</time>
                    </div>
                    <p className="mt-1 line-clamp-2 text-list leading-relaxed text-muted-foreground">{t.progress}</p></div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <div className="min-w-0 space-y-5">
          {notes.length > 0 && <Section title="最近笔记" className="rounded-xl shadow-xs">
            {notes.slice(0, 4).map(n => <button key={n.id} onClick={() => {open(n.id);go("notes")}}
              className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-list hover:bg-muted">
              <NotebookPen size={15} className="shrink-0 text-primary"/>
              <span className="flex-1 truncate">{n.title || "无标题笔记"}</span><span className="text-xs text-muted-foreground">{n.updated}</span>
            </button>)}
          </Section>}
        <Section title="最近归档" className="rounded-xl shadow-xs">
          {loaded && archive.length === 0 ? (
            <p className="px-4 py-3 text-muted-foreground">Agent 还没有往库里写过东西。</p>
          ) : (
            <ul className="divide-y">
              {archive.map((a) => (
                <li key={a.id} className="flex gap-3 px-4 py-3">
                  {a.status === "written" ? (
                    <Check className="mt-1 size-4 shrink-0 text-muted-foreground" />
                  ) : a.status === "asked" ? (
                    <CircleHelp className="mt-1 size-4 shrink-0 text-warning" />
                  ) : (
                    <X className="mt-1 size-4 shrink-0 text-destructive" />
                  )}
                  <div className="min-w-0 flex-1">
                    {a.status === "written" && <div>{a.titles.join("、") || "写入成功"}</div>}
                    {a.status === "asked" && (
                      <>
                        <div>{a.question?.answered ? "问过你，你已答复" : "等你确认"}</div>
                        {a.question && <div className="text-body text-muted-foreground">{a.question.ask}</div>}
                      </>
                    )}
                    {a.status === "rejected" && (
                      <>
                        <div>写入被拒</div>
                        {a.reason && <div className="text-body text-destructive">{a.tries > 1 ? `被拒 ${a.tries} 次：` : ""}{a.reason}</div>}
                      </>
                    )}
                  </div>
                  <time className="font-mono text-meta text-muted-foreground tabular-nums">{a.at}</time>
                </li>
              ))}
            </ul>
          )}
        </Section>
        </div>
      </div>
    </div>
  )
}

import { Check, CircleHelp, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { PageHeader, Section } from "@/components/Section"
import { useData, useReviewState } from "@/state/data"
import { useUi } from "@/state/ui"

const today = () => {
  const t = new Date()
  return `${t.getMonth() + 1} 月 ${t.getDate()} 日`
}

const monthDay = (iso: string) => {
  const t = new Date(iso)
  return Number.isNaN(t.getTime()) ? iso : `${t.getMonth() + 1} 月 ${t.getDate()} 日`
}

export function Home() {
  const { d, archive, runs, loaded, error } = useData()
  const { go } = useUi()
  const { pending } = useReviewState()
  const trees = d.roots
    .map((id) => ({ id, title: d.byId[id].title, progress: d.byId[id].state?.progress ?? "", updated: d.byId[id].updated }))
    .sort((a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0))
  const run = runs[0]

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 md:px-8">
      <PageHeader title="从上次停下的地方继续" meta={today()} />

      {error && <div className="mb-6 rounded-lg border border-destructive/30 px-4 py-3 text-destructive">{error}</div>}

      {pending.length > 0 && (
        <div className="mb-6 flex flex-wrap items-center gap-4 rounded-lg border bg-card px-4 py-3">
          <p className="min-w-52 flex-1">
            {run ? `${monthDay(run.started_at)}开始的复核` : "复核"}有 <b className="tabular-nums">{pending.length}</b> 处改动等你处理。
          </p>
          <Button onClick={() => go("review")}>去评审</Button>
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[3fr_2fr]">
        <Section title="最近活动的树" aside={`共 ${trees.length} 棵`}>
          {loaded && trees.length === 0 ? (
            <p className="px-4 py-3 text-muted-foreground">库里还没有课题。在 Agent 的对话里说“开一个新课题：……”，它会在这里建第一棵树。</p>
          ) : (
            <ul className="divide-y">
              {trees.slice(0, 6).map((t) => (
                <li key={t.id}>
                  <button onClick={() => go("library", d.readingPath(t.id)[0])} className="block w-full px-4 py-3 text-left hover:bg-muted">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="font-medium">{t.title}</span>
                      <time className="shrink-0 font-mono text-meta text-muted-foreground tabular-nums">{t.updated}</time>
                    </div>
                    <p className="mt-0.5 text-body text-muted-foreground">{t.progress}</p>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="最近归档">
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
  )
}

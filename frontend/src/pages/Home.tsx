import { Check, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { PageHeader, Section } from "@/components/Section"
import { OTHER_TREES, REVIEW_RUN } from "@/data/sample"
import { useData, useReviewState } from "@/state/data"
import { useUi } from "@/state/ui"

export function Home() {
  const { d, archive } = useData()
  const { go } = useUi()
  const { pending } = useReviewState()
  const trees = [
    ...d.roots.map((id) => ({ id, title: d.byId[id].title, progress: d.byId[id].state?.progress ?? "", updated: d.byId[id].updated })),
    ...OTHER_TREES.map((t) => ({ ...t, id: undefined as string | undefined })),
  ]

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 md:px-8">
      <PageHeader title="从上次停下的地方继续" meta="10 月 27 日" />

      {pending.length > 0 && (
        <div className="mb-6 flex flex-wrap items-center gap-4 rounded-lg border bg-card px-4 py-3">
          <p className="min-w-52 flex-1">
            {REVIEW_RUN.startedAt.slice(0, 5).replace("-", " 月 ")} 日开始的复核有 <b className="tabular-nums">{pending.length}</b> 处改动等你处理。
          </p>
          <Button onClick={() => go("review")}>去评审</Button>
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[3fr_2fr]">
        <Section title="最近活动的树" aside={`共 ${trees.length} 棵`}>
          <ul className="divide-y">
            {trees.slice(0, 6).map((t) => (
              <li key={t.title}>
                <button
                  disabled={!t.id}
                  onClick={() => t.id && go("library", d.readingPath(t.id)[0])}
                  className="block w-full px-4 py-3 text-left enabled:hover:bg-muted disabled:cursor-default"
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="font-medium">{t.title}</span>
                    <time className="shrink-0 font-mono text-meta text-muted-foreground tabular-nums">{t.updated}</time>
                  </div>
                  <p className="mt-0.5 text-body text-muted-foreground">{t.progress}</p>
                </button>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="最近归档">
          <ul className="divide-y">
            {archive.map((a) => (
              <li key={a.id} className="flex gap-3 px-4 py-3">
                {a.ok ? <Check className="mt-1 size-4 shrink-0 text-muted-foreground" /> : <X className="mt-1 size-4 shrink-0 text-destructive" />}
                <div className="min-w-0 flex-1">
                  <div>{a.title}</div>
                  {!a.ok && (
                    <div className="text-body text-destructive">
                      被拒 {a.tries} 次：{a.reason}
                    </div>
                  )}
                </div>
                <time className="font-mono text-meta text-muted-foreground tabular-nums">{a.at}</time>
              </li>
            ))}
          </ul>
        </Section>
      </div>
    </div>
  )
}

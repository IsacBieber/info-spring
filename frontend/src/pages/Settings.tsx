import { useEffect, useState } from "react"
import { FolderOpen } from "lucide-react"
import { toast } from "sonner"
import { DirPicker } from "@/components/DirPicker"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { getJson, postJson, reasonOf } from "@/lib/api"
import { useSettings } from "@/state/settings"
import { PageHeader, Section } from "@/components/Section"
import { ThemeSwitch } from "@/components/ThemeSwitch"

export function Settings() {
  const { libraryPath, setLibraryPath } = useSettings()
  const [current, setCurrent] = useState("")
  const [draft, setDraft] = useState(libraryPath)
  const [picker, setPicker] = useState(false)
  const [saving, setSaving] = useState(false)
  const [clock, setClock] = useState<{ live: number; compensated: number } | null>(null)
  const [syncing, setSyncing] = useState(false)
  const changed = draft.trim() !== current && draft.trim() !== ""

  useEffect(() => {
    getJson<{ home: string }>("/api/library")
      .then(({ home }) => {
        setCurrent(home)
        setDraft(home)
      })
      .catch(() => {
        // 服务没起时静默：位置留空，用户仍可用浏览按钮
      })
    getJson<{ system: string; offsetMs: number }>("/api/clock")
      .then((c) => setClock({ live: Date.now() - Date.parse(c.system), compensated: c.offsetMs }))
      .catch(() => {
        // 老版本服务没有这个接口：不显示，也不打扰
      })
  }, [])

  const save = async () => {
    const path = draft.trim()
    if (path === "") return
    setSaving(true)
    const result = await postJson<{ home: string; restart: boolean }>("/api/library/home", { path })
    setSaving(false)
    if (!result.ok) {
      toast.error(reasonOf(result))
      return
    }
    setLibraryPath(result.result.home)
    setCurrent(result.result.home)
    setDraft(result.result.home)
    toast.success("已保存。重启服务（spring web）后生效")
  }

  const syncClock = async () => {
    setSyncing(true)
    const result = await postJson<{ offsetMs: number }>("/api/clock/sync", { nowMs: Date.now() })
    setSyncing(false)
    if (!result.ok) {
      toast.error(reasonOf(result))
      return
    }
    setClock((c) => ({ live: c?.live ?? 0, compensated: result.result.offsetMs }))
    toast.success("已校准：之后写入库的时间按浏览器时间记录（机器时钟本身没改）")
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 md:px-8">
      <PageHeader title="设置" />
      <div className="space-y-4">
        <Section title="库" bodyClassName="divide-y">
          <div className="space-y-2 px-4 py-3">
            <label htmlFor="library-path" className="font-medium">位置</label>
            <div className="text-meta text-muted-foreground">
              一个库可以放任意多棵树。{current !== "" ? `当前库：${current}。` : ""}选定后重启服务生效。
            </div>
            <div className="flex gap-2">
              <Input
                id="library-path"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && changed) void save()
                }}
                className="font-mono"
                spellCheck={false}
              />
              <Button variant="outline" onClick={() => setPicker(true)}>
                <FolderOpen />浏览…
              </Button>
              <Button disabled={!changed || saving} onClick={() => void save()}>
                {saving ? "保存中…" : "保存"}
              </Button>
            </div>
          </div>
          <Row label="备份" hint="上次 10-26 03:00 · 把整个库复制一份，可用来恢复">
            <Button variant="outline" size="sm" onClick={() => toast.success("已开始备份")}>立即备份</Button>
          </Row>
        </Section>
        <Section title="时间" bodyClassName="divide-y">
          <Row label="系统时钟" hint={clockHint(clock)}>
            <Button variant="outline" size="sm" onClick={() => void syncClock()} disabled={syncing}>
              {syncing ? "校准中…" : "用本机时间校准"}
            </Button>
          </Row>
        </Section>
        <Section title="外观" bodyClassName="divide-y">
          <Row label="主题" hint="跟随系统、浅色或深色">
            <div className="w-36"><ThemeSwitch /></div>
          </Row>
        </Section>
      </div>
      <DirPicker open={picker} initialPath={draft.trim() === "" ? undefined : draft.trim()} onOpenChange={setPicker} onPick={setDraft} />
    </div>
  )
}

/** 把偏差说成人话：live = 浏览器时间 - 机器时间，正数表示机器慢了。 */
function clockHint(clock: { live: number; compensated: number } | null): string {
  if (clock === null) return "读一下这台机器的时钟和浏览器的差别"
  const describe = (ms: number): string => {
    const seconds = Math.round(Math.abs(ms) / 1000)
    return seconds >= 60 ? `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒` : `${seconds} 秒`
  }
  const parts: string[] = []
  if (Math.abs(clock.live) < 2000) parts.push("这台机器的时钟和浏览器一致")
  else parts.push(`这台机器的时钟${clock.live < 0 ? "快" : "慢"}了 ${describe(clock.live)}`)
  if (Math.abs(clock.compensated) >= 2000) parts.push(`已补偿：之后写入的事件按浏览器的正确时间记录`)
  return parts.join("；")
}

function Row({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div>
        <div className="font-medium">{label}</div>
        <div className="text-meta text-muted-foreground">{hint}</div>
      </div>
      {children}
    </div>
  )
}

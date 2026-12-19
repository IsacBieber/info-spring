import { useEffect, useState } from "react"
import { FolderOpen } from "lucide-react"
import { toast } from "sonner"
import { PaperSettings } from "@/components/PaperSettings"
import { DirPicker } from "@/components/DirPicker"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { getJson, op, postJson, reasonOf } from "@/lib/api"
import { useSettings } from "@/state/settings"
import { PageHeader, Section } from "@/components/Section"
import { ThemeSwitch } from "@/components/ThemeSwitch"

export function Settings() {
  const { libraryPath, setLibraryPath } = useSettings()
  const [current, setCurrent] = useState("")
  const [draft, setDraft] = useState(libraryPath)
  const [picker, setPicker] = useState(false)
  const [saving, setSaving] = useState(false)
  const [backingUp, setBackingUp] = useState(false)
  const [lastBackup, setLastBackup] = useState<string | null>(null)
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

  const backup = async () => {
    setBackingUp(true)
    const result = await op<{ path: string }>("backup")
    setBackingUp(false)
    if (!result.ok) {
      toast.error(reasonOf(result))
      return
    }
    setLastBackup(result.result.path)
    toast.success("已备份")
  }

  return (
    <div className="spring-enter mx-auto max-w-[820px] px-4 py-8 md:px-8 md:py-10">
      <PageHeader title="设置" />
      <div className="space-y-5">
        <Section title="外观" bodyClassName="divide-y">
          <Row label="主题" hint="切换整个应用的配色">
            <div className="w-full sm:w-auto"><ThemeSwitch /></div>
          </Row>
          <div className="px-5 py-5">
            <h3 className="mb-4 font-medium">笔记排版</h3>
            <PaperSettings preview/>
          </div>
        </Section>
        <Section title="知识库" bodyClassName="divide-y">
          <div className="space-y-2 px-5 py-4 [overflow-wrap:anywhere]">
            <label htmlFor="library-path" className="font-medium">位置</label>
            <div className="text-meta text-muted-foreground">
              一个库可以放任意多棵树。{current !== "" ? `当前库：${current}。` : ""}选定后重启服务生效。
            </div>
            <div className="flex flex-wrap gap-2 sm:flex-nowrap">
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
          <Row label="备份" hint={lastBackup ? `已备份到 ${lastBackup}` : "把整个库复制一份，放在库旁边的 backups 文件夹里，可用来恢复"}>
            <Button variant="outline" size="sm" disabled={backingUp} onClick={() => void backup()}>{backingUp ? "备份中…" : "立即备份"}</Button>
          </Row>
        </Section>
      </div>
      <DirPicker open={picker} initialPath={draft.trim() === "" ? undefined : draft.trim()} onOpenChange={setPicker} onPick={setDraft} />
    </div>
  )
}

function Row({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 [overflow-wrap:anywhere]">
      <div>
        <div className="font-medium">{label}</div>
        <div className="text-meta text-muted-foreground">{hint}</div>
      </div>
      {children}
    </div>
  )
}

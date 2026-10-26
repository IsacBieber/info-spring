import { useEffect, useState } from "react"
import { CornerLeftUp, Folder, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { getJson, postJson, reasonOf } from "@/lib/api"

/** 网络卡住时别让人干等：超时就当失败，走兜底。 */
function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return Promise.race([work, new Promise<T>((_, reject) => setTimeout(() => reject(new Error("服务没有响应，稍后再试")), ms))])
}

type Listing = {
  path: string
  parent: string | null
  home: string
  dirs: { name: string; path: string }[]
}

// 选库位置的文件夹浏览器：列目录发生在服务那边（浏览器拿不到本机绝对路径），
// 这里只负责点击进出、建目录，最后把绝对路径交回去。
export function DirPicker({
  open,
  initialPath,
  onOpenChange,
  onPick,
}: {
  open: boolean
  initialPath?: string
  onOpenChange: (open: boolean) => void
  onPick: (path: string) => void
}) {
  const [listing, setListing] = useState<Listing | null>(null)
  const [typed, setTyped] = useState("")
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)
  const [newFolder, setNewFolder] = useState("")
  const [creating, setCreating] = useState(false)

  // 读一个目录；初始路径无效（比如旧版留下的 Windows 路径）就自动退回主目录
  const go = async (path: string, fallbackToHome = true): Promise<void> => {
    setLoading(true)
    setError("")
    try {
      const next = await withTimeout(getJson<Listing>(`/api/fs/dirs?path=${encodeURIComponent(path)}`), 10_000)
      setListing(next)
      setTyped(next.path)
      setLoading(false)
    } catch (e) {
      if (fallbackToHome && path !== "") {
        setLoading(false)
        await go("", false)
        return
      }
      setLoading(false)
      setError(e instanceof Error ? e.message : "读不了这个文件夹")
    }
  }

  useEffect(() => {
    if (!open) return
    void go(initialPath ?? "")
    setNewFolder("")
    setError("")
    // 只在打开时定位一次；之后由用户点击驱动
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const create = async () => {
    const name = newFolder.trim()
    if (!listing || name === "") return
    setCreating(true)
    const target = `${listing.path.replace(/[\\/]+$/, "")}/${name}`
    const result = await postJson<{ path: string }>("/api/fs/mkdir", { path: target })
    setCreating(false)
    if (!result.ok) {
      setError(reasonOf(result))
      return
    }
    setNewFolder("")
    await go(result.result.path)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>选择文件夹</DialogTitle>
          <DialogDescription>库就放在这个文件夹里；选好后重启服务生效。</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <div className="flex gap-2">
            <Input
              value={typed}
              spellCheck={false}
              className="font-mono text-meta"
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void go(typed)
              }}
              aria-label="文件夹路径"
            />
            <Button variant="outline" size="sm" onClick={() => void go(typed)} disabled={loading}>
              前往
            </Button>
          </div>
          <div className="flex items-center gap-2 text-meta text-muted-foreground">
            <Button variant="ghost" size="sm" className="h-7 px-2" disabled={!listing?.parent || loading} onClick={() => listing?.parent && void go(listing.parent)}>
              <CornerLeftUp className="size-4" />上一级
            </Button>
            <span className="truncate">{loading ? "读取中…" : listing?.path ?? ""}</span>
          </div>
          <div className="h-64 overflow-auto rounded-md border">
            {loading && (
              <div className="flex h-full items-center justify-center text-muted-foreground">
                <Loader2 className="size-4 animate-spin" />
              </div>
            )}
            {!loading && listing?.dirs.length === 0 && <div className="p-4 text-meta text-muted-foreground">这个文件夹下面没有子文件夹。</div>}
            {!loading &&
              listing?.dirs.map((dir) => (
                <button
                  key={dir.path}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted"
                  onClick={() => void go(dir.path)}
                  title={dir.path}
                >
                  <Folder className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">{dir.name}</span>
                </button>
              ))}
          </div>
          {error !== "" && <p className="text-meta text-destructive">{error}</p>}
          <div className="flex gap-2">
            <Input
              value={newFolder}
              placeholder="新文件夹名字"
              onChange={(e) => setNewFolder(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void create()
              }}
            />
            <Button variant="outline" size="sm" onClick={() => void create()} disabled={creating || newFolder.trim() === "" || !listing}>
              新建
            </Button>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            disabled={!listing}
            onClick={() => {
              if (!listing) return
              onPick(listing.path)
              onOpenChange(false)
            }}
          >
            用这个文件夹
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

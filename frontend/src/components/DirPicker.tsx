import { useEffect, useRef, useState } from "react"
import { CornerLeftUp, Folder, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { getJson, postJson, reasonOf } from "@/lib/api"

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
  const session = useRef(0)
  const request = useRef(0)
  const navigation = useRef<AbortController | null>(null)

  // 读一个目录；初始路径无效（比如旧版留下的 Windows 路径）就自动退回主目录
  const go = async (path: string, fallbackToHome = true): Promise<void> => {
    const version = ++request.current
    navigation.current?.abort()
    const controller = new AbortController()
    navigation.current = controller
    let timedOut = false
    const timeout = setTimeout(() => { timedOut = true; controller.abort() }, 10_000)
    setLoading(true)
    setError("")
    try {
      const next = await getJson<Listing>(`/api/fs/dirs?path=${encodeURIComponent(path)}`, controller.signal)
      if (version !== request.current) return
      setListing(next)
      setTyped(next.path)
    } catch (e) {
      if (version !== request.current) return
      if (fallbackToHome && path !== "") {
        await go("", false)
        return
      }
      setError(timedOut ? "服务没有响应，稍后再试" : e instanceof Error ? e.message : "读不了这个文件夹")
    } finally {
      clearTimeout(timeout)
      if (version === request.current) {
        navigation.current = null
        setLoading(false)
      }
    }
  }

  useEffect(() => {
    if (!open) return
    session.current++
    setListing(null)
    setCreating(false)
    void go(initialPath ?? "")
    setNewFolder("")
    setError("")
    return () => {
      session.current++
      request.current++
      navigation.current?.abort()
      navigation.current = null
    }
    // 只在打开时定位一次；之后由用户点击驱动
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const create = async () => {
    const name = newFolder.trim()
    if (!listing || name === "" || loading || creating) return
    const opened = session.current, version = request.current
    setCreating(true)
    const target = `${listing.path.replace(/[\\/]+$/, "")}/${name}`
    const result = await postJson<{ path: string }>("/api/fs/mkdir", { path: target })
    if (opened !== session.current) return
    setCreating(false)
    if (version !== request.current) return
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
              disabled={creating}
              className="font-mono text-meta"
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !creating) void go(typed)
              }}
              aria-label="文件夹路径"
            />
            <Button variant="outline" size="sm" onClick={() => void go(typed)} disabled={loading || creating}>
              前往
            </Button>
          </div>
          <div className="flex items-center gap-2 text-meta text-muted-foreground">
            <Button variant="ghost" size="sm" className="h-7 px-2" disabled={!listing?.parent || loading || creating} onClick={() => listing?.parent && void go(listing.parent)}>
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
                  disabled={creating}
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
              disabled={creating}
              onChange={(e) => setNewFolder(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void create()
              }}
            />
            <Button variant="outline" size="sm" onClick={() => void create()} disabled={creating || loading || newFolder.trim() === "" || !listing}>
              新建
            </Button>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            disabled={!listing || loading || creating}
            onClick={() => {
              if (!listing || loading || creating) return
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

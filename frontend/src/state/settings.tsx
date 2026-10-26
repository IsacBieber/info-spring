import { createContext, useContext, useEffect, type ReactNode } from "react"
import { getJson, postJson } from "@/lib/api"
import { usePersistentState } from "@/lib/usePersistentState"
import { useMediaQuery } from "@/lib/useMediaQuery"

export type ThemeChoice = "system" | "light" | "dark"

type Settings = {
  theme: ThemeChoice
  resolvedTheme: "light" | "dark"
  setTheme: (c: ThemeChoice) => void
  libraryPath: string
  setLibraryPath: (p: string) => void
}

const SettingsContext = createContext<Settings | null>(null)

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = usePersistentState<ThemeChoice>("info-spring-theme", "system")
  const [libraryPath, setLibraryPath] = usePersistentState("info-spring-library-path", "")
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)")
  const resolvedTheme = theme === "system" ? (systemDark ? "dark" : "light") : theme

  // 主题记在服务那边：换端口、换浏览器都还在；localStorage 只做离线兜底
  useEffect(() => {
    getJson<{ theme: ThemeChoice | null }>("/api/settings")
      .then((saved) => {
        if (saved.theme !== null) setThemeState(saved.theme)
      })
      .catch(() => {
        // 老服务没有这个接口：用本机存的
      })
  }, [])

  const setTheme = (choice: ThemeChoice) => {
    setThemeState(choice)
    void postJson("/api/settings/theme", { theme: choice })
  }

  useEffect(() => {
    document.documentElement.classList.toggle("dark", resolvedTheme === "dark")
  }, [resolvedTheme])

  return (
    <SettingsContext.Provider value={{ theme, resolvedTheme, setTheme, libraryPath, setLibraryPath }}>
      {children}
    </SettingsContext.Provider>
  )
}

export function useSettings() {
  const ctx = useContext(SettingsContext)
  if (!ctx) throw new Error("useSettings 必须在 SettingsProvider 内使用")
  return ctx
}

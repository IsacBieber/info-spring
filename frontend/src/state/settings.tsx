import { createContext, useContext, useEffect, type ReactNode } from "react"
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
  const [theme, setTheme] = usePersistentState<ThemeChoice>("info-spring-theme", "system")
  const [libraryPath, setLibraryPath] = usePersistentState("info-spring-library-path", "D:\\EGG\\spring-home")
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)")
  const resolvedTheme = theme === "system" ? (systemDark ? "dark" : "light") : theme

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

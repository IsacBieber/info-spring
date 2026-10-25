import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "./index.css"
import App from "./App"
import { PAGE_IDS, PANE_DEFAULTS } from "@/app/pages"
import { DataProvider } from "@/state/data"
import { SettingsProvider } from "@/state/settings"
import { UiProvider } from "@/state/ui"
import { TooltipProvider } from "@/components/ui/tooltip"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SettingsProvider>
      <DataProvider>
        <UiProvider pageIds={PAGE_IDS} paneDefaults={PANE_DEFAULTS}>
          <TooltipProvider>
            <App />
          </TooltipProvider>
        </UiProvider>
      </DataProvider>
    </SettingsProvider>
  </StrictMode>,
)

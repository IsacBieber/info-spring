import { BAR, ExpandButton } from "@/components/PaneButtons"
import { cn } from "@/lib/utils"
import { useUi } from "@/state/ui"
import { NoteEditor } from "./NoteEditor"
import { NoteTabs } from "./NoteTabs"
import { Welcome } from "./Welcome"
import { folderPath, useNotes } from "./useNotes"

export function NotesMain() {
  const { folders, note, create } = useNotes()
  const { notebook } = useUi()
  return (
    <div className="note-workspace flex h-full min-w-0 flex-col bg-card">
      {!notebook.writing && <header className={cn("flex items-center gap-1 px-3", BAR)}>
        <ExpandButton />
        {note && <NoteTabs/>}
      </header>}
      {note ? (
        <NoteEditor key={note.id} note={note} path={folderPath(folders, note.folderId).map(f => f.name)}/>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto"><Welcome onNew={() => void create()} /></div>
      )}
    </div>
  )
}

import { NotebookHub } from "./NotebookHub"
import { NewNoteDialog } from "./NewNoteDialog"
import { useUi } from "@/state/ui"
import { NoteEditor } from "./NoteEditor"
import { NoteHeader } from "./NoteTabs"
import { Welcome } from "./Welcome"
import { folderPath, useNotes } from "./useNotes"

export function NotesMain() {
  const { folders, notes, note, create } = useNotes()
  const { notebook } = useUi()
  const view = notebook.view ?? (!note && notes.length ? "all" : null)
  return (
    <div className="note-workspace flex h-full min-w-0 flex-col bg-card">
      {view && note && <NoteHeader/>}
      {!view && !note && <NoteHeader/>}
      {notebook.composer && <NewNoteDialog initial={notebook.composer}/>}
      {view ? <NotebookHub view={view}/> : note ? (
        <NoteEditor key={note.id} note={note} path={folderPath(folders, note.folderId).map(f => f.name)}/>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto"><Welcome onNew={() => void create()} /></div>
      )}
    </div>
  )
}

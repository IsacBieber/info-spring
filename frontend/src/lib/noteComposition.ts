import { useCallback, useState } from "react"
import type { EditorView } from "@tiptap/pm/view"
import { compositionResult, isCompositionKey, recoverComposition } from "./noteInput"

type Result = "committed" | "cancelled" | "interrupted"

// input 有时只报告末字，compositionend 报告整个词。只在两者不一致时检查当前光标。
function endsAtCaret(field: HTMLElement, word: string) {
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
    return field.value.endsWith(word, field.selectionEnd ?? field.value.length)
  }
  const selection = field.ownerDocument.getSelection()
  const node = selection?.focusNode
  return !!selection && node instanceof Text && field.contains(node) && node.data.endsWith(word, selection.focusOffset)
}

// 异常顺序下只认原位置的一次完整替换或精确撤回，不能仅凭下一次 input.data 放行。
// 临时引用单个控件或同一文字节点，节点被替换、跨节点选区都不猜测。
function captureRange(field: HTMLElement) {
  let read: () => string | undefined
  let from: number, to: number
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
    if (field.selectionStart == null || field.selectionEnd == null) return
    read = () => field.value
    from = field.selectionStart
    to = field.selectionEnd
  } else {
    const selection = field.ownerDocument.getSelection()
    const node = selection?.focusNode
    if (!selection || !(node instanceof Text) || selection.anchorNode !== node || !field.contains(node)) return
    read = () => field.contains(node) ? node.data : undefined
    from = Math.min(selection.anchorOffset, selection.focusOffset)
    to = Math.max(selection.anchorOffset, selection.focusOffset)
  }
  const original = read()
  if (original === undefined) return
  return (replacement?: string) => read() === (replacement === undefined
    ? original : original.slice(0, from) + replacement + original.slice(to))
}

/** 组合输入只属于发起它的控件。结束后等富文本编辑器处理完最后一条 DOM 变化。 */
export function watchNoteComposition(area: HTMLElement, begin: (field: HTMLElement, selected: string) => (result: Result) => void) {
  let current: {
    field: HTMLElement
    finish: (result: Result) => void
    input: string | null
    matches: ReturnType<typeof captureRange>
    observed?: string
    waiting?: { provisional: string | null; restarted: boolean }
    removing?: boolean
    ending?: string
    result?: Result
  } | undefined

  function finish() {
    const active = current
    if (!active) return
    current = undefined
    document.removeEventListener("pointerdown", guard, true)
    document.removeEventListener("mousedown", guard, true)
    document.removeEventListener("click", guard, true)
    active.finish(active.result ?? "interrupted")
  }

  function guard(event: MouseEvent) {
    if (!current || current.result || !(event.target instanceof Element)) return
    // 点击另一篇、标题或工具栏会使浏览器把尚未确认的拼音作为正文交给编辑器。
    const target = event.target
    if (target === current.field || (current.field.contains(target) && !target.closest("input,button,a"))) return
    if (!target.closest(".note-workspace,.note-sidebar,[role=dialog],[data-slot=dialog-overlay],button,a")) return
    event.preventDefault()
    event.stopPropagation()
  }

  function start(event: CompositionEvent) {
    if (!(event.target instanceof HTMLElement)) return
    const field = area instanceof HTMLInputElement ? area : event.target.closest<HTMLElement>("#note-title,.bn-editor")
    if (!field) return
    if (current && !current.result) {
      if (current.waiting && current.field === field) current.waiting.restarted = true
      return
    }
    finish()
    current = { field, matches: captureRange(field), finish: begin(field, event.data ?? ""), input: null }
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) current.observed = field.value
    document.addEventListener("pointerdown", guard, true)
    document.addEventListener("mousedown", guard, true)
    document.addEventListener("click", guard, true)
  }
  function progress(event: Event) {
    const active = current
    if (!active || active.result || !(event.target instanceof Node) || !active.field.contains(event.target)) return
    const waiting = active.waiting
    let replacement: string | null = null
    if (event instanceof InputEvent) {
      // 撤销选区上的拼音时，Chromium 的 input.data 仍可能是刚撤掉的拼音。
      active.input = active.removing ? null : event.data
      active.removing = false
      if (waiting && !event.isComposing && event.inputType === "insertText") replacement = event.data
    } else if (event instanceof CompositionEvent) {
      if (!waiting) active.ending = event.data ?? ""
      else {
        if (waiting.restarted && active.input === event.data) replacement = event.data
        waiting.restarted = false
      }
    } else return
    const { ending, input, matches, field } = active
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
      // 控件已经显示末字不代表受控标题已收到 input。不可用光标处文本替代这次通知。
      if (event instanceof InputEvent) active.observed = field.value
      else if (active.observed !== field.value) {
        active.waiting ??= { provisional: input, restarted: false }
        return
      }
    }
    if (waiting) {
      if (waiting.restarted || !matches) return
      // 保留上一轮的结束值。后续输入须原位完整替换，不把紧随其后的追加误作确认。
      active.result = recoverComposition(ending, input, waiting.provisional, replacement, matches)
    } else {
      active.result = compositionResult(ending, input, !!ending && ending !== input && endsAtCaret(active.field, ending))
      if (ending !== undefined && !active.result) active.waiting = { provisional: input, restarted: false }
    }
    if (active.result) queueMicrotask(() => { if (current === active) finish() })
  }
  function key(event: KeyboardEvent) {
    // 保留输入法本身的确认、取消动作，不把候选键转交给编辑器快捷键。
    if (!isCompositionKey(event, !!current && !current.result)) return
    // 光阻止事件传播仍会触发浏览器的 Tab 移焦，失焦时拼音会被强制提交。
    if (event.key === "Tab") event.preventDefault()
    event.stopPropagation()
  }
  function beforeInput(event: InputEvent) {
    if (!current || current.result || !(event.target instanceof Node) || !current.field.contains(event.target)) return
    current.removing = event.inputType === "insertCompositionText" && event.data === ""
    if (event.inputType === "insertParagraph" || event.inputType === "insertLineBreak") {
      event.preventDefault()
      event.stopPropagation()
    }
  }
  area.addEventListener("compositionstart", start, true)
  area.addEventListener("input", progress, true)
  area.addEventListener("compositionend", progress)
  area.addEventListener("keydown", key, true)
  area.addEventListener("beforeinput", beforeInput, true)
  return () => {
    area.removeEventListener("compositionstart", start, true)
    area.removeEventListener("input", progress, true)
    area.removeEventListener("compositionend", progress)
    area.removeEventListener("keydown", key, true)
    area.removeEventListener("beforeinput", beforeInput, true)
    finish()
  }
}

// Shift 选字后紧接着输入时，编辑器可能还没处理 selectionchange，以当前 DOM 选区为准。
export function editorSelection(view: EditorView | undefined) {
  const selection = view?.dom.ownerDocument.getSelection()
  if (!view || !selection?.rangeCount || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  if (!view.dom.contains(range.commonAncestorContainer)) return
  return {
    from: view.posAtDOM(range.startContainer, range.startOffset),
    to: view.posAtDOM(range.endContainer, range.endOffset),
  }
}

// 只有原选区恰好被删、其余字符完全没变时，取消选字才恢复原字。
export function nameSelection(field: HTMLInputElement | HTMLTextAreaElement, selected: string) {
  const from = field.selectionStart
  const to = field.selectionEnd
  if (!selected || from == null || to == null || field.value.slice(from, to) !== selected) return
  const removed = field.value.slice(0, from) + field.value.slice(to)
  return () => {
    if (field.value !== removed) return
    field.setRangeText(selected, from, from, "end")
    return field.value
  }
}

/** 新建标题、文件夹改名也会在点击或失焦时提交。只在当前输入框挂载期间监听。 */
export function useNoteNameInput(setValue: (value: string) => void) {
  const [choosing, setChoosing] = useState(false)
  const ref = useCallback((input: HTMLInputElement | null) => {
    if (!input) return
    return watchNoteComposition(input, (_, selected) => {
      const restore = nameSelection(input, selected)
      setChoosing(true)
      return result => {
        const value = result === "cancelled" ? restore?.() : undefined
        if (value !== undefined) setValue(value)
        setChoosing(false)
      }
    })
  }, [setValue])
  return { ref, choosing }
}

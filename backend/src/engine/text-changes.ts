import type { TypedEvent } from "../../../shared/schema/event-schemas";
import type { LibraryState } from "./state";

// 只为已经在检索的库记少量变动的编号。无正文、无持久化；换状态、漏事件、
// 多个索引交替消费或大量导入时，直接回退到按当前状态核对，正确性不依赖缓存。
type Delta = { since: number; end: number; keys: Set<string> };
const deltas = new WeakMap<LibraryState, Delta>();

export function takeTextChanges(state: LibraryState, since: number): Set<string> | null {
  const old = deltas.get(state);
  deltas.set(state, { since: state.seq, end: state.seq, keys: new Set() });
  return old && old.since === since && old.end === state.seq ? old.keys : null;
}

export function trackTextChange(state: LibraryState, event: TypedEvent): void {
  const delta = deltas.get(state);
  if (!delta) return;
  if (delta.end + 1 !== event.seq || delta.keys.size >= 2048) {
    deltas.delete(state);
    return;
  }
  delta.end = event.seq;
  switch (event.type) {
    case "record_created":
    case "content_revised":
    case "root_state_updated":
      delta.keys.add("record:" + event.payload.record_id);
      break;
    case "record_superseded":
      delta.keys.add("record:" + event.payload.old_id);
      break;
    case "source_captured":
      delta.keys.add("source:" + event.payload.source_id);
      break;
    case "note_created":
    case "note_saved":
    case "note_trashed":
    case "note_restored":
      delta.keys.add("note:" + event.payload.note_id);
      break;
  }
}

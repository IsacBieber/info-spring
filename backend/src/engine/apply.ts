/**
 * 套用一条事件（代码改进方案 3.4）：增量写入、启动恢复、全量重放、撤回后重算都调用它。
 *
 * 定义以事件与派生值第 3 节、规则总表第 E 组为准；与 test/oracle 的“按定义直接算”逐条一致（T-20）。
 * 顺序固定：先改基础投影（内容、位置、版本、作者、关系、索引），再改状态类
 * （矛盾数 → 起点相关的字段 → 待复核 → 依据 → 最近活动），因为后者依赖前者。
 */
import type { EventOf, TypedEvent } from "../../../shared/schema/event-schemas";
import type { StoredEvent } from "../../../shared/schema/events";
import { findQuote } from "../../../shared/text";
import { DIRECTIONS, effectsForCell, matrixRowForEvent } from "./matrix";
import { updateEvidence } from "./evidence";
import { trackTextChange } from "./text-changes";
import { indexedForm, reindex, type IndexedForm, type KeyPoint, type LibraryState, type RecordState, type Relation } from "./state";

function must(state: LibraryState, recordId: string): RecordState {
  const record = state.records.get(recordId);
  if (record === undefined) throw new Error(`记录 ${recordId} 不存在`);
  return record;
}

/** S6：事件“触及”记录，最近活动推到这条事件。 */
function touch(state: LibraryState, recordId: string | null, seq: number): void {
  if (recordId === null) return;
  const record = state.records.get(recordId);
  if (record !== undefined && record.lastSeq < seq) record.lastSeq = seq;
}

function citedSources(record: RecordState): Set<string> {
  return new Set(record.keyPoints.flatMap((keyPoint) => (keyPoint.cite === undefined ? [] : [keyPoint.cite.source_id])));
}

/** 改记录文字前取它在文字索引里的样子；不在维护文字索引（批量重放）时不取。 */
function textBefore(state: LibraryState, record: RecordState | undefined): IndexedForm | null {
  return state.textIndexed ? indexedForm(record) : null;
}

/** 改完按差更新文字索引。 */
function textAfter(state: LibraryState, record: RecordState, before: IndexedForm | null): void {
  if (before !== null) reindex(state, record.id, before, indexedForm(record));
}

/** 记录的结论或有效性变了：重建它的“引了哪些原文”索引和 P9 引文区间。 */
function reindexCites(state: LibraryState, record: RecordState, before: ReadonlySet<string>): void {
  const after = citedSources(record);
  for (const source of before) if (!after.has(source)) state.citers.delete(source, record.id);
  for (const source of after) state.citers.add(source, record.id);
  // 先去掉这条记录原有的全部区间（它们只可能挂在改前引过的原文下），再按现在的结论重建
  for (const source of before) {
    for (const key of [...state.rangesBySource.get(source)]) {
      if (state.quoteRanges.get(key)?.record_id !== record.id) continue;
      state.quoteRanges.delete(key);
      state.rangesBySource.delete(source, key);
    }
  }
  if (!record.valid) return; // 被取代的记录：区间移除
  for (const keyPoint of record.keyPoints) {
    if (keyPoint.cite === undefined) continue;
    const text = state.sources.get(keyPoint.cite.source_id)?.text;
    if (text === undefined) continue;
    const found = findQuote(text, keyPoint.cite.quote);
    if (found.kind !== "found") continue;
    state.rangesBySource.add(keyPoint.cite.source_id, `${record.id}:${keyPoint.kp_id}`);
    state.quoteRanges.set(`${record.id}:${keyPoint.kp_id}`, {
      source_id: keyPoint.cite.source_id,
      start: found.originalStart,
      end: found.originalEnd,
      record_id: record.id,
      kp_id: keyPoint.kp_id,
    });
  }
}

/** 普通修订不改出处。复用已匹配的位置，但仍按结论顺序移到末尾，与旧快照顺序一致。 */
function refreshCiteOrder(state: LibraryState, record: RecordState): void {
  if (!record.valid) return;
  for (const { cite, kp_id } of record.keyPoints) {
    if (!cite) continue;
    const key = `${record.id}:${kp_id}`;
    const range = state.quoteRanges.get(key);
    if (range?.record_id !== record.id || range.source_id !== cite.source_id) {
      // 旧数据可能有未匹配的引文，按原路径重新检查。
      reindexCites(state, record, citedSources(record));
      return;
    }
    state.quoteRanges.delete(key);
    state.quoteRanges.set(key, range);
    state.rangesBySource.delete(cite.source_id, key);
    state.rangesBySource.add(cite.source_id, key);
  }
}

function setBasis(state: LibraryState, record: RecordState, basis: RecordState["basis"]): void {
  for (const ref of record.basis ?? []) state.basisOf.delete(ref.record_id, record.id);
  record.basis = basis;
  for (const ref of basis ?? []) state.basisOf.add(ref.record_id, record.id);
}

/** S1：有效记录的未解决矛盾数 = 两端都有效的矛盾关系条数。 */
function recountContradictions(state: LibraryState, recordId: string): void {
  const record = state.records.get(recordId);
  if (record === undefined) return;
  if (!record.valid) {
    record.contradictions = 0;
    return;
  }
  let count = 0;
  for (const relationId of state.contradictionsOf.get(recordId)) {
    const relation = state.relations.get(relationId);
    if (relation === undefined) continue;
    const other = relation.from === recordId ? relation.to : relation.from;
    if (state.records.get(other)?.valid === true) count += 1;
  }
  record.contradictions = count;
}

function contradictionPartners(state: LibraryState, recordId: string): string[] {
  return [...state.contradictionsOf.get(recordId)].flatMap((relationId) => {
    const relation = state.relations.get(relationId);
    if (relation === undefined) return [];
    return [relation.from === recordId ? relation.to : relation.from];
  });
}

function nextKeyPointId(existing: readonly KeyPoint[]): string {
  const used = new Set(existing.map((keyPoint) => keyPoint.kp_id));
  let next = existing.length + 1;
  while (used.has(`k${next}`)) next += 1;
  return `k${next}`;
}

/** 修订内容（P1、P3 的一处）。 */
function revise(record: RecordState, aspect: string, value: unknown, actor: string): void {
  if (aspect === "title" || aspect === "purpose" || aspect === "detail") {
    record[aspect] = typeof value === "string" ? value : "";
    record.authors.set(aspect, actor);
  } else if (aspect.startsWith("key:")) {
    const kpId = aspect.slice("key:".length);
    const index = record.keyPoints.findIndex((keyPoint) => keyPoint.kp_id === kpId);
    const old = record.keyPoints[index];
    if (old === undefined) throw new Error(`关键结论 ${kpId} 不存在`);
    if (typeof value === "string") {
      record.keyPoints[index] = { ...old, text: value };
    } else if (value !== null && typeof value === "object") {
      const patch = value as { text?: string; cite?: KeyPoint["cite"] };
      const cite = patch.cite ?? old.cite;
      record.keyPoints[index] = { kp_id: old.kp_id, text: patch.text ?? old.text, ...(cite === undefined ? {} : { cite }) };
    }
    record.authors.set(aspect, actor);
  } else if (aspect === "key_add") {
    const patch = (value ?? {}) as { kp_id?: string; text?: string; cite?: KeyPoint["cite"] };
    const used = new Set(record.keyPoints.map((keyPoint) => keyPoint.kp_id));
    const kpId = patch.kp_id === undefined || used.has(patch.kp_id) ? nextKeyPointId(record.keyPoints) : patch.kp_id;
    record.keyPoints.push({ kp_id: kpId, text: patch.text ?? "", ...(patch.cite === undefined ? {} : { cite: patch.cite }) });
    record.authors.set(`key:${kpId}`, actor);
  } else if (aspect.startsWith("key_remove:")) {
    const kpId = aspect.slice("key_remove:".length);
    record.keyPoints = record.keyPoints.filter((keyPoint) => keyPoint.kp_id !== kpId);
    record.authors.delete(`key:${kpId}`);
  } else {
    throw new Error(`不认识的修订位置 ${aspect}`);
  }
}

function createRecord(state: LibraryState, event: EventOf<"record_created">): void {
  const payload = event.payload;
  if (state.records.has(payload.record_id)) throw new Error(`记录 ${payload.record_id} 已存在`);
  const record: RecordState = {
    id: payload.record_id,
    title: payload.title,
    purpose: payload.purpose,
    keyPoints: payload.key_points.map((keyPoint) => ({ kp_id: keyPoint.kp_id, text: keyPoint.text, ...(keyPoint.cite === undefined ? {} : { cite: keyPoint.cite }) })),
    detail: payload.detail,
    goal: payload.root_state?.goal ?? null,
    progress: payload.root_state?.progress ?? null,
    basis: null,
    parent: payload.parent_id,
    positionSeq: event.seq,
    semantic: 1,
    position: 1,
    content: 1,
    authors: new Map(),
    valid: true,
    supersededBy: null,
    marked: false,
    contradictions: 0,
    contentAuthor: event.actor,
    contentVia: event.via,
    judgedVersion: null,
    verdict: null,
    judge: null,
    evidence: false,
    evidenceParent: null,
    lastChecked: 0,
    lastJudged: 0,
    checked: false,
    lastSeq: event.seq,
  };
  for (const aspect of ["title", "purpose", "detail"]) record.authors.set(aspect, event.actor);
  for (const keyPoint of record.keyPoints) record.authors.set(`key:${keyPoint.kp_id}`, event.actor);
  if (payload.root_state !== undefined) {
    record.authors.set("goal", event.actor);
    record.authors.set("progress", event.actor);
  }
  state.records.set(record.id, record);
  if (record.parent !== null) state.children.add(record.parent, record.id);
  if (payload.root_state !== undefined) setBasis(state, record, payload.root_state.basis);
  reindexCites(state, record, new Set());
  textAfter(state, record, textBefore(state, undefined));
  touch(state, record.parent, event.seq);
}

function addRelation(state: LibraryState, event: EventOf<"relation_added">): void {
  const payload = event.payload;
  const undirected = payload.type === "矛盾" || payload.type === "相关";
  const [from, to] = undirected && payload.from > payload.to ? [payload.to, payload.from] : [payload.from, payload.to];
  const relation: Relation = { id: payload.relation_id, type: payload.type, from, to, reason: payload.reason, cite: payload.cite, addedSeq: event.seq };
  state.relations.set(relation.id, relation);
  state.relationsOf.add(from, relation.id);
  state.relationsOf.add(to, relation.id);
  if (relation.type === "支持") {
    state.supportOut.add(from, relation.id);
    state.supportIn.add(to, relation.id);
  }
  if (relation.type === "矛盾") {
    state.contradictionsOf.add(from, relation.id);
    state.contradictionsOf.add(to, relation.id);
  }
  for (const end of [from, to]) {
    must(state, end).semantic += 1;
    touch(state, end, event.seq);
  }
}

function withdrawRelation(state: LibraryState, relation: Relation, seq: number): void {
  state.relations.delete(relation.id);
  state.relationsOf.delete(relation.from, relation.id);
  state.relationsOf.delete(relation.to, relation.id);
  state.supportOut.delete(relation.from, relation.id);
  state.supportIn.delete(relation.to, relation.id);
  state.contradictionsOf.delete(relation.from, relation.id);
  state.contradictionsOf.delete(relation.to, relation.id);
  for (const end of [relation.from, relation.to]) {
    must(state, end).semantic += 1;
    touch(state, end, seq);
  }
}

/** 变化矩阵标“查”的格：对应方向上的有效记录标为待复核（规则总表 D8）。 */
function markReviewTodo(state: LibraryState, event: TypedEvent, centers: readonly string[], withdrawn: Relation | null): void {
  const raw = { type: event.type, payload: event.payload } as unknown as StoredEvent;
  const row = matrixRowForEvent(raw);
  if (row === null) return;
  // 同一事件反复标记同一条记录结果相同，直接遍历反向索引，不分配中间数组和去重集合。
  const mark = (id: string): void => {
    const record = state.records.get(id);
    if (record?.valid === true && record.lastChecked < event.seq) record.lastChecked = event.seq;
  };
  for (const direction of DIRECTIONS) {
    if (!effectsForCell(row, direction, raw, withdrawn?.type ?? null).includes("查")) continue;
    if (direction === "被支持者" && withdrawn !== null) {
      if (withdrawn.type === "支持") mark(withdrawn.to);
      continue;
    }
    if (direction === "引用者" && event.type === "source_captured") {
      const previous = event.payload.previous_source_id;
      if (previous !== null) for (const id of state.citers.get(previous)) mark(id);
      continue;
    }
    for (const id of centers) {
      switch (direction) {
        case "被支持者":
          for (const key of state.supportOut.get(id)) {
            const relation = state.relations.get(key);
            if (relation) mark(relation.to);
          }
          break;
        case "矛盾方":
          for (const key of state.contradictionsOf.get(id)) {
            const relation = state.relations.get(key);
            if (relation) mark(relation.from === id ? relation.to : relation.from);
          }
          break;
        case "引用者":
          for (const ref of state.basisOf.get(id)) mark(ref);
          break;
        case "自身":
          mark(id);
          break;
        case "父": {
          const parent = state.records.get(id)?.parent;
          if (parent != null) mark(parent);
          break;
        }
        case "子":
          for (const child of state.children.get(id)) mark(child);
          break;
      }
    }
  }
}

/** 记下被评审改动盯着的记录这次被改了（语义变化或移动）。 */
function noteChanges(state: LibraryState, event: TypedEvent, centers: readonly string[], withdrawn: Relation | null): void {
  if (state.review.watch.size === 0) return;
  let changed: readonly string[] = [];
  let position = false;
  switch (event.type) {
    case "record_moved":
      changed = [event.payload.record_id];
      position = true;
      break;
    case "content_revised":
    case "root_state_updated":
    case "decision_marked":
    case "decision_unmarked":
    case "record_superseded":
    case "relation_added":
      changed = centers;
      break;
    case "relation_withdrawn":
      changed = withdrawn === null ? [] : [withdrawn.from, withdrawn.to];
      break;
    default:
      return;
  }
  for (const id of changed) state.review.watch.get(id)?.push({ seq: event.seq, via: event.via, position });
}

/**
 * 连续修订不会改变支持、矛盾、根依据和有效性。重放时每条被修订的记录只需用最后一次序号
 * 标记周边记录。多条记录指向同一处时取最大序号；遇到其他事件之前必须结清。
 * 版本、作者、引用区间、评审监视和依据等其余变化仍逐条执行。
 */
export class RevisionChecks {
  private readonly latest = new Map<string, EventOf<"content_revised">>();

  defer(event: EventOf<"content_revised">): void {
    this.latest.set(event.payload.record_id, event);
  }

  flush(state: LibraryState): void {
    if (this.latest.size === 0) return;
    for (const [id, event] of this.latest) markReviewTodo(state, event, [id], null);
    this.latest.clear();
  }
}

/** 套用一条事件。事件必须是合法的（检查在写入前做过）；不合法就抛错，调用方按“库坏了”处理。 */
export function apply(state: LibraryState, event: TypedEvent, checks?: RevisionChecks): void {
  if (checks && event.type !== "content_revised") checks.flush(state);
  const seq = event.seq;
  let centers: string[] = [];
  let withdrawn: Relation | null = null;
  const recount = new Set<string>();
  const evidenceChanged = new Set<string>();

  switch (event.type) {
    case "source_captured": {
      const payload = event.payload;
      const text = (payload as { text?: unknown }).text;
      state.sources.set(payload.source_id, { id: payload.source_id, kind: payload.kind, locator: payload.locator, text: typeof text === "string" ? text : "", previous: payload.previous_source_id });
      break;
    }
    case "record_created":
      createRecord(state, event);
      centers = [event.payload.record_id];
      break;
    case "content_revised": {
      const record = must(state, event.payload.record_id);
      // 标题、用途、正文不改变关键结论的出处，原文不可变，无需重搜引文区间。
      const { aspect } = event.payload;
      const before = aspect === "title" || aspect === "purpose" || aspect === "detail" ? null : citedSources(record);
      const text = textBefore(state, record);
      revise(record, event.payload.aspect, event.payload.value ?? null, event.actor);
      textAfter(state, record, text);
      record.semantic += 1;
      record.content += 1;
      record.contentAuthor = event.actor;
      record.contentVia = event.via;
      record.checked = event.via !== null; // E4：评审接受的复核改动算已查
      record.lastSeq = seq;
      if (before === null) refreshCiteOrder(state, record);
      else reindexCites(state, record, before);
      centers = [record.id];
      // 修订只会使旧判断失效，不改支持边、有效性或矛盾数。原本没有依据的记录
      // 不会凭这次修订获得依据，也没有依赖它的依据子树。
      if (record.evidence) evidenceChanged.add(record.id);
      break;
    }
    case "record_moved": {
      const record = must(state, event.payload.record_id);
      for (let cursor = event.payload.new_parent_id; cursor !== null; cursor = state.records.get(cursor)?.parent ?? null) {
        if (cursor === record.id) throw new Error(`移动成环：${record.id} 移到自己的后代 ${event.payload.new_parent_id ?? ""} 下`);
      }
      const oldParent = record.parent;
      if (oldParent !== null) state.children.delete(oldParent, record.id);
      record.parent = event.payload.new_parent_id;
      if (record.parent !== null) state.children.add(record.parent, record.id);
      record.position += 1;
      record.positionSeq = seq;
      record.lastSeq = seq;
      touch(state, oldParent, seq);
      touch(state, record.parent, seq);
      centers = [record.id];
      break;
    }
    case "record_superseded": {
      const old = must(state, event.payload.old_id);
      const replacement = must(state, event.payload.new_id);
      const before = citedSources(old);
      const text = textBefore(state, old);
      old.valid = false;
      old.supersededBy = replacement.id;
      old.semantic += 1;
      old.lastSeq = seq;
      replacement.semantic += 1;
      touch(state, replacement.id, seq);
      for (const child of event.payload.children) touch(state, child.child_id, seq);
      reindexCites(state, old, before);
      textAfter(state, old, text);
      centers = [old.id, replacement.id];
      recount.add(old.id);
      for (const partner of contradictionPartners(state, old.id)) recount.add(partner);
      for (const id of [old.id, replacement.id]) evidenceChanged.add(id);
      break;
    }
    case "relation_added":
      addRelation(state, event);
      centers = [event.payload.from, event.payload.to];
      if (event.payload.type === "矛盾") for (const id of centers) recount.add(id);
      for (const id of centers) evidenceChanged.add(id);
      break;
    case "relation_withdrawn": {
      const relation = state.relations.get(event.payload.relation_id);
      if (relation === undefined) throw new Error(`关系 ${event.payload.relation_id} 不存在`);
      withdrawRelation(state, relation, seq);
      withdrawn = relation;
      centers = [relation.from, relation.to];
      if (relation.type === "矛盾") for (const id of centers) recount.add(id);
      for (const id of centers) evidenceChanged.add(id);
      break;
    }
    case "decision_marked":
    case "decision_unmarked": {
      const record = must(state, event.payload.record_id);
      record.marked = event.type === "decision_marked";
      record.semantic += 1;
      touch(state, record.id, seq);
      centers = [record.id];
      break;
    }
    case "root_state_updated": {
      const record = must(state, event.payload.record_id);
      record.goal = event.payload.goal;
      record.progress = event.payload.progress;
      setBasis(state, record, event.payload.basis);
      record.authors.set("goal", event.actor);
      record.authors.set("progress", event.actor);
      record.semantic += 1;
      record.content += 1;
      record.contentAuthor = event.actor;
      record.contentVia = event.via;
      record.checked = event.via !== null;
      record.lastSeq = seq;
      centers = [record.id];
      evidenceChanged.add(record.id);
      break;
    }
    case "judgment_recorded": {
      const record = must(state, event.payload.record_id);
      if (event.payload.content_version === record.content) {
        record.judgedVersion = event.payload.content_version;
        record.verdict = event.payload.verdict;
        record.judge = event.actor;
        record.lastJudged = seq;
        record.checked = true;
      }
      record.lastSeq = seq;
      centers = [record.id];
      evidenceChanged.add(record.id);
      break;
    }
    case "run_started":
      state.review.runs.set(event.payload.run_id, event);
      break;
    case "review_seen": {
      let byId = state.review.seen.get(event.payload.goal);
      if (byId === undefined) state.review.seen.set(event.payload.goal, (byId = new Map()));
      for (const id of event.payload.ids) byId.set(id, seq);
      break;
    }
    case "proposal_submitted":
      state.review.proposals.set(event.payload.proposal_id, event);
      if (!state.review.watch.has(event.payload.target)) state.review.watch.set(event.payload.target, []);
      break;
    case "review_decided":
      state.review.decisions.push(event);
      break;
    case "review_undone":
      state.review.undone.add(event.payload.decision_id);
      break;
    case "folder_created":
      state.folders.set(event.payload.folder_id, { id: event.payload.folder_id, name: event.payload.name, parent: event.payload.parent_id });
      break;
    case "folder_renamed": {
      const folder = state.folders.get(event.payload.folder_id);
      if (folder !== undefined) folder.name = event.payload.name;
      break;
    }
    case "folder_moved": {
      const folder = state.folders.get(event.payload.folder_id);
      if (folder !== undefined) folder.parent = event.payload.parent_id;
      break;
    }
    case "folder_deleted": {
      // 里面的东西不跟着消失：子文件夹和笔记都上移到它的上一级（顶层的笔记就是“未分类”）
      const folder = state.folders.get(event.payload.folder_id);
      if (folder === undefined) break;
      for (const child of state.folders.values()) if (child.parent === folder.id) child.parent = folder.parent;
      for (const note of state.notes.values()) if (note.folder === folder.id) note.folder = folder.parent ?? "";
      state.folders.delete(folder.id);
      break;
    }
    case "note_created":
      state.notes.set(event.payload.note_id, { id: event.payload.note_id, folder: event.payload.folder_id, title: event.payload.title, blocks: [], rev: 0, savedAt: event.at, trashed: false });
      break;
    case "note_saved": {
      const note = state.notes.get(event.payload.note_id);
      if (note !== undefined) {
        note.blocks = event.payload.blocks;
        if (event.payload.title !== undefined) note.title = event.payload.title;
        note.rev += 1;
        note.savedAt = event.at;
      }
      break;
    }
    case "note_moved": {
      const note = state.notes.get(event.payload.note_id);
      if (note !== undefined) note.folder = event.payload.folder_id;
      break;
    }
    case "note_trashed":
    case "note_restored": {
      const note = state.notes.get(event.payload.note_id);
      if (note !== undefined) note.trashed = event.type === "note_trashed";
      break;
    }
    default: {
      const exhaustive: never = event;
      throw new Error(`不认识的事件：${JSON.stringify(exhaustive)}`);
    }
  }

  noteChanges(state, event, centers, withdrawn);
  for (const id of recount) recountContradictions(state, id);
  for (const id of recount) evidenceChanged.add(id);
  if (checks && event.type === "content_revised") checks.defer(event);
  else markReviewTodo(state, event, centers, withdrawn);
  if (evidenceChanged.size > 0) updateEvidence(state, evidenceChanged);
  state.seq = seq;
  trackTextChange(state, event);
}

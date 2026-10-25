/**
 * 写入检查：B 组（前一步不过就停）、C 组、D 组（问人）（规则总表 B/C/D 组）。
 *
 * 只读当前库与展开后的请求，不改库。检查结果：
 * - errors：拒绝（有错就整批不写）；
 * - questions：需要问人的（D 组），带问题编号与操作指纹；
 * - skipped：B11 判定为“没有实际变化”的 op（NO_EFFECT 警告，不写、不算错）；
 * - answered：把 answers 里的原话放回对应 op（D7）。
 *
 * C11 的链接写法是 `[[记录编号]]`，按完整链接匹配（规则总表 C11）。
 * C13 的“解释”是同一句里缩写后紧跟全角或半角括号（规则总表 C13）。
 * C 组对新建和修订一视同仁：修订按“改完之后的样子”检查（规则是记录的不变量）。
 */
import LAYOUT_JSON from "../../../shared/layout.json";
import { ERRORS, INTERNAL } from "../../../shared/schema/errors";
import type { ErrorDetail, Question } from "../../../shared/schema/requests";
import {
  CONDITION_WORDS,
  NEGATION_WORDS,
  VAGUE_WORDS,
  countNumbers,
  countWordList,
  findQuote,
  isOneSentence,
  normalizeText,
  numberKey,
  splitSentences,
  textWidth,
} from "../../../shared/text";
import type { Store } from "../store/store";
import type { PlannedKeyPoint, PlannedOp, PlannedRootState, ResolvedRequest } from "./resolve";

export interface CheckInput {
  readonly request: ResolvedRequest;
  readonly store: Store;
  /** 读取令牌里的记录 → 语义版本。 */
  readonly tokenReads: ReadonlyMap<string, number>;
  /** 本次请求指纹（B2/B3、D7 用）。 */
  readonly fingerprint: string;
  /** 用户对之前问题的回答（question_id → 原话）。 */
  readonly answers: Readonly<Record<string, string>>;
  /** 检查发起时间（只是写进问题）。
   */
  readonly at: string;
}

export interface QuestionDraft {
  readonly code: string;
  readonly ask: string;
  readonly at: string;
  /** 触发它的 op 在请求里的位置（用于把回答放回事件）。 */
  readonly opIndex: number;
}

export interface CheckResult {
  readonly errors: ErrorDetail[];
  readonly questions: QuestionDraft[];
  readonly warnings: ErrorDetail[];
  readonly skippedOpIndexes: readonly number[];
  /** opIndex → 用户原话（来自 answers，D7）。 */
  readonly answersByOp: ReadonlyMap<number, string>;
  /** 读集（T-34）：程序检查读到/没读到的状态。 */
  readonly readset?: ReadSet;
}

/** 读集（规则总表 2.3）：①令牌里的记录 ②程序检查读到的状态与“不存在”的结论。 */
export class ReadSet {
  readonly records = new Map<string, number>();
  readonly negatives: string[] = [];
  constructor(private readonly versions: { get(recordId: string): number | undefined }) {}
  record(recordId: string): void {
    const version = this.versions.get(recordId);
    if (version !== undefined) this.records.set(recordId, version);
  }
  negative(kind: string, value: string): void {
    this.negatives.push(`${kind}:${value}`);
  }
  toJSON(): { records: Array<{ record_id: string; semantic_version: number }>; negatives: string[] } {
    return {
      records: [...this.records.entries()].map(([record_id, semantic_version]) => ({ record_id, semantic_version })),
      negatives: [...this.negatives],
    };
  }
}

const LAYOUT = LAYOUT_JSON as {
  readerWidthPx: number;
  titleFontSizePx: number;
  bodyFontSizePx: number;
};

const TITLE_MAX = Math.floor(LAYOUT.readerWidthPx / LAYOUT.titleFontSizePx);
const PURPOSE_MAX = Math.floor(LAYOUT.readerWidthPx / LAYOUT.bodyFontSizePx);
const KEY_POINT_MAX = 2 * PURPOSE_MAX;
const KEY_POINTS_MAX_COUNT = 5;
const TOO_WIDE_THRESHOLD = 12;
const SENTENCE_END = /[。！？；!?;]/u;

/**
 * 按需查、查过就记住的只读视图。检查只碰到少数记录，不整表读出来（一万条记录时整表读要几百毫秒）。
 */
class Lookup<V> {
  private readonly cache = new Map<string, V | undefined>();
  constructor(private readonly load: (key: string) => V | undefined) {}
  get(key: string): V | undefined {
    if (!this.cache.has(key)) this.cache.set(key, this.load(key));
    return this.cache.get(key);
  }
  has(key: string): boolean {
    return this.get(key) !== undefined;
  }
}

interface CurrentState {
  readonly store: Store;
  readonly records: Lookup<Record<string, unknown>>;
  readonly versions: Lookup<number>;
  readonly authors: Lookup<string>;
  readonly marked: Lookup<boolean>;
  readonly relations: Lookup<Record<string, unknown>>;
  readonly valid: Lookup<boolean>;
  readonly sources: Lookup<string>;
  readonly readset: ReadSet;
}

function loadState(store: Store): CurrentState {
  const db = store.db;
  const recordQuery = db.query("SELECT * FROM d_p1_records WHERE record_id = ?");
  const versionQuery = db.query("SELECT semantic_version FROM d_p2_versions WHERE record_id = ?");
  const authorQuery = db.query("SELECT author FROM d_p3_authors WHERE record_id = ? AND aspect = ?");
  const markedQuery = db.query("SELECT marked FROM d_p8_decisions WHERE record_id = ?");
  const relationQuery = db.query("SELECT * FROM d_p7_relations WHERE relation_id = ?");
  const validQuery = db.query("SELECT valid FROM d_p6_valid WHERE record_id = ?");
  const versions = new Lookup<number>((id) => (versionQuery.get(id) as { semantic_version: number } | null)?.semantic_version);
  return {
    store,
    records: new Lookup((id) => (recordQuery.get(id) as Record<string, unknown> | null) ?? undefined),
    versions,
    authors: new Lookup((key) => {
      const [id, aspect] = key.split("\u0000");
      return (authorQuery.get(id ?? "", aspect ?? "") as { author: string } | null)?.author;
    }),
    marked: new Lookup((id) => {
      const row = markedQuery.get(id) as { marked: number } | null;
      return row === null ? undefined : row.marked === 1;
    }),
    relations: new Lookup((id) => (relationQuery.get(id) as Record<string, unknown> | null) ?? undefined),
    valid: new Lookup((id) => {
      const row = validQuery.get(id) as { valid: number } | null;
      return row === null ? undefined : row.valid === 1;
    }),
    sources: new Lookup((id) => store.sourceText(id) ?? undefined),
    readset: new ReadSet(versions),
  };
}

function error(code: string, at: string, extras: Record<string, unknown> = {}): ErrorDetail {
  const spec = ERRORS[code as keyof typeof ERRORS];
  const base = spec === undefined ? INTERNAL : spec;
  return { code, at, reason: base.reason, next: base.next, ...extras };
}

/** 这条记录有没有任何一处最后的作者是你（D3）。 */
function userEditedAny(state: CurrentState, recordId: string): boolean {
  return state.store.db.query("SELECT 1 FROM d_p3_authors WHERE record_id = ? AND author = 'user' LIMIT 1").get(recordId) !== null;
}

/**
 * 你确认过的记录（规则总表 2.3、R5）：标了你的决定；或任何一处最后由你改过；
 * 或当前内容版本是你在评审中接受的（最后一条内容事件来自被接受的改动）。
 */
function isUserConfirmed(store: Store, state: CurrentState, recordId: string): boolean {
  if (state.marked.get(recordId) === true) return true;
  if (userEditedAny(state, recordId)) return true;
  return store.lastContentEventVia(recordId) !== null;
}

function parentOf(state: CurrentState, recordId: string): string | null {
  const row = state.records.get(recordId);
  const parent = row?.["parent_id"];
  return typeof parent === "string" ? parent : null;
}

function childrenOf(state: CurrentState, recordId: string): string[] {
  return (state.store.db.query("SELECT record_id FROM d_p1_records WHERE parent_id = ? ORDER BY record_id").all(recordId) as Array<{ record_id: string }>).map((row) => row.record_id);
}

function sourceTextOf(input: CheckInput, state: CurrentState, sourceId: string): string | null {
  const fromPlan = input.request.sourcePlans.find((source) => source.id === sourceId);
  return fromPlan?.text ?? state.sources.get(sourceId) ?? null;
}

/** B11：no-op 判定（只做能机械判断的几种）。 */
function isNoEffect(state: CurrentState, op: PlannedOp): boolean {
  switch (op.op) {
    case "revise": {
      const record = state.records.get(op.recordId);
      if (record === undefined) return false;
      if (op.aspect === "title") return normalizeText(String(record["title"])) === normalizeText(String(op.value ?? ""));
      if (op.aspect === "purpose") return normalizeText(String(record["purpose"])) === normalizeText(String(op.value ?? ""));
      if (op.aspect === "detail") return normalizeText(String(record["detail"])) === normalizeText(String(op.value ?? ""));
      return false;
    }
    case "move":
      return parentOf(state, op.recordId) === op.newParentId;
    case "mark_decision":
      return (state.marked.get(op.recordId) === true) === op.marked;
    case "relate":
      return state.store.db.query("SELECT 1 FROM d_p7_relations WHERE type = ? AND from_id = ? AND to_id = ? LIMIT 1").get(op.type, op.from, op.to) !== null;
    default:
      return false;
  }
}

/** 检查用的一批记录：当前库里的 + 同一批 create 的（B10：同批新建可互相引用）。 */
interface Universe {
  readonly state: CurrentState;
  readonly created: Map<string, { title: string; purpose: string; keyPoints: PlannedKeyPoint[]; detail: string; rootState: PlannedRootState | null; parentId: string | null }>;
}

function buildUniverse(state: CurrentState, request: ResolvedRequest): Universe {
  const created = new Map<string, {
    title: string; purpose: string; keyPoints: PlannedKeyPoint[]; detail: string; rootState: PlannedRootState | null; parentId: string | null;
  }>();
  for (const op of request.ops) {
    if (op.op !== "create") continue;
    created.set(op.recordId, {
      title: op.title,
      purpose: op.purpose,
      keyPoints: op.keyPoints,
      detail: op.detail,
      rootState: op.rootState,
      parentId: op.parentId,
    });
  }
  return { state, created };
}

function recordExists(universe: Universe, id: string): boolean {
  return universe.created.has(id) || universe.state.records.has(id);
}

function isRootPlanned(universe: Universe, state: CurrentState, id: string): boolean {
  const created = universe.created.get(id);
  if (created !== undefined) return created.parentId === null && created.rootState !== null;
  const record = state.records.get(id);
  return record !== undefined && record["is_root"] === 1;
}

function recordParent(universe: Universe, state: CurrentState, id: string): string | null {
  const created = universe.created.get(id);
  if (created !== undefined) return created.parentId;
  return parentOf(state, id);
}

function plannedChildren(universe: Universe, state: CurrentState, id: string): string[] {
  const result = new Set(childrenOf(state, id));
  for (const [recordId, created] of universe.created) if (created.parentId === id) result.add(recordId);
  return [...result];
}

/** 报价区间：L..R。 */
function rangesOverlap(left: { start: number; end: number }, right: { start: number; end: number }): boolean {
  return left.start < right.end && right.start < left.end;
}

function bGroup(input: CheckInput, state: CurrentState, universe: Universe): CheckResult {
  const errors: ErrorDetail[] = [];
  const warnings: ErrorDetail[] = [];
  const skippedOpIndexes: number[] = [];
  const questions: QuestionDraft[] = [];
  const answersByOp = new Map<number, string>();
  void warnings;

  // B1 结构：由 zod 在 commit.ts 里做，这里通过说明已过。
  // B2/B3 幂等：在 commit.ts 里做（要读写库）。

  const ops = input.request.ops;
  const referencedExisting: Array<{ id: string; at: string }> = [];
  const addRefExisting = (id: string, at: string): void => {
    if (!universe.created.has(id) && state.records.has(id)) referencedExisting.push({ id, at });
  };
  ops.forEach((op, index) => {
    const at = `ops[${index}]`;
    switch (op.op) {
      case "create":
        if (op.parentId !== null) addRefExisting(op.parentId, `${at}.parent`);
        break;
      case "revise":
        addRefExisting(op.recordId, at);
        break;
      case "move":
        addRefExisting(op.recordId, at);
        if (op.newParentId !== null) addRefExisting(op.newParentId, `${at}.parent`);
        break;
      case "supersede":
        addRefExisting(op.oldId, at);
        addRefExisting(op.newId, `${at}.new`);
        for (const child of op.children) {
          addRefExisting(child.child_id, `${at}.children`);
          if (child.to === "new") addRefExisting(op.newId, at);
        }
        break;
      case "relate":
        addRefExisting(op.from, at);
        addRefExisting(op.to, at);
        break;
      case "unrelate": {
        // 撤回关系会改两端的语义版本：两端都要读过（B4）
        const relation = state.relations.get(op.relationId);
        if (relation !== undefined) {
          addRefExisting(String(relation["from_id"] ?? ""), at);
          addRefExisting(String(relation["to_id"] ?? ""), at);
        }
        break;
      }
      case "mark_decision":
        addRefExisting(op.recordId, at);
        break;
      case "update_root_state":
        addRefExisting(op.recordId, at);
        // C10 的依据记录也是“要引用的记录”（B4）
        for (const basis of op.basis) addRefExisting(basis.record_id, `${at}.basis`);
        break;
    }
  });

  // B4：写之前必须读过
  for (const ref of referencedExisting) state.readset.record(ref.id);
  const notRead = referencedExisting.filter((ref) => !input.tokenReads.has(ref.id));
  if (notRead.length > 0) {
    for (const ref of notRead) errors.push(error("NOT_READ", ref.at, { record: ref.id }));
    return { errors, questions, warnings, skippedOpIndexes, answersByOp }; // B 组：前一步不过就停
  }

  // B5：读的不能是旧版
  const stale = referencedExisting.filter((ref) => input.tokenReads.get(ref.id) !== state.versions.get(ref.id));
  if (stale.length > 0) {
    for (const ref of stale) errors.push(error("STALE_READ", ref.at, { record: ref.id }));
    return { errors, questions, warnings, skippedOpIndexes, answersByOp };
  }

  // B6：引用的记录、原文、父节点、关系都存在
  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index];
    if (op === undefined) continue;
    const at = `ops[${index}]`;
    if (op.op === "create") {
      if (op.parentId !== null && !recordExists(universe, op.parentId)) {
        errors.push(error("NOT_FOUND", `${at}.parent`, { record: op.parentId }));
      }
      for (const keyPoint of op.keyPoints) {
        if (keyPoint.cite !== undefined && !sourceTextOf(input, state, keyPoint.cite.source_id)) {
          errors.push(error("NOT_FOUND", `${at}.key_points`, { source: keyPoint.cite.source_id }));
        }
      }
    }
    if (op.op === "revise") {
      if (!recordExists(universe, op.recordId)) errors.push(error("NOT_FOUND", at, { record: op.recordId }));
      const cite = reviseCite(op.value);
      if (cite !== undefined && !sourceTextOf(input, state, cite.source_id)) {
        errors.push(error("NOT_FOUND", `${at}.value.cite`, { source: cite.source_id }));
      }
    }
    if (op.op === "move") {
      if (!recordExists(universe, op.recordId)) errors.push(error("NOT_FOUND", at, { record: op.recordId }));
      if (op.newParentId !== null && !recordExists(universe, op.newParentId)) errors.push(error("NOT_FOUND", `${at}.parent`));
    }
    if (op.op === "supersede") {
      if (!recordExists(universe, op.oldId)) errors.push(error("NOT_FOUND", at, { record: op.oldId }));
      if (!recordExists(universe, op.newId)) errors.push(error("NOT_FOUND", `${at}.new`, { record: op.newId }));
    }
    if (op.op === "relate") {
      if (!recordExists(universe, op.from)) errors.push(error("NOT_FOUND", at, { record: op.from }));
      if (!recordExists(universe, op.to)) errors.push(error("NOT_FOUND", `${at}.to`, { record: op.to }));
      if (op.cite !== null && !sourceTextOf(input, state, op.cite.source_id)) errors.push(error("NOT_FOUND", `${at}.cite`));
    }
    if (op.op === "unrelate" && !state.relations.has(op.relationId)) errors.push(error("NOT_FOUND", at));
  }
  input.request.sourcePlans.forEach((source, index) => {
    if (source.previous_source_id !== null && !sourceTextOf(input, state, source.previous_source_id)) {
      errors.push(error("NOT_FOUND", `sources[${index}].previous`, { source: source.previous_source_id }));
    }
  });
  if (errors.length > 0) return { errors, questions, warnings, skippedOpIndexes, answersByOp };

  // B7：移动和取代不成环（按当前父子关系 + 本批移动的叠加）
  const nextParent = new Map<string, string | null>();
  for (const op of ops) if (op.op === "move") nextParent.set(op.recordId, op.newParentId);
  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index];
    if (op === undefined || op.op !== "move") continue;
    const seen = new Set<string>([op.recordId]);
    let cursor: string | null = op.newParentId;
    while (cursor !== null) {
      if (seen.has(cursor)) {
        errors.push(error("CYCLE", `ops[${index}]`));
        break;
      }
      seen.add(cursor);
      state.readset.record(cursor); // 成环检查走过的父指针也是读集（2.3 ②）
      if (nextParent.has(cursor)) cursor = nextParent.get(cursor) ?? null;
      else cursor = recordParent(universe, state, cursor);
    }
  }
  if (errors.length > 0) return { errors, questions, warnings, skippedOpIndexes, answersByOp };

  // B8：不能改已被取代的记录
  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index];
    if (op === undefined) continue;
    const ids: string[] = [];
    if (op.op === "revise" || op.op === "move" || op.op === "mark_decision" || op.op === "update_root_state") ids.push(op.recordId);
    if (op.op === "supersede") ids.push(op.oldId, op.newId);
    if (op.op === "relate") ids.push(op.from, op.to);
    for (const id of ids) {
      if (state.valid.get(id) === false && !universe.created.has(id)) {
        errors.push(error("TARGET_SUPERSEDED", `ops[${index}]`, { record: id }));
      }
    }
  }
  if (errors.length > 0) return { errors, questions, warnings, skippedOpIndexes, answersByOp };

  // B9：记录不能和自己连关系
  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index];
    if (op !== undefined && op.op === "relate" && op.from === op.to) errors.push(error("SELF_RELATION", `ops[${index}]`));
  }
  if (errors.length > 0) return { errors, questions, warnings, skippedOpIndexes, answersByOp };

  // B10：同批新建可互相引用（展开时已处理）。
  // B11：没有实际变化的 op 丢弃（只警告）。
  ops.forEach((op, index) => {
    if (isNoEffect(state, op)) {
      skippedOpIndexes.push(index);
      warnings.push(error("NO_EFFECT", `ops[${index}]`));
    }
  });

  // B12：复核会话不能直接提交内容改动（M6 有复核会话后生效；当前没有会话，恒通过）。
  return { errors, questions, warnings, skippedOpIndexes, answersByOp };
}

/** 修订值里带的引文（key:<id> 或 key_add 用对象写时）。 */
function reviseCite(value: unknown): PlannedKeyPoint["cite"] | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const cite = (value as { cite?: unknown }).cite;
  if (cite === null || typeof cite !== "object") return undefined;
  const sourceId = (cite as { source_id?: unknown }).source_id;
  const quote = (cite as { quote?: unknown }).quote;
  if (typeof sourceId !== "string" || typeof quote !== "string") return undefined;
  return { source_id: sourceId, quote };
}

/** 一条记录“写完之后的样子”，C 组按它检查。 */
interface Content {
  readonly recordId: string;
  readonly title: string;
  readonly purpose: string;
  readonly keyPoints: PlannedKeyPoint[];
  readonly detail: string;
  readonly isRoot: boolean;
  readonly goal: string | null;
  readonly dupNotes: ReadonlyArray<{ record_id: string; note: string }>;
  /** 这次写入改了哪些文字（C12、C13 只查改到的文字）。 */
  readonly changedTexts: readonly string[];
  readonly titleChanged: boolean;
  readonly at: string;
}

function parseStoredKeyPoints(json: unknown): PlannedKeyPoint[] {
  try {
    const parsed: unknown = JSON.parse(String(json ?? "[]"));
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      if (item === null || typeof item !== "object") return [];
      const keyPoint = item as { kp_id?: unknown; text?: unknown; cite?: unknown };
      if (typeof keyPoint.kp_id !== "string" || typeof keyPoint.text !== "string") return [];
      const cite = reviseCite({ cite: keyPoint.cite });
      return [{ kp_id: keyPoint.kp_id, text: keyPoint.text, ...(cite === undefined ? {} : { cite }) }];
    });
  } catch {
    return [];
  }
}

interface MutableContent {
  title: string;
  purpose: string;
  keyPoints: PlannedKeyPoint[];
  detail: string;
  isRoot: boolean;
  goal: string | null;
  changedTexts: string[];
  titleChanged: boolean;
  at: string;
}

/** 把本批对已有记录的修订按顺序叠到当前内容上，得到每条被修订记录写完之后的样子。 */
function revisedContents(input: CheckInput, state: CurrentState): Content[] {
  const contents = new Map<string, MutableContent>();
  input.request.ops.forEach((op, index) => {
    if (op.op !== "revise") return;
    const record = state.records.get(op.recordId);
    if (record === undefined) return;
    let content = contents.get(op.recordId);
    if (content === undefined) {
      content = {
        title: String(record["title"] ?? ""),
        purpose: String(record["purpose"] ?? ""),
        keyPoints: parseStoredKeyPoints(record["key_points"]),
        detail: String(record["detail"] ?? ""),
        isRoot: record["is_root"] === 1,
        goal: typeof record["goal"] === "string" ? record["goal"] : null,
        changedTexts: [],
        titleChanged: false,
        at: `ops[${index}]`,
      };
      contents.set(op.recordId, content);
    }
    const value = op.value;
    const rawText = typeof value === "string" ? value : value !== null && typeof value === "object" ? (value as { text?: unknown }).text : undefined;
    const text = typeof rawText === "string" ? rawText : undefined;
    if (op.aspect === "title" && text !== undefined) {
      content.title = text;
      content.titleChanged = true;
      content.changedTexts.push(text);
    } else if (op.aspect === "purpose" && text !== undefined) {
      content.purpose = text;
      content.changedTexts.push(text);
    } else if (op.aspect === "detail" && text !== undefined) {
      content.detail = text;
      content.changedTexts.push(text);
    } else if (op.aspect.startsWith("key:")) {
      const kpId = op.aspect.slice("key:".length);
      const position = content.keyPoints.findIndex((keyPoint) => keyPoint.kp_id === kpId);
      const current = content.keyPoints[position];
      if (current !== undefined) {
        const cite = reviseCite(value) ?? current.cite;
        const nextText = text ?? current.text;
        content.keyPoints[position] = { kp_id: kpId, text: nextText, ...(cite === undefined ? {} : { cite }) };
        content.changedTexts.push(nextText);
      }
    } else if (op.aspect === "key_add") {
      const cite = reviseCite(value);
      const nextText = text ?? "";
      content.keyPoints.push({ kp_id: `new${content.keyPoints.length + 1}`, text: nextText, ...(cite === undefined ? {} : { cite }) });
      content.changedTexts.push(nextText);
    } else if (op.aspect.startsWith("key_remove:")) {
      const kpId = op.aspect.slice("key_remove:".length);
      content.keyPoints = content.keyPoints.filter((keyPoint) => keyPoint.kp_id !== kpId);
    }
  });
  return [...contents.entries()].map(([recordId, content]) => ({ recordId, dupNotes: [], ...content }));
}

function createdContents(input: CheckInput): Content[] {
  const result: Content[] = [];
  input.request.ops.forEach((op, index) => {
    if (op.op !== "create") return;
    result.push({
      recordId: op.recordId,
      title: op.title,
      purpose: op.purpose,
      keyPoints: op.keyPoints,
      detail: op.detail,
      isRoot: op.parentId === null && op.rootState !== null,
      goal: op.rootState?.goal ?? null,
      dupNotes: op.dupNotes,
      changedTexts: [op.title, op.purpose, ...op.keyPoints.map((keyPoint) => keyPoint.text), op.detail],
      titleChanged: true,
      at: `ops[${index}]`,
    });
  });
  return result;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** 文字里有没有某一句把缩写 abbreviation 紧跟括号解释过（C13）。 */
export function explainedIn(text: string, abbreviation: string): boolean {
  const pattern = new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(abbreviation)}\\s*[（(]`, "u");
  return splitSentences(text).some((sentence) => pattern.test(sentence));
}

/** C11 的链接：`[[记录编号]]`。 */
export function recordLinks(text: string): Set<string> {
  const links = new Set<string>();
  for (const match of text.matchAll(/\[\[([^[\]\s]+)\]\]/gu)) {
    const id = match[1];
    if (id !== undefined) links.add(id);
  }
  return links;
}

/** 大写缩写（规则总表 2.6）。 */
const ABBREVIATION = /(?<![A-Za-z0-9_])[A-Z][A-Z0-9]+(?![A-Za-z0-9_])/gu;

/** 文字里的大写缩写。`[[记录编号]]` 是 C11 的链接，不是缩写，先去掉。 */
export function abbreviationsIn(text: string): string[] {
  return [...text.replace(/\[\[[^[\]\s]+\]\]/gu, " ").matchAll(ABBREVIATION)].map((match) => match[0]);
}

type Push = (code: string, at: string, extras?: Record<string, unknown>) => void;

function checkContent(input: CheckInput, state: CurrentState, content: Content, push: Push): void {
  const at = content.at;
  const isRoot = content.isRoot;
  const sourceIds = [...new Set(content.keyPoints.flatMap((keyPoint) => (keyPoint.cite === undefined ? [] : [keyPoint.cite.source_id])))];
  // C1：四个位置齐全（根只要求标题、目的、目标、进展）
  if (content.title.trim().length === 0) push("FORMAT_INVALID", `${at}.title`);
  if (content.purpose.trim().length === 0) push("FORMAT_INVALID", `${at}.purpose`);
  if (isRoot) {
    if (content.goal === null || content.goal.trim().length === 0) push("FORMAT_INVALID", `${at}.root_state.goal`);
  } else {
    if (content.keyPoints.length === 0) push("FORMAT_INVALID", `${at}.key_points`);
    if (content.detail.trim().length === 0) push("FORMAT_INVALID", `${at}.detail`);
  }
  // C2：标题一行、不含句末标点；目的和每条关键结论是一句话
  if (content.title.includes("\n") || SENTENCE_END.test(content.title)) push("NOT_ONE_SENTENCE", `${at}.title`);
  if (!isOneSentence(content.purpose)) push("NOT_ONE_SENTENCE", `${at}.purpose`);
  content.keyPoints.forEach((keyPoint, kpIndex) => {
    if (!isOneSentence(keyPoint.text)) push("NOT_ONE_SENTENCE", `${at}.key_points[${kpIndex}]`);
  });
  // C3：长度与条数（规则总表 3.1、3.2）
  if (textWidth(content.title) > TITLE_MAX) push("TOO_LONG", `${at}.title`, { limit: TITLE_MAX, actual: textWidth(content.title) });
  if (textWidth(content.purpose) > PURPOSE_MAX) push("TOO_LONG", `${at}.purpose`, { limit: PURPOSE_MAX, actual: textWidth(content.purpose) });
  content.keyPoints.forEach((keyPoint, kpIndex) => {
    if (textWidth(keyPoint.text) > KEY_POINT_MAX) push("TOO_LONG", `${at}.key_points[${kpIndex}]`, { limit: KEY_POINT_MAX, actual: textWidth(keyPoint.text) });
  });
  if (!isRoot) {
    const sourceTexts = sourceIds.map((sourceId) => sourceTextOf(input, state, sourceId) ?? "");
    // 1 ≤ n ≤ min(5, 详细内容和原文的句子总数)
    const sentenceTotal = splitSentences(content.detail).length + sourceTexts.reduce((sum, text) => sum + splitSentences(text).length, 0);
    const maxCount = Math.min(KEY_POINTS_MAX_COUNT, Math.max(1, sentenceTotal));
    if (content.keyPoints.length < 1 || content.keyPoints.length > maxCount) {
      push("KEY_POINTS_COUNT", `${at}.key_points`, { min: 1, max: maxCount, actual: content.keyPoints.length });
    }
    const keyPointsWidth = content.keyPoints.reduce((sum, keyPoint) => sum + textWidth(keyPoint.text), 0);
    const sourceWidth = sourceTexts.reduce((sum, text) => sum + textWidth(text), 0);
    if (keyPointsWidth > textWidth(content.detail) + sourceWidth) {
      push("KEY_POINTS_COUNT", `${at}.key_points`, { detail: "关键结论总长超过正文与原文之和" });
    }
  }
  // C4：有原文时每条关键结论都带引文，且各条引的不是同一段
  if (sourceIds.length > 0) {
    const cites = content.keyPoints.map((keyPoint) => keyPoint.cite);
    if (cites.some((cite) => cite === undefined)) push("CITE_REQUIRED", `${at}.key_points`);
    const canon = cites.flatMap((cite) => (cite === undefined ? [] : [`${cite.source_id}\u0000${normalizeText(cite.quote)}`]));
    if (new Set(canon).size !== canon.length) push("CITE_REQUIRED", `${at}.key_points`, { detail: "几条结论引了同一段" });
  }
  // C5：引文逐字存在于指定原文且只出现一处；C6：结论里的数字都在所引的段落里
  content.keyPoints.forEach((keyPoint, kpIndex) => {
    if (keyPoint.cite === undefined) return;
    const sourceText = sourceTextOf(input, state, keyPoint.cite.source_id);
    if (sourceText === null) return;
    const found = findQuote(sourceText, keyPoint.cite.quote);
    if (found.kind === "not_found") push("QUOTE_NOT_FOUND", `${at}.key_points[${kpIndex}].cite`, { nearest: found.nearestSentence });
    if (found.kind === "ambiguous") push("QUOTE_AMBIGUOUS", `${at}.key_points[${kpIndex}].cite`, { occurrences: found.count });
    const quoteNumbers = countNumbers(keyPoint.cite.quote);
    for (const [key, count] of countNumbers(keyPoint.text)) {
      if ((quoteNumbers.get(key) ?? 0) < count) {
        push("NUMBER_NOT_IN_QUOTE", `${at}.key_points[${kpIndex}]`, { number: key.split("\u0000")[0] });
        break;
      }
    }
  });
  // C8：可能与已有记录重复（标题规范化后相同，或引了重叠的原文段落），要逐条说明
  const similar: Array<{ record_id: string; why: string }> = [];
  if (content.titleChanged) {
    const normalizedTitle = normalizeText(content.title);
    const titles = state.store.db
      .query("SELECT r.record_id AS record_id, r.title AS title FROM d_p1_records r JOIN d_p6_valid v ON v.record_id = r.record_id AND v.valid = 1")
      .all() as Array<{ record_id: string; title: string }>;
    for (const row of titles) {
      if (row.record_id === content.recordId) continue;
      if (normalizeText(row.title) === normalizedTitle) {
        state.readset.record(row.record_id);
        similar.push({ record_id: row.record_id, why: "标题规范化后相同" });
      }
    }
    if (similar.length === 0) state.readset.negative("title", normalizedTitle);
  }
  for (const keyPoint of content.keyPoints) {
    if (keyPoint.cite === undefined) continue;
    const range = findQuote(sourceTextOf(input, state, keyPoint.cite.source_id) ?? "", keyPoint.cite.quote);
    if (range.kind !== "found") continue;
    let overlapFound = false;
    for (const existing of storeRangesForSource(state, keyPoint.cite.source_id)) {
      if (existing.record_id === content.recordId || state.valid.get(existing.record_id) === false) continue;
      if (!rangesOverlap({ start: range.originalStart, end: range.originalEnd }, existing)) continue;
      overlapFound = true;
      state.readset.record(existing.record_id);
      if (!similar.some((item) => item.record_id === existing.record_id)) similar.push({ record_id: existing.record_id, why: "引用了同一段原文" });
    }
    if (!overlapFound) state.readset.negative("quote", keyPoint.cite.source_id);
  }
  if (similar.length > 0) {
    const unexplained = similar.filter((item) => !content.dupNotes.some((note) => note.record_id === item.record_id));
    if (unexplained.length > 0) push("SIMILAR_EXISTS", at, { records: unexplained.map((item) => item.record_id) });
  }
  // C12：含模糊词的句子里要有数字或条件词（只查这次写的文字）
  for (const text of content.changedTexts) {
    for (const sentence of splitSentences(text)) {
      if (countWordList(sentence, VAGUE_WORDS).size === 0) continue;
      if (countNumbers(sentence).size === 0 && countWordList(sentence, CONDITION_WORDS).size === 0) push("VAGUE_WORD", at, { sentence });
    }
  }
  // C13：大写缩写要在同一句里紧跟括号解释，或库里已有有效记录这样解释过（只查这次写的文字）
  const ownTexts = [content.title, content.purpose, content.detail, ...content.keyPoints.map((keyPoint) => keyPoint.text)];
  const reported = new Set<string>();
  for (const text of content.changedTexts) {
    for (const abbreviation of abbreviationsIn(text)) {
      if (reported.has(abbreviation)) continue;
      if (ownTexts.some((own) => explainedIn(own, abbreviation))) continue;
      let explainedElsewhere = false;
      const mentions = state.store.db
        .query(
          "SELECT r.* FROM d_p1_records r JOIN d_p6_valid v ON v.record_id = r.record_id AND v.valid = 1 " +
            "WHERE r.title LIKE ?1 OR r.purpose LIKE ?1 OR r.detail LIKE ?1 OR r.key_points LIKE ?1",
        )
        .all(`%${abbreviation}%`) as Array<Record<string, unknown>>;
      for (const record of mentions) {
        const recordId = String(record["record_id"] ?? "");
        if (recordId === content.recordId) continue;
        if (explainedIn(recordText(record), abbreviation)) {
          state.readset.record(recordId);
          explainedElsewhere = true;
          break;
        }
      }
      if (!explainedElsewhere) {
        state.readset.negative("abbr", abbreviation);
        reported.add(abbreviation);
        push("ABBR_UNDEFINED", at, { abbreviation });
      }
    }
  }
}

/** 一条记录的全部文字（C13 找解释用）。 */
export function recordText(record: Record<string, unknown>): string {
  return [record["title"], record["purpose"], record["detail"], ...parseStoredKeyPoints(record["key_points"]).map((keyPoint) => keyPoint.text)]
    .map((value) => String(value ?? ""))
    .join("\n");
}

function cGroup(input: CheckInput, state: CurrentState, universe: Universe): CheckResult {
  const errors: ErrorDetail[] = [];
  const push: Push = (code, at, extras = {}) => {
    errors.push(error(code, at, extras));
  };

  for (const content of [...createdContents(input), ...revisedContents(input, state)]) checkContent(input, state, content, push);

  input.request.ops.forEach((op, index) => {
    const at = `ops[${index}]`;
    if (op.op === "relate") {
      // C7：支持、矛盾关系必须附理由和引文
      if ((op.type === "支持" || op.type === "矛盾") && op.cite === null) push("CITE_REQUIRED", `${at}.cite`);
      if (op.cite !== null) {
        const sourceText = sourceTextOf(input, state, op.cite.source_id);
        if (sourceText !== null) {
          const found = findQuote(sourceText, op.cite.quote);
          if (found.kind === "not_found") push("QUOTE_NOT_FOUND", `${at}.cite`, { nearest: found.nearestSentence });
          if (found.kind === "ambiguous") push("QUOTE_AMBIGUOUS", `${at}.cite`, { occurrences: found.count });
        }
      }
    }
    if (op.op === "update_root_state") {
      // C10：引用的依据记录当前有效、读的是当前版本
      for (const basis of op.basis) {
        if (!state.records.has(basis.record_id) || state.valid.get(basis.record_id) === false) {
          push("BASIS_INVALID", `${at}.basis`, { record: basis.record_id });
        } else if (state.versions.get(basis.record_id) !== basis.semantic_version) {
          push("BASIS_INVALID", `${at}.basis`, { record: basis.record_id, actual: state.versions.get(basis.record_id) });
        }
      }
    }
  });

  // C11：主题记录 = 同批新建、且把至少两条原有的兄弟记录移到它下面；详细内容要用 [[编号]] 链接到它下面的每条子记录
  const topicMoves = new Map<string, string[]>();
  for (const op of input.request.ops) {
    if (op.op !== "move" || op.newParentId === null) continue;
    const topic = universe.created.get(op.newParentId);
    if (topic === undefined || universe.created.has(op.recordId)) continue;
    if (parentOf(state, op.recordId) !== topic.parentId) continue; // 原有的兄弟
    const list = topicMoves.get(op.newParentId) ?? [];
    list.push(op.recordId);
    topicMoves.set(op.newParentId, list);
  }
  input.request.ops.forEach((op, index) => {
    if (op.op !== "create") return;
    const moved = topicMoves.get(op.recordId) ?? [];
    if (moved.length < 2) return;
    const childSet = new Set([...plannedChildren(universe, state, op.recordId), ...moved]);
    const links = recordLinks(op.detail);
    const missing = [...childSet].filter((childId) => !links.has(childId)).sort();
    if (missing.length > 0) push("TOPIC_MISSING_CHILD", `ops[${index}].detail`, { missing });
    // C14：只有直接子节点数超过过宽阈值的记录，才允许在它下面新建主题记录
    if (op.parentId !== null) {
      const parentChildren = childrenOf(state, op.parentId).length;
      state.readset.record(op.parentId);
      if (parentChildren <= TOO_WIDE_THRESHOLD) push("NOT_TOO_WIDE", `ops[${index}]`, { children: parentChildren, threshold: TOO_WIDE_THRESHOLD });
    }
  });

  // D1（并 ①）：取代时要在同一次提交里写明每个子节点的去向，且与实际子节点集合一致
  input.request.ops.forEach((op, index) => {
    if (op.op !== "supersede") return;
    const actualChildren = childrenOf(state, op.oldId).sort();
    const planned = op.children.map((child) => child.child_id).sort();
    if (actualChildren.length !== planned.length || actualChildren.some((id, i) => id !== planned[i])) {
      errors.push(error("SUPERSEDE_CHILDREN_UNRESOLVED", `ops[${index}]`, { missing: actualChildren.filter((id) => !planned.includes(id)) }));
    }
  });

  return { errors, questions: [], warnings: [], skippedOpIndexes: [], answersByOp: new Map() };
}

interface StoredRange {
  readonly record_id: string;
  readonly start: number;
  readonly end: number;
}

function storeRangesForSource(state: CurrentState, sourceId: string): StoredRange[] {
  return state.store.db.query("SELECT record_id, start, end FROM d_p9_quote_ranges WHERE source_id = ?").all(sourceId) as StoredRange[];
}

function dGroup(input: CheckInput, state: CurrentState, universe: Universe): CheckResult {
  const errors: ErrorDetail[] = [];
  const questions: QuestionDraft[] = [];
  const answersByOp = new Map<number, string>();

  // 问人规则针对的是 Agent 的写入；你自己的写入（例如评审里的修改后接受）不问你
  const agentWrite = input.request.actor !== "user";
  input.request.ops.forEach((op, index) => {
    if (!agentWrite) return;
    const at = `ops[${index}]`;
    if (op.op === "revise") {
      // D3：这条记录任何一处最后的作者是你，就算
      if (userEditedAny(state, op.recordId)) questions.push({ code: "ASK_USER_EDITED", ask: `要用 Agent 的写法覆盖你亲手改过的这处内容吗？（${at}）`, at, opIndex: index });
      if (state.marked.get(op.recordId) === true) questions.push({ code: "ASK_USER_DECISION", ask: `要修订你的决定吗？（${at}）`, at, opIndex: index });
    }
    if (op.op === "supersede") {
      if (userEditedAny(state, op.oldId)) questions.push({ code: "ASK_USER_EDITED", ask: `要用新记录取代你亲手改过的记录吗？（${at}）`, at, opIndex: index });
      if (state.marked.get(op.oldId) === true) questions.push({ code: "ASK_USER_DECISION", ask: `要取代你的决定吗？（${at}）`, at, opIndex: index });
    }
    if (op.op === "mark_decision" && !op.marked && state.marked.get(op.recordId) === true) {
      questions.push({ code: "ASK_USER_DECISION", ask: `要取消你的决定标记吗？（${at}）`, at, opIndex: index });
    }
    if (op.op === "update_root_state") {
      const goalAuthor = state.authors.get(`${op.recordId}\u0000goal`);
      const progressAuthor = state.authors.get(`${op.recordId}\u0000progress`);
      if (goalAuthor === "user" || progressAuthor === "user") {
        questions.push({ code: "ASK_USER_EDITED", ask: `要覆盖你写的目标或进展吗？（${at}）`, at, opIndex: index });
      }
    }
    if (op.op === "relate" && op.type === "矛盾") {
      if (isUserConfirmed(input.store, state, op.from) && isUserConfirmed(input.store, state, op.to)) {
        questions.push({ code: "ASK_CONFIRMED_CONFLICT", ask: `要把两条你确认过的记录标成矛盾吗？（${at}）`, at, opIndex: index });
      }
    }
    if (op.op === "create" && op.parentId === null) {
      questions.push({ code: "ASK_TREE_CHANGE", ask: `要新开一棵树，或让这条记录游离吗？（${at}）`, at, opIndex: index });
    }
    if (op.op === "move") {
      const currentlyRoot = isRootPlanned(universe, state, op.recordId);
      if (op.newParentId === null) {
        questions.push({ code: "ASK_TREE_CHANGE", ask: `要把这条记录移成没有父节点吗？（${at}）`, at, opIndex: index });
      } else if (currentlyRoot) {
        questions.push({ code: "ASK_TREE_CHANGE", ask: `要把一棵树的根移到别的记录下面吗？（${at}）`, at, opIndex: index });
      }
    }
  });

  // 先处理回答：能对上问题的，把原话放回对应 op（D7）
  for (const [questionId, answer] of Object.entries(input.answers)) {
    const question = input.store.findQuestion(questionId);
    if (question === null) {
      errors.push(error("QUESTION_MISMATCH", "answers", { question: questionId }));
      continue;
    }
    if (question.fingerprint !== input.fingerprint) {
      errors.push(error("QUESTION_MISMATCH", "answers", { question: questionId }));
      continue;
    }
    const match = /^ops\[(\d+)\]/.exec(question.at);
    if (match !== null) {
      const opIndex = Number(match[1]);
      answersByOp.set(opIndex, answer);
    }
  }

  const openQuestions = questions.filter((question) => !answersByOp.has(question.opIndex));
  return { errors, questions: openQuestions, warnings: [], skippedOpIndexes: [], answersByOp };
}

/** 跑全部检查：B 组顺序（前一步不过就停）→ C 组 → D 组（一次报全）。 */
export function runChecks(input: CheckInput): CheckResult {
  const state = loadState(input.store);
  const universe = buildUniverse(state, input.request);

  const b = bGroup(input, state, universe);
  if (b.errors.length > 0) return b; // B 组：前一步不过就停

  const c = cGroup(input, state, universe);
  const d = dGroup(input, state, universe);
  return {
    errors: [...c.errors, ...d.errors],
    questions: d.questions,
    warnings: b.warnings,
    skippedOpIndexes: [...new Set([...b.skippedOpIndexes, ...c.skippedOpIndexes])],
    answersByOp: d.answersByOp,
    readset: state.readset,
  };
}

/**
 * 只跑 D 组的“问人”判定（评审分组 G2 用：这处改动由 Agent 做，会不会被要求问你）。
 * 不跑 B、C 组，便宜得多；不收回答，所以命中即返回。
 */
export function askedQuestions(store: Store, request: ResolvedRequest): string[] {
  const state = loadState(store);
  const universe = buildUniverse(state, request);
  const input: CheckInput = { request, store, tokenReads: new Map(), fingerprint: "group", answers: {}, at: request.at };
  return dGroup(input, state, universe).questions.map((question) => question.code);
}

/**
 * 写入检查：B 组（前一步不过就停）、C 组、D 组（问人）（规则总表 B/C/D 组）。
 *
 * 只读当前库与展开后的请求，不改库。检查结果：
 * - errors：拒绝（有错就整批不写）；
 * - questions：需要问人的（D 组），带问题编号与操作指纹；
 * - skipped：B11 判定为“没有实际变化”的 op（NO_EFFECT 警告，不写、不算错）；
 * - answered：把 answers 里的原话放回对应 op（D7）。
 *
 * 文档没写死、这里按近似实现并在代码里标注的地方（见 WORKLOG 待拍板）：
 * C11 主题记录“详细内容要链接到子记录”的链接格式；C13 缩写的“同句括号解释”形态。
 * 这些在测试里按实现约定打，若与你的预期不同，改 C11/C13 两个函数即可。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
  constructor(private readonly versions: ReadonlyMap<string, number>) {}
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

const LAYOUT = JSON.parse(
  readFileSync(join(import.meta.dir, "../../../shared/layout.json"), "utf8"),
) as {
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

interface CurrentState {
  readonly records: Map<string, Record<string, unknown>>;
  readonly versions: Map<string, number>;
  readonly authors: Map<string, string>;
  readonly marked: Map<string, boolean>;
  readonly relations: Map<string, Record<string, unknown>>;
  readonly valid: Map<string, boolean>;
  readonly supersededBy: Map<string, string | null>;
  readonly starts: Map<string, boolean>;
  readonly sources: Map<string, string>;
  /** P9 的引文区间（C8 判“引了同一段原文”用）。 */
  rawRanges: Array<{ source_id: string; record_id: string; start: number; end: number }>;
  readonly readset: ReadSet;
}

function loadState(store: Store): CurrentState {
  const tables = store.dumpTables();
  const records = new Map<string, Record<string, unknown>>();
  for (const row of tables["d_p1_records"] ?? []) records.set(String(row["record_id"]), row);
  const versions = new Map<string, number>();
  for (const row of tables["d_p2_versions"] ?? []) versions.set(String(row["record_id"]), Number(row["semantic_version"]));
  const authors = new Map<string, string>();
  for (const row of tables["d_p3_authors"] ?? []) authors.set(`${String(row["record_id"])}\u0000${String(row["aspect"])}`, String(row["author"]));
  const marked = new Map<string, boolean>();
  for (const row of tables["d_p8_decisions"] ?? []) marked.set(String(row["record_id"]), Number(row["marked"]) === 1);
  const relations = new Map<string, Record<string, unknown>>();
  for (const row of tables["d_p7_relations"] ?? []) relations.set(String(row["relation_id"]), row);
  const valid = new Map<string, boolean>();
  const supersededBy = new Map<string, string | null>();
  for (const row of tables["d_p6_valid"] ?? []) {
    valid.set(String(row["record_id"]), Number(row["valid"]) === 1);
    supersededBy.set(String(row["record_id"]), typeof row["superseded_by"] === "string" ? row["superseded_by"] : null);
  }
  const starts = new Map<string, boolean>();
  for (const row of tables["d_s2_startpoints"] ?? []) starts.set(String(row["record_id"]), Number(row["is_start"]) === 1);
  const sources = new Map<string, string>();
  for (const source of store.readSources()) sources.set(source.source_id, source.text);
  return {
    records,
    versions,
    authors,
    marked,
    relations,
    valid,
    supersededBy,
    starts,
    sources,
    rawRanges: [],
    readset: new ReadSet(versions),
  };
}

function error(code: string, at: string, extras: Record<string, unknown> = {}): ErrorDetail {
  const spec = ERRORS[code as keyof typeof ERRORS];
  const base = spec === undefined ? INTERNAL : spec;
  return { code, at, reason: base.reason, next: base.next, ...extras };
}

function isUserConfirmed(state: CurrentState, recordId: string): boolean {
  if (state.marked.get(recordId) === true) return true;
  for (const [key, author] of state.authors) {
    if (key.startsWith(`${recordId}\u0000`) && author === "user") return true;
  }
  return false;
}

function parentOf(state: CurrentState, recordId: string): string | null {
  const row = state.records.get(recordId);
  const parent = row?.["parent_id"];
  return typeof parent === "string" ? parent : null;
}

function childrenOf(state: CurrentState, recordId: string): string[] {
  const result: string[] = [];
  for (const [childId, row] of state.records) {
    if (row["parent_id"] === recordId) result.push(childId);
  }
  return result;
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
    case "relate": {
      for (const relation of state.relations.values()) {
        if (relation["type"] === op.type && relation["from_id"] === op.from && relation["to_id"] === op.to) return true;
      }
      return false;
    }
    default:
      return false;
  }
}

/** 检查用的一批记录：当前库里的 + 同一批 create 的（B10：同批新建可互相引用）。 */
interface Universe {
  readonly recordIds: Set<string>;
  readonly created: Map<string, { title: string; purpose: string; keyPoints: PlannedKeyPoint[]; detail: string; rootState: PlannedRootState | null; parentId: string | null }>;
}

function buildUniverse(state: CurrentState, request: ResolvedRequest): Universe {
  const recordIds = new Set<string>(state.records.keys());
  const created = new Map<string, {
    title: string; purpose: string; keyPoints: PlannedKeyPoint[]; detail: string; rootState: PlannedRootState | null; parentId: string | null;
  }>();
  for (const op of request.ops) {
    if (op.op !== "create") continue;
    recordIds.add(op.recordId);
    created.set(op.recordId, {
      title: op.title,
      purpose: op.purpose,
      keyPoints: op.keyPoints,
      detail: op.detail,
      rootState: op.rootState,
      parentId: op.parentId,
    });
  }
  return { recordIds, created };
}

function recordExists(universe: Universe, id: string): boolean {
  return universe.recordIds.has(id);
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
      case "unrelate":
        break;
      case "mark_decision":
      case "update_root_state":
        addRefExisting(op.recordId, at);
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
    if (op.op === "revise" && !recordExists(universe, op.recordId)) errors.push(error("NOT_FOUND", at, { record: op.recordId }));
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

function cGroup(input: CheckInput, state: CurrentState, universe: Universe): CheckResult {
  const errors: ErrorDetail[] = [];
  const rows: Array<{ op: PlannedOp; index: number; at: string }> = [];
  input.request.ops.forEach((op, index) => rows.push({ op, index, at: `ops[${index}]` }));

  const push = (code: string, at: string, extras: Record<string, unknown> = {}): void => {
    errors.push(error(code, at, extras));
  };

  for (const { op, at } of rows) {
    if (op.op === "create") {
      const isRoot = op.parentId === null && op.rootState !== null;
      // C1：四个位置齐全（根只要求标题、目的、目标、进展）
      if (op.title.trim().length === 0) push("FORMAT_INVALID", `${at}.title`);
      if (op.purpose.trim().length === 0) push("FORMAT_INVALID", `${at}.purpose`);
      if (isRoot) {
        if (op.rootState === null || op.rootState.goal.trim().length === 0) push("FORMAT_INVALID", `${at}.root_state.goal`);
      } else {
        if (op.keyPoints.length === 0) push("FORMAT_INVALID", `${at}.key_points`);
        if (op.detail.trim().length === 0) push("FORMAT_INVALID", `${at}.detail`);
      }
      // C2：标题一行、不含句末标点；目的和每条关键结论是一句话
      if (op.title.includes("\n") || SENTENCE_END.test(op.title)) push("NOT_ONE_SENTENCE", `${at}.title`);
      if (!isOneSentence(op.purpose)) push("NOT_ONE_SENTENCE", `${at}.purpose`);
      op.keyPoints.forEach((keyPoint, kpIndex) => {
        if (!isOneSentence(keyPoint.text)) push("NOT_ONE_SENTENCE", `${at}.key_points[${kpIndex}]`);
      });
      // C3：长度与条数（规则总表 3.1、3.2；长度用 layout.json 算出的上限）
      if (textWidth(op.title) > TITLE_MAX) push("TOO_LONG", `${at}.title`, { limit: TITLE_MAX, actual: textWidth(op.title) });
      if (textWidth(op.purpose) > PURPOSE_MAX) push("TOO_LONG", `${at}.purpose`, { limit: PURPOSE_MAX, actual: textWidth(op.purpose) });
      if (!isRoot) {
        const sentences = splitSentences(op.detail).length + op.sourceIds.length * 0;
        const maxCount = Math.min(KEY_POINTS_MAX_COUNT, Math.max(1, sentences));
        if (op.keyPoints.length < 1 || op.keyPoints.length > maxCount) {
          push("KEY_POINTS_COUNT", `${at}.key_points`, { min: 1, max: maxCount, actual: op.keyPoints.length });
        }
        const keyPointsWidth = op.keyPoints.reduce((sum, keyPoint) => sum + textWidth(keyPoint.text), 0);
        const sourceWidth = op.sourceIds.reduce((sum, sourceId) => sum + textWidth(sourceTextOf(input, state, sourceId) ?? ""), 0);
        if (keyPointsWidth > textWidth(op.detail) + sourceWidth) {
          push("KEY_POINTS_COUNT", `${at}.key_points`, { detail: "关键结论总长超过正文与原文之和" });
        }
        for (let kpIndex = 0; kpIndex < op.keyPoints.length; kpIndex += 1) {
          const keyPoint = op.keyPoints[kpIndex];
          if (keyPoint !== undefined && textWidth(keyPoint.text) > KEY_POINT_MAX) {
            push("TOO_LONG", `${at}.key_points[${kpIndex}]`, { limit: KEY_POINT_MAX, actual: textWidth(keyPoint.text) });
          }
        }
      }
      // C4：有原文时每条关键结论都带引文，且各条引的不是同一段
      if (op.sourceIds.length > 0) {
        const cites = op.keyPoints.map((keyPoint) => keyPoint.cite);
        if (cites.some((cite) => cite === undefined)) push("CITE_REQUIRED", `${at}.key_points`);
        const canon = cites.map((cite) => (cite === undefined ? "" : `${cite.source_id}\u0000${normalizeText(cite.quote)}`));
        if (new Set(canon).size !== canon.length && canon.every((entry) => entry.length > 0)) {
          push("CITE_REQUIRED", `${at}.key_points`);
        }
      }
      // C5：引文逐字存在于指定原文且只出现一处
      op.keyPoints.forEach((keyPoint, kpIndex) => {
        if (keyPoint.cite === undefined) return;
        const sourceText = sourceTextOf(input, state, keyPoint.cite.source_id);
        if (sourceText === null) return;
        const found = findQuote(sourceText, keyPoint.cite.quote);
        if (found.kind === "not_found") push("QUOTE_NOT_FOUND", `${at}.key_points[${kpIndex}].cite`, { nearest: found.nearestSentence });
        if (found.kind === "ambiguous") push("QUOTE_AMBIGUOUS", `${at}.key_points[${kpIndex}].cite`, { occurrences: found.count });
      });
      // C6：关键结论里的每个数字（连同单位）都出现在所引的原文段落里
      op.keyPoints.forEach((keyPoint, kpIndex) => {
        if (keyPoint.cite === undefined) return;
        const sourceText = sourceTextOf(input, state, keyPoint.cite.source_id);
        if (sourceText === null) return;
        const quoteNumbers = countNumbers(keyPoint.cite.quote);
        for (const [key, count] of countNumbers(keyPoint.text)) {
          const available = quoteNumbers.get(key) ?? 0;
          if (available < count) {
            push("NUMBER_NOT_IN_QUOTE", `${at}.key_points[${kpIndex}]`, { number: key.split("\u0000")[0] });
            break;
          }
        }
      });
      // C8：可能与已有记录重复时，要逐条说明（补充它，还是确实不同）
      const similar: Array<{ record_id: string; why: string }> = [];
      const normalizedTitle = normalizeText(op.title);
      for (const [recordId, record] of state.records) {
        state.readset.record(recordId);
        if (state.valid.get(recordId) === false) continue;
        if (normalizeText(String(record["title"] ?? "")) === normalizedTitle) {
          similar.push({ record_id: recordId, why: "标题规范化后相同" });
        }
      }
      if (op.sourceIds.length > 0) {
        for (const keyPoint of op.keyPoints) {
          if (keyPoint.cite === undefined) continue;
          const range = findQuote(sourceTextOf(input, state, keyPoint.cite.source_id) ?? "", keyPoint.cite.quote);
          if (range.kind !== "found") continue;
          for (const existing of storeRangesForSource(state, keyPoint.cite.source_id)) {
            if (existing.record_id === op.recordId) continue;
            if (rangesOverlap({ start: range.originalStart, end: range.originalEnd }, existing)) {
              if (!similar.some((item) => item.record_id === existing.record_id)) {
                similar.push({ record_id: existing.record_id, why: "引用了同一段原文" });
              }
            }
          }
        }
      }
      if (similar.length === 0) state.readset.negative("similar_title", normalizedTitle);
      if (similar.length > 0) {
        const unexplained = similar.filter((item) => !op.dupNotes.some((note) => note.record_id === item.record_id));
        if (unexplained.length > 0) push("SIMILAR_EXISTS", at, { records: unexplained.map((item) => item.record_id) });
      }
      // C12：含模糊词的句子里要有数字或条件词
      for (const text of [op.title, op.purpose, ...op.keyPoints.map((keyPoint) => keyPoint.text), op.detail]) {
        for (const sentence of splitSentences(text)) {
          const vague = countWordList(sentence, VAGUE_WORDS).size > 0;
          if (!vague) continue;
          const hasNumber = countNumbers(sentence).size > 0;
          const hasCondition = countWordList(sentence, CONDITION_WORDS).size > 0;
          if (!hasNumber && !hasCondition) push("VAGUE_WORD", at, { sentence });
        }
      }
    }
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
        if (state.valid.get(basis.record_id) === false || !state.records.has(basis.record_id)) {
          push("BASIS_INVALID", `${at}.basis`, { record: basis.record_id });
          continue;
        }
        if (state.versions.get(basis.record_id) !== basis.semantic_version) {
          push("BASIS_INVALID", `${at}.basis`, { record: basis.record_id, actual: state.versions.get(basis.record_id) });
        }
      }
    }
  }

  // C11：主题记录（同批新建、且把至少两条原有兄弟移到它下面）要链接全部子记录。
  // 链接写法文档没定义；这里按“详细内容里出现该记录编号”实现（见文件头注释）。
  const topicMoves = new Map<string, string[]>();
  for (const op of input.request.ops) {
    if (op.op === "move" && op.newParentId !== null && universe.created.has(op.newParentId)) {
      const list = topicMoves.get(op.newParentId) ?? [];
      list.push(op.recordId);
      topicMoves.set(op.newParentId, list);
    }
  }
  input.request.ops.forEach((op, index) => {
    if (op.op !== "create") return;
    const moved = topicMoves.get(op.recordId) ?? [];
    if (moved.length < 2) return;
    const missing = moved.filter((childId) => !op.detail.includes(childId));
    if (missing.length > 0) push("TOPIC_MISSING_CHILD", `ops[${index}].detail`, { missing });
    // C14：只有在父记录的直接子节点数超过过宽阈值时，才允许建主题记录
    const parentId = op.parentId;
    if (parentId !== null) {
      const parentChildren = plannedChildren(universe, state, parentId).length;
      if (parentChildren <= TOO_WIDE_THRESHOLD) push("NOT_TOO_WIDE", `ops[${index}]`);
    }
  });

  // D1（并 ①）：取代时要在同一次提交里写明每个子节点的去向，且与实际子节点集合一致
  for (const { op, at } of rows) {
    if (op.op !== "supersede") continue;
    const actualChildren = childrenOf(state, op.oldId).sort();
    const planned = op.children.map((child) => child.child_id).sort();
    if (actualChildren.length !== planned.length || actualChildren.some((id, i) => id !== planned[i])) {
      errors.push(error("SUPERSEDE_CHILDREN_UNRESOLVED", at, { missing: actualChildren.filter((id) => !planned.includes(id)) }));
    }
  }

  // C9 挂载候选：父节点必须在令牌范围内（B4 已覆盖）；这里不重复。
  // C13：大寫缩写的解释（文档没定“同句括号解释”的具体形态；按 ABBR（ / ABBR( 判定）。
  for (const { op, at } of rows) {
    if (op.op !== "create") continue;
    const texts = [op.title, op.purpose, op.detail, ...op.keyPoints.map((keyPoint) => keyPoint.text)];
    for (const text of texts) {
      for (const match of text.matchAll(/\b[A-Z][A-Z0-9]+\b/g)) {
        const abbreviation = match[0];
        if (abbreviation === undefined) continue;
        const explained = new RegExp(`${abbreviation}\\s*[（(]`, "u").test(text);
        if (explained) continue;
        let existsElsewhere = false;
        for (const [recordId, record] of state.records) {
          state.readset.record(recordId);
          const haystack = `${String(record["title"] ?? "")} ${String(record["purpose"] ?? "")} ${String(record["detail"] ?? "")}`;
          if (new RegExp(`${abbreviation}\\s*[（(]`, "u").test(haystack)) existsElsewhere = true;
        }
        if (!existsElsewhere) {
          state.readset.negative("no_abbr_explanation", abbreviation);
          push("ABBR_UNDEFINED", at, { abbreviation });
        }
      }
    }
  }

  return { errors, questions: [], warnings: [], skippedOpIndexes: [], answersByOp: new Map() };
}

interface StoredRange {
  readonly record_id: string;
  readonly start: number;
  readonly end: number;
}

function storeRangesForSource(state: CurrentState, sourceId: string): StoredRange[] {
  const ranges: StoredRange[] = [];
  for (const row of state.rawRanges ?? []) {
    if (row.source_id !== sourceId) continue;
    ranges.push({ record_id: row.record_id, start: row.start, end: row.end });
  }
  return ranges;
}

function dGroup(input: CheckInput, state: CurrentState, universe: Universe): CheckResult {
  const errors: ErrorDetail[] = [];
  const questions: QuestionDraft[] = [];
  const answersByOp = new Map<number, string>();

  input.request.ops.forEach((op, index) => {
    const at = `ops[${index}]`;
    if (op.op === "revise") {
      const aspectAuthor = state.authors.get(`${op.recordId}\u0000${op.aspect}`);
      if (aspectAuthor === "user") questions.push({ code: "ASK_USER_EDITED", ask: `要用 Agent 的写法覆盖你亲手改过的这处内容吗？（${at}）`, at, opIndex: index });
      if (state.marked.get(op.recordId) === true) questions.push({ code: "ASK_USER_DECISION", ask: `要修订你的决定吗？（${at}）`, at, opIndex: index });
    }
    if (op.op === "supersede") {
      const anyUserAuthor = [...state.authors.entries()].some(([key, author]) => key.startsWith(`${op.oldId}\u0000`) && author === "user");
      if (anyUserAuthor) questions.push({ code: "ASK_USER_EDITED", ask: `要用新记录取代你亲手改过的记录吗？（${at}）`, at, opIndex: index });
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
      if (isUserConfirmed(state, op.from) && isUserConfirmed(state, op.to)) {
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
  state.rawRanges = (input.store.dumpTables()["d_p9_quote_ranges"] ?? []).map((row) => ({
    source_id: String(row["source_id"] ?? ""),
    record_id: String(row["record_id"] ?? ""),
    start: Number(row["start"] ?? 0),
    end: Number(row["end"] ?? 0),
  }));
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

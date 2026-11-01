/**
 * C 组：写作与凭据（规则总表 C 组）。新建和修订一视同仁，按“写完之后的样子”检查（CheckContext.contents）。
 * 长度上限从版面算出（规则总表 3.1），条数随内容变（3.2），剩下的常数各有出处（3.3）。
 */
import LAYOUT_JSON from "../../../shared/layout.json";
import {
  CONDITION_WORDS,
  VAGUE_WORDS,
  abbreviationsIn,
  countNumbers,
  countWordList,
  explainedIn,
  findQuote,
  isOneSentence,
  normalizeText,
  parseProgress,
  recordLinks,
  splitSentences,
  textWidth,
} from "../../../shared/text";
import type { CheckContext, Content } from "./context";
import type { Finding, Rule } from "./registry";

const LAYOUT = LAYOUT_JSON as { readerWidthPx: number; titleFontSizePx: number; bodyFontSizePx: number };
export const TITLE_MAX = Math.floor(LAYOUT.readerWidthPx / LAYOUT.titleFontSizePx);
export const PURPOSE_MAX = Math.floor(LAYOUT.readerWidthPx / LAYOUT.bodyFontSizePx);
export const KEY_POINT_MAX = 2 * PURPOSE_MAX;
/** 3.3：关键结论最多几条（需求 3.2“三到五条”）。 */
export const KEY_POINTS_MAX_COUNT = 5;
/** 3.3：过宽阈值（需求 3.5“约十几个”）。 */
export const TOO_WIDE_THRESHOLD = 12;
const SENTENCE_END = /[。！？；!?;]/u;

/** 对每条“写完之后的样子”跑一个检查。 */
function perContent(check: (ctx: CheckContext, content: Content) => Finding[]): (ctx: CheckContext) => Finding[] {
  return (ctx) => ctx.contents().flatMap((content) => check(ctx, content));
}

function sourcesOf(content: Content): string[] {
  return [...new Set(content.keyPoints.flatMap((keyPoint) => (keyPoint.cite === undefined ? [] : [keyPoint.cite.source_id])))];
}

/** C1：四个位置齐全（根只要求标题、这是在做什么、目标、当前进展）。 */
const C1: Rule = {
  id: "C1",
  group: "C",
  check: perContent((_ctx, content) => {
    const missing: string[] = [];
    if (content.title.trim().length === 0) missing.push("title");
    if (content.purpose.trim().length === 0) missing.push("purpose");
    if (content.isRoot) {
      if (content.goal === null || content.goal.trim().length === 0) missing.push("root_state.goal");
    } else {
      if (content.keyPoints.length === 0) missing.push("key_points");
      if (content.detail.trim().length === 0) missing.push("detail");
    }
    return missing.map((field): Finding => ({ kind: "error", code: "FORMAT_INVALID", at: `${content.at}.${field}`, extras: { detail: "必填项为空" } }));
  }),
};

/** C2：标题一行、不含句末标点；这是在做什么、每条关键结论都是一句话。 */
const C2: Rule = {
  id: "C2",
  group: "C",
  check: perContent((_ctx, content) => {
    const findings: Finding[] = [];
    if (content.title.includes("\n") || SENTENCE_END.test(content.title)) findings.push({ kind: "error", code: "NOT_ONE_SENTENCE", at: `${content.at}.title` });
    if (!isOneSentence(content.purpose)) findings.push({ kind: "error", code: "NOT_ONE_SENTENCE", at: `${content.at}.purpose` });
    content.keyPoints.forEach((keyPoint, index) => {
      if (!isOneSentence(keyPoint.text)) findings.push({ kind: "error", code: "NOT_ONE_SENTENCE", at: `${content.at}.key_points[${index}]` });
    });
    return findings;
  }),
};

/** C3：长度与条数（3.1 从版面算出的上限；3.2 条数不超过它总结的句子数，总长不超过正文与原文之和）。 */
const C3: Rule = {
  id: "C3",
  group: "C",
  check: perContent((ctx, content) => {
    const findings: Finding[] = [];
    const tooLong = (text: string, limit: number, at: string): void => {
      const actual = textWidth(text);
      if (actual > limit) findings.push({ kind: "error", code: "TOO_LONG", at, extras: { limit, actual } });
    };
    tooLong(content.title, TITLE_MAX, `${content.at}.title`);
    tooLong(content.purpose, PURPOSE_MAX, `${content.at}.purpose`);
    content.keyPoints.forEach((keyPoint, index) => tooLong(keyPoint.text, KEY_POINT_MAX, `${content.at}.key_points[${index}]`));
    if (!content.isRoot) {
      const sourceTexts = sourcesOf(content).map((id) => ctx.sourceText(id) ?? "");
      const sentences = splitSentences(content.detail).length + sourceTexts.reduce((sum, text) => sum + splitSentences(text).length, 0);
      const max = Math.min(KEY_POINTS_MAX_COUNT, Math.max(1, sentences));
      if (content.keyPoints.length < 1 || content.keyPoints.length > max) {
        findings.push({ kind: "error", code: "KEY_POINTS_COUNT", at: `${content.at}.key_points`, extras: { min: 1, max, actual: content.keyPoints.length } });
      }
      const summary = content.keyPoints.reduce((sum, keyPoint) => sum + textWidth(keyPoint.text), 0);
      const body = textWidth(content.detail) + sourceTexts.reduce((sum, text) => sum + textWidth(text), 0);
      if (summary > body) findings.push({ kind: "error", code: "KEY_POINTS_COUNT", at: `${content.at}.key_points`, extras: { detail: "关键结论总长超过正文与原文之和" } });
    }
    return findings;
  }),
};

/** C4：有原文时每条关键结论都带一段引文，且各条引的不是同一段。 */
const C4: Rule = {
  id: "C4",
  group: "C",
  check: perContent((_ctx, content) => {
    if (sourcesOf(content).length === 0) return [];
    const findings: Finding[] = [];
    if (content.keyPoints.some((keyPoint) => keyPoint.cite === undefined)) findings.push({ kind: "error", code: "CITE_REQUIRED", at: `${content.at}.key_points` });
    const cites = content.keyPoints.flatMap((keyPoint) => (keyPoint.cite === undefined ? [] : [`${keyPoint.cite.source_id}\u0000${normalizeText(keyPoint.cite.quote)}`]));
    if (new Set(cites).size !== cites.length) findings.push({ kind: "error", code: "CITE_REQUIRED", at: `${content.at}.key_points`, extras: { detail: "几条结论引了同一段" } });
    return findings;
  }),
};

function quoteFindings(text: string | null, quote: string, at: string): Finding[] {
  if (text === null) return [];
  const found = findQuote(text, quote);
  if (found.kind === "not_found") return [{ kind: "error", code: "QUOTE_NOT_FOUND", at, extras: { nearest: found.nearestSentence } }];
  if (found.kind === "ambiguous") return [{ kind: "error", code: "QUOTE_AMBIGUOUS", at, extras: { occurrences: found.count } }];
  return [];
}

/** C5：引文逐字存在于指定原文、且只出现一处。 */
const C5: Rule = {
  id: "C5",
  group: "C",
  check: perContent((ctx, content) =>
    content.keyPoints.flatMap((keyPoint, index) => (keyPoint.cite === undefined ? [] : quoteFindings(ctx.sourceText(keyPoint.cite.source_id), keyPoint.cite.quote, `${content.at}.key_points[${index}].cite`))),
  ),
};

/** C6：关键结论里的每个数字（连同单位）都出现在它所引的原文段落里。 */
const C6: Rule = {
  id: "C6",
  group: "C",
  check: perContent((_ctx, content) =>
    content.keyPoints.flatMap((keyPoint, index): Finding[] => {
      if (keyPoint.cite === undefined) return [];
      const quoted = countNumbers(keyPoint.cite.quote);
      for (const [key, count] of countNumbers(keyPoint.text)) {
        if ((quoted.get(key) ?? 0) < count) return [{ kind: "error", code: "NUMBER_NOT_IN_QUOTE", at: `${content.at}.key_points[${index}]`, extras: { number: key.split("\u0000")[0] } }];
      }
      return [];
    }),
  ),
};

/** C7：支持、矛盾关系必须附理由和引文，引文要能核验。 */
const C7: Rule = {
  id: "C7",
  group: "C",
  check(ctx) {
    return ctx.ops.flatMap((op, index): Finding[] => {
      if (op.op !== "relate") return [];
      const at = `ops[${index}]`;
      if (op.cite === null) return op.type === "支持" || op.type === "矛盾" ? [{ kind: "error", code: "CITE_REQUIRED", at: `${at}.cite` }] : [];
      return quoteFindings(ctx.sourceText(op.cite.source_id), op.cite.quote, `${at}.cite`);
    });
  },
};

/** C8：可能与已有记录重复（标题规范化后相同，或引了重叠的原文段落）时，要逐条说明。 */
const C8: Rule = {
  id: "C8",
  group: "C",
  check: perContent((ctx, content) => {
    const similar = new Map<string, string>();
    if (content.titleChanged) {
      const title = normalizeText(content.title);
      const same = [...ctx.state.titles.get(title)].filter((id) => id !== content.recordId);
      for (const id of same) {
        ctx.record(id);
        similar.set(id, "标题规范化后相同");
      }
      if (same.length === 0) ctx.negative("title", title);
    }
    for (const keyPoint of content.keyPoints) {
      if (keyPoint.cite === undefined) continue;
      const range = findQuote(ctx.sourceText(keyPoint.cite.source_id) ?? "", keyPoint.cite.quote);
      if (range.kind !== "found") continue;
      let overlap = false;
      for (const key of ctx.state.rangesBySource.get(keyPoint.cite.source_id)) {
        const existing = ctx.state.quoteRanges.get(key);
        if (existing === undefined || existing.record_id === content.recordId) continue;
        if (!(existing.start < range.originalEnd && range.originalStart < existing.end)) continue;
        overlap = true;
        ctx.record(existing.record_id);
        if (!similar.has(existing.record_id)) similar.set(existing.record_id, "引用了同一段原文");
      }
      if (!overlap) ctx.negative("quote", keyPoint.cite.source_id);
    }
    const unexplained = [...similar.keys()].filter((id) => !content.dupNotes.some((note) => note.record_id === id)).sort();
    return unexplained.length === 0 ? [] : [{ kind: "error", code: "SIMILAR_EXISTS", at: content.at, extras: { records: unexplained } }];
  }),
};

/** C10：更新根的现状时，引用的依据记录当前有效、读的是当前版本。 */
const C10: Rule = {
  id: "C10",
  group: "C",
  check(ctx) {
    return ctx.ops.flatMap((op, index) => {
      if (op.op !== "update_root_state") return [];
      return op.basis.flatMap((basis): Finding[] => {
        const record = ctx.state.records.get(basis.record_id);
        if (record === undefined || !record.valid) return [{ kind: "error", code: "BASIS_INVALID", at: `ops[${index}].basis`, extras: { record: basis.record_id } }];
        if (record.semantic !== basis.semantic_version) return [{ kind: "error", code: "BASIS_INVALID", at: `ops[${index}].basis`, extras: { record: basis.record_id, actual: record.semantic } }];
        return [];
      });
    });
  },
};

/**
 * C15：写进展时写成索引——每行以“现状：”“下一步：”“未决：”开头、一行不超过一条关键结论的长度；
 * 现状行至少链接一条记录；链接到的记录要么列在 basis 里（C10 再查有效和版本），要么是同批新建的。
 */
const C15: Rule = {
  id: "C15",
  group: "C",
  check(ctx) {
    return ctx.ops.flatMap((op, index): Finding[] => {
      const state = op.op === "update_root_state" ? op : op.op === "create" ? op.rootState : null;
      if (state === null || state === undefined) return [];
      const at = op.op === "create" ? `ops[${index}].root_state.progress` : `ops[${index}].progress`;
      const lines = state.progress.split("\n").filter((line) => line.trim().length > 0);
      const parsed = parseProgress(state.progress);
      if (parsed === null) {
        const bad = lines.filter((line) => parseProgress(line) === null);
        return [{ kind: "error", code: "PROGRESS_FORMAT", at, extras: { lines: bad } }];
      }
      const basis = new Set(state.basis.map((item) => item.record_id));
      const findings: Finding[] = [];
      parsed.forEach((line, row) => {
        const problems: string[] = [];
        if (line.kind === "现状" && line.links.length === 0) problems.push("现状行没有链接依据记录");
        const unlisted = line.links.filter((id) => !basis.has(id) && !ctx.isNew(id));
        if (unlisted.length > 0) problems.push(`链接的 ${unlisted.join("、")} 没列进 basis`);
        if (textWidth(line.text) > KEY_POINT_MAX) problems.push(`超过 ${KEY_POINT_MAX} 字宽`);
        if (problems.length > 0) findings.push({ kind: "error", code: "PROGRESS_FORMAT", at, extras: { line: lines[row], problems } });
      });
      return findings;
    });
  },
};

/** 主题记录：同批新建、且把至少两条原有的兄弟记录移到它下面（由程序从操作认出）。 */
function topics(ctx: CheckContext): Map<string, { index: number; moved: string[] }> {
  const result = new Map<string, { index: number; moved: string[] }>();
  ctx.ops.forEach((op, index) => {
    if (op.op === "create") result.set(op.recordId, { index, moved: [] });
  });
  for (const op of ctx.ops) {
    if (op.op !== "move" || op.newParentId === null || ctx.isNew(op.recordId)) continue;
    const topic = result.get(op.newParentId);
    const created = ctx.created.get(op.newParentId);
    if (topic !== undefined && created !== undefined && ctx.parentOf(op.recordId) === created.parentId) topic.moved.push(op.recordId);
  }
  for (const [id, topic] of result) if (topic.moved.length < 2) result.delete(id);
  return result;
}

/** C11：主题记录的详细内容要用 [[编号]] 链接到它下面的每一条子记录。 */
const C11: Rule = {
  id: "C11",
  group: "C",
  check(ctx) {
    return [...topics(ctx)].flatMap(([id, topic]): Finding[] => {
      const op = ctx.ops[topic.index];
      if (op?.op !== "create") return [];
      const links = recordLinks(op.detail);
      const missing = [...new Set([...ctx.plannedChildren(id), ...topic.moved])].filter((child) => !links.has(child)).sort();
      return missing.length === 0 ? [] : [{ kind: "error", code: "TOPIC_MISSING_CHILD", at: `ops[${topic.index}].detail`, extras: { missing } }];
    });
  },
};

/** C12：含模糊词的句子里要有数字或条件词（只查这次写的文字）。 */
const C12: Rule = {
  id: "C12",
  group: "C",
  check: perContent((_ctx, content) =>
    content.changedTexts.flatMap((text) =>
      splitSentences(text).flatMap((sentence): Finding[] => {
        if (countWordList(sentence, VAGUE_WORDS).size === 0) return [];
        if (countNumbers(sentence).size > 0 || countWordList(sentence, CONDITION_WORDS).size > 0) return [];
        return [{ kind: "error", code: "VAGUE_WORD", at: content.at, extras: { sentence } }];
      }),
    ),
  ),
};

/** C13：大写缩写要在同一句里紧跟括号解释，或库里已有有效记录这样解释过。 */
const C13: Rule = {
  id: "C13",
  group: "C",
  check: perContent((ctx, content) => {
    const own = [content.title, content.purpose, content.detail, ...content.keyPoints.map((keyPoint) => keyPoint.text)];
    const reported = new Set<string>();
    const findings: Finding[] = [];
    for (const abbreviation of content.changedTexts.flatMap((text) => abbreviationsIn(text))) {
      if (reported.has(abbreviation) || own.some((text) => explainedIn(text, abbreviation))) continue;
      const explainers = [...ctx.state.abbreviations.get(abbreviation)].filter((id) => id !== content.recordId);
      if (explainers[0] !== undefined) {
        ctx.record(explainers[0]);
        continue;
      }
      ctx.negative("abbr", abbreviation);
      reported.add(abbreviation);
      findings.push({ kind: "error", code: "ABBR_UNDEFINED", at: content.at, extras: { abbreviation } });
    }
    return findings;
  }),
};

/** C14：只有直接子节点数超过过宽阈值的记录，才允许在它下面新建主题记录。 */
const C14: Rule = {
  id: "C14",
  group: "C",
  check(ctx) {
    return [...topics(ctx)].flatMap(([, topic]): Finding[] => {
      const op = ctx.ops[topic.index];
      if (op?.op !== "create" || op.parentId === null) return [];
      ctx.record(op.parentId);
      const children = ctx.existingChildren(op.parentId).length;
      return children > TOO_WIDE_THRESHOLD ? [] : [{ kind: "error", code: "NOT_TOO_WIDE", at: `ops[${topic.index}]`, extras: { children, threshold: TOO_WIDE_THRESHOLD } }];
    });
  },
};

export const C_RULES: readonly Rule[] = [C1, C2, C3, C4, C5, C6, C7, C8, C10, C11, C12, C13, C14, C15];

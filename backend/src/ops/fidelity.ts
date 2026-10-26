/**
 * 复核修订的保真比对（规则总表 G3a、G3b、G4）。
 *
 * - G3a：修订必须逐句改写。改动里写明“旧句 → 新句”的对应：旧文字按 2.4 切出的每一句恰好被对应一次，
 *   新句按顺序恰好出现一次（允许一句拆成几句、几句合成一句、整句删去或新增，但要写明）。
 * - G3b：对每组对应的句子做逐字差异；改动片段碰到数字、术语、否定词、条件词，或这几类词的多重集合变了，
 *   就是“含义变动”，并写出差异，如“数字变了：20 → 16.7”。否则是“文字润色”。
 * - G4：一句话说明里，要出现每处含义差异的新旧值。
 *
 * 只认这几类词，所以“成功 → 失败”这类实词反义替换会被当成润色（规则总表第 15 节）；
 * 因此润色组也逐条看，不整组接受（G16）。
 */
import { diffChars, type DiffPart } from "../../../shared/diff";
import {
  CONDITION_WORDS,
  NEGATION_WORDS,
  countConditions,
  countNegations,
  countNumbers,
  countTerms,
  nonNumeralWordAt,
  normalizeText,
  splitSentences,
} from "../../../shared/text";

export interface SentenceGroup {
  readonly old: readonly number[];
  readonly new: readonly number[];
}

export type FidelityKind = "文字润色" | "含义变动";

export interface Finding {
  readonly category: "数字" | "术语" | "否定词" | "条件词";
  /** 例：“数字变了：20 → 16.7” */
  readonly message: string;
  /** G4 要求在说明里出现的值。 */
  readonly values: readonly string[];
}

export interface GroupComparison {
  readonly old: string;
  readonly new: string;
  readonly diff: DiffPart[];
  readonly findings: Finding[];
}

export interface FidelityResult {
  readonly kind: FidelityKind;
  readonly groups: GroupComparison[];
  readonly findings: Finding[];
}

export type AlignmentError = { readonly problem: string; readonly sentences?: readonly number[] };

/**
 * G3a：检查句子对应。没有写对应、但新旧各只有一句时，视为一一对应（结论、标题这类只有一句的文字）。
 * 返回 null 表示对上了。
 */
export function checkAlignment(before: string, after: string, map: readonly SentenceGroup[] | undefined): { ok: true; groups: SentenceGroup[] } | { ok: false; error: AlignmentError } {
  const oldCount = splitSentences(before).length;
  const newCount = splitSentences(after).length;
  if (map === undefined || map.length === 0) {
    if (oldCount <= 1 && newCount <= 1) {
      return { ok: true, groups: [{ old: oldCount === 1 ? [1] : [], new: newCount === 1 ? [1] : [] }] };
    }
    return { ok: false, error: { problem: "没有写明旧句与新句的对应" } };
  }
  const oldSeen: number[] = [];
  const newSeen: number[] = [];
  for (const group of map) {
    if (group.old.length === 0 && group.new.length === 0) return { ok: false, error: { problem: "有一组对应两边都是空的" } };
    oldSeen.push(...group.old);
    newSeen.push(...group.new);
  }
  const expect = (count: number): number[] => Array.from({ length: count }, (_, index) => index + 1);
  const sameSequence = (left: readonly number[], right: readonly number[]): boolean =>
    left.length === right.length && left.every((value, index) => value === right[index]);
  if (!sameSequence(oldSeen, expect(oldCount))) {
    const missing = expect(oldCount).filter((no) => oldSeen.filter((seen) => seen === no).length !== 1);
    return { ok: false, error: { problem: "旧文字的句子没有按顺序各对应一次", sentences: missing } };
  }
  if (!sameSequence(newSeen, expect(newCount))) {
    const missing = expect(newCount).filter((no) => newSeen.filter((seen) => seen === no).length !== 1);
    return { ok: false, error: { problem: "新文字的句子没有按顺序各出现一次", sentences: missing } };
  }
  return { ok: true, groups: map.map((group) => ({ old: [...group.old], new: [...group.new] })) };
}

interface Span {
  readonly start: number;
  readonly end: number;
}

const NUMBER_SPAN = /[-+−]?\d+(?:[.,]\d+)*(?:%|‰)?(?:\/\d+|\^\d+)?|[零一二三四五六七八九十百千万亿两]+/gu;

/** 数字的位置：与 extractNumbers 同一口径，“统一、一致”这类固定词里的数字字不算。 */
function numberSpans(text: string): Span[] {
  const spans: Span[] = [];
  for (const match of text.matchAll(NUMBER_SPAN)) {
    const index = match.index ?? 0;
    if (/^[零一二三四五六七八九十百千万亿两]/u.test(match[0]) && nonNumeralWordAt(text, index) > 0) continue;
    const start = Array.from(text.slice(0, index)).length;
    spans.push({ start, end: start + Array.from(match[0]).length });
  }
  return spans;
}
const TERM_SPAN = /[A-Za-z_][A-Za-z0-9_.\-/]*/gu;

/** 按 Unicode 字符计的区间（与 diffChars 的下标一致）。 */
function charSpans(text: string, pattern: RegExp): Span[] {
  const spans: Span[] = [];
  for (const match of text.matchAll(pattern)) {
    const start = Array.from(text.slice(0, match.index ?? 0)).length;
    spans.push({ start, end: start + Array.from(match[0]).length });
  }
  return spans;
}

function wordSpans(text: string, words: readonly string[]): Span[] {
  const spans: Span[] = [];
  const lower = text.toLowerCase();
  for (const word of words) {
    const target = word.toLowerCase();
    let from = 0;
    for (;;) {
      const index = lower.indexOf(target, from);
      if (index < 0) break;
      const start = Array.from(text.slice(0, index)).length;
      spans.push({ start, end: start + Array.from(word).length });
      from = index + target.length;
    }
  }
  return spans;
}

const CATEGORIES = [
  { category: "数字", spans: (text: string) => numberSpans(text), count: (text: string) => countNumbers(text) },
  { category: "术语", spans: (text: string) => charSpans(text, TERM_SPAN), count: (text: string) => countTerms(text) },
  { category: "否定词", spans: (text: string) => wordSpans(text, NEGATION_WORDS), count: (text: string) => countNegations(text) },
  { category: "条件词", spans: (text: string) => wordSpans(text, CONDITION_WORDS), count: (text: string) => countConditions(text) },
] as const;

/** 改动片段在旧文字、新文字里的位置。 */
function changedSpans(diff: readonly DiffPart[]): { old: Span[]; new: Span[] } {
  const oldSpans: Span[] = [];
  const newSpans: Span[] = [];
  let oldIndex = 0;
  let newIndex = 0;
  for (const part of diff) {
    const length = Array.from(part.text).length;
    if (part.kind === "same") {
      oldIndex += length;
      newIndex += length;
    } else if (part.kind === "del") {
      oldSpans.push({ start: oldIndex, end: oldIndex + length });
      // 删除点在新文字里是一个位置：贴着它的词也算被碰到
      newSpans.push({ start: newIndex, end: newIndex });
      oldIndex += length;
    } else {
      newSpans.push({ start: newIndex, end: newIndex + length });
      oldSpans.push({ start: oldIndex, end: oldIndex });
      newIndex += length;
    }
  }
  return { old: oldSpans, new: newSpans };
}

/** 改动片段碰到词：区间相交，或零长度的改动点落在词的内部或边上。 */
function touches(change: Span, token: Span): boolean {
  if (change.start === change.end) return change.start >= token.start && change.start <= token.end;
  return change.start < token.end && token.start < change.end;
}

function multisetText(counts: Map<string, number>): string[] {
  const items: string[] = [];
  for (const [key, count] of [...counts.entries()].sort()) for (let index = 0; index < count; index += 1) items.push(key);
  return items;
}

/** 数字项的键是“值\u0000单位”，显示时拼起来。 */
function display(item: string): string {
  return item.split("\u0000").join("");
}

function sliceChars(text: string, span: Span): string {
  return Array.from(text).slice(span.start, span.end).join("");
}

function compareGroup(oldText: string, newText: string): GroupComparison {
  const diff = diffChars(oldText, newText);
  const changes = changedSpans(diff);
  const findings: Finding[] = [];
  for (const category of CATEGORIES) {
    const oldCounts = category.count(oldText);
    const newCounts = category.count(newText);
    const oldItems = multisetText(oldCounts);
    const newItems = multisetText(newCounts);
    const removed = oldItems.filter((item, index) => oldItems.indexOf(item) === index).flatMap((item) => {
      const extra = oldItems.filter((value) => value === item).length - newItems.filter((value) => value === item).length;
      return extra > 0 ? Array.from({ length: extra }, () => item) : [];
    });
    const added = newItems.filter((item, index) => newItems.indexOf(item) === index).flatMap((item) => {
      const extra = newItems.filter((value) => value === item).length - oldItems.filter((value) => value === item).length;
      return extra > 0 ? Array.from({ length: extra }, () => item) : [];
    });
    if (removed.length > 0 || added.length > 0) {
      findings.push({
        category: category.category,
        message: `${category.category}变了：${removed.length > 0 ? removed.map(display).join("、") : "（无）"} → ${added.length > 0 ? added.map(display).join("、") : "（无）"}`,
        // 说明里只要求出现数值本身（单位写法可以不同）
        values: [...removed, ...added].map((item) => item.split("\u0000")[0] ?? item),
      });
      continue;
    }
    // 多重集合没变，但改动碰到了这类词（例如否定词换了位置）：同样算含义变动
    const oldTokens = category.spans(oldText);
    const newTokens = category.spans(newText);
    const hitOld = oldTokens.filter((token) => changes.old.some((change) => touches(change, token)));
    const hitNew = newTokens.filter((token) => changes.new.some((change) => touches(change, token)));
    if (hitOld.length > 0 || hitNew.length > 0) {
      const words = [...new Set([...hitOld.map((span) => sliceChars(oldText, span)), ...hitNew.map((span) => sliceChars(newText, span))])];
      findings.push({ category: category.category, message: `${category.category}的位置或写法变了：${words.join("、")}`, values: words });
    }
  }
  return { old: oldText, new: newText, diff, findings };
}

/** G3b：按对应好的句子组逐组比对。 */
export function compareFidelity(before: string, after: string, groups: readonly SentenceGroup[]): FidelityResult {
  const oldSentences = splitSentences(before);
  const newSentences = splitSentences(after);
  // 一组里的几句用句号连起来：切句时句末标点去掉了，直接相连会让“16.7%”和下一句的“这个”粘成“16.7%这”
  const joined = (sentences: readonly string[], numbers: readonly number[]): string => numbers.map((no) => sentences[no - 1] ?? "").join("。");
  const comparisons = groups.map((group) => compareGroup(joined(oldSentences, group.old), joined(newSentences, group.new)));
  // 整句删去或新增本身就是内容的增减：算含义变动
  const structural = groups.some((group) => group.old.length === 0 || group.new.length === 0);
  const findings = comparisons.flatMap((comparison) => comparison.findings);
  return { kind: findings.length > 0 || structural ? "含义变动" : "文字润色", groups: comparisons, findings };
}

/** G4：说明里要出现每处含义差异的新旧值；返回漏写的值。 */
export function missingInSummary(summary: string, findings: readonly Finding[]): string[] {
  const normalized = normalizeText(summary);
  const missing: string[] = [];
  for (const finding of findings) {
    for (const value of finding.values) {
      if (!normalized.includes(normalizeText(value)) && !missing.includes(value)) missing.push(value);
    }
  }
  return missing;
}

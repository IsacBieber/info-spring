/** 引文对照：冻结自优化前的 9190b8d；保留逐码点完整位置表，勿随被测实现改写。 */
import type { QuoteSearchResult } from "../../../shared/text";

function normalizeText(text: string): string { return text.replace(/\s+/gu, " ").trim(); }
function splitSentences(text: string): string[] {
  return text.split(/[。！？；!?;\n]/u).map((sentence) => sentence.trim()).filter((sentence) => sentence.length > 0);
}

interface NormalizedSource {
  readonly text: string;
  /** 规范化文本每个码元对应的原文起点（码元下标）。 */
  readonly originalStarts: readonly number[];
  /** 规范化文本每个码元对应的原文终点（码元下标，左闭右开）。 */
  readonly originalEnds: readonly number[];
}

/** 生成规范化文本，并保留每个字回原文的位置（含被合并的空白段）。 */
function normalizeWithIndex(source: string): NormalizedSource {
  interface Part {
    readonly text: string;
    readonly start: number;
    readonly end: number;
    readonly space: boolean;
  }
  const parts: Part[] = [];
  let index = 0;
  while (index < source.length) {
    const codePoint = source.codePointAt(index);
    if (codePoint === undefined) break;
    const char = String.fromCodePoint(codePoint);
    const isSpace = /\s/u.test(char);
    if (isSpace) {
      const start = index;
      index += char.length;
      while (index < source.length) {
        const nextCodePoint = source.codePointAt(index);
        if (nextCodePoint === undefined) break;
        const nextChar = String.fromCodePoint(nextCodePoint);
        if (!/\s/u.test(nextChar)) break;
        index += nextChar.length;
      }
      parts.push({ text: " ", start, end: index, space: true });
    } else {
      parts.push({ text: char, start: index, end: index + char.length, space: false });
      index += char.length;
    }
  }

  const firstReal = parts.findIndex((part) => !part.space);
  if (firstReal < 0) {
    return { text: "", originalStarts: [], originalEnds: [] };
  }
  let lastReal = parts.length - 1;
  while (lastReal >= 0 && (parts[lastReal]?.space ?? false)) lastReal -= 1;

  const kept: Part[] = [];
  for (let cursor = firstReal; cursor <= lastReal; cursor += 1) {
    const part = parts[cursor];
    if (part === undefined) continue;
    if (part.space) {
      const previous = kept[kept.length - 1];
      if (previous === undefined || previous.space) continue;
    }
    kept.push(part);
  }

  const originalStarts: number[] = [];
  const originalEnds: number[] = [];
  let text = "";
  for (const part of kept) {
    for (let offset = 0; offset < part.text.length; offset += 1) {
      originalStarts.push(part.start + offset);
      originalEnds.push(part.space ? part.end : part.end);
    }
    text += part.text;
  }
  return { text, originalStarts, originalEnds };
}

/** 最长公共子序列长度（按码点），用来找“与引文重合字最多的一句”。 */
function longestCommonSubsequenceLength(left: readonly string[], right: readonly string[]): number {
  if (left.length === 0 || right.length === 0) return 0;
  let previous = new Array<number>(right.length + 1).fill(0);
  for (const leftChar of left) {
    const current = new Array<number>(right.length + 1).fill(0);
    for (let column = 1; column <= right.length; column += 1) {
      const rightChar = right[column - 1];
      current[column] =
        leftChar === rightChar
          ? (previous[column - 1] ?? 0) + 1
          : Math.max(previous[column] ?? 0, current[column - 1] ?? 0);
    }
    previous = current;
  }
  return previous[right.length] ?? 0;
}

/**
 * 引文核验（规则总表 2.5）：规范化后在那份原文的规范化文本里查找。
 * 找到且只有一处 → 返回位置；找不到 → 附原文里重合字最多的一句；找到不止一处 → 报歧义。
 *
 * 文档没有规定“重合字最多”的度量；这里用最长公共子序列（按码点），
 * 最接近“两边按顺序重合的字最多”的意思。要改成别的口径只改这个函数。
 */
export function referenceFindQuote(source: string, quote: string): QuoteSearchResult {
  const normalizedQuote = normalizeText(quote);
  if (normalizedQuote.length === 0) {
    return { kind: "not_found", nearestSentence: "", overlap: 0 };
  }
  const normalized = normalizeWithIndex(source);
  const positions: number[] = [];
  let from = 0;
  while (from <= normalized.text.length) {
    const found = normalized.text.indexOf(normalizedQuote, from);
    if (found < 0) break;
    positions.push(found);
    from = found + 1;
  }

  const only = positions[0];
  if (positions.length === 1 && only !== undefined) {
    const end = only + normalizedQuote.length;
    return {
      kind: "found",
      start: only,
      end,
      originalStart: normalized.originalStarts[only] ?? 0,
      originalEnd: normalized.originalEnds[end - 1] ?? source.length,
    };
  }
  if (positions.length > 1) {
    return { kind: "ambiguous", count: positions.length };
  }

  const quoteChars = Array.from(normalizedQuote);
  let nearestSentence = "";
  let overlap = 0;
  for (const sentence of splitSentences(source)) {
    const candidate = longestCommonSubsequenceLength(Array.from(normalizeText(sentence)), quoteChars);
    if (candidate > overlap) {
      overlap = candidate;
      nearestSentence = sentence;
    }
  }
  return { kind: "not_found", nearestSentence, overlap };
}

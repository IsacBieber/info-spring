/**
 * 检索专用的切词。不改 shared/text.ts 的 normalizeText（它还管引文定位和指纹）。
 *
 * - 汉字（及其他宽字符）：相邻两字一个词；整段只有一个字时就用这个字；
 * - 英文、数字：整词（小写），代码标识符另拆出各段（cache_hits → cache_hits、cache、hits；fooBar → foobar、foo、bar）；
 * - 单字：另出一份，带前缀 "1:"，只在二元组一个都对不上时兜底用。
 */
import { isWideCodePoint } from "../../../shared/text";

export function normalizeSearch(text: string): string {
  return text.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

// 保留 C++、C# 的后缀；普通加号仍是分隔符（Ctrl+S）。
const WORD = /[\p{L}\p{N}_.\-]+(?:\+\+|#)?/gu;

function isWide(char: string): boolean {
  return isWideCodePoint(char.codePointAt(0) ?? 0);
}

/** 拉丁词（含标识符）拆成小写的检索词。 */
function latinTerms(word: string, out: string[]): void {
  const trimmed = word.replace(/^[._\-]+|[._\-]+$/gu, "");
  if (trimmed.length === 0) return;
  const whole = trimmed.toLowerCase();
  out.push(whole);
  if (!/[._\-A-Z]/u.test(trimmed)) return;
  const parts = trimmed
    .replace(/([A-Z])([A-Z][a-z])/gu, "$1 $2")
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .split(/[._\-\s]+/u)
    .map((part) => part.toLowerCase())
    .filter((part) => part.length > 0 && part !== whole);
  if (parts.length === 0) return;
  // 下划线、连字符、驼峰和连写共享一个整词。只用各段会把不同的编号混到一起。
  const compact = parts.join("");
  if (compact !== whole && parts.length > 1) out.push(compact);
  for (const part of new Set(parts)) out.push(part);
}

export interface Tokens {
  /** 正常检索词（二元组、拉丁词），可重复（算词频）。 */
  readonly terms: string[];
  /** 单字（兜底用），可重复。 */
  readonly chars: string[];
}

export function tokenize(text: string): Tokens {
  const terms: string[] = [];
  const chars: string[] = [];
  const normalized = normalizeSearch(text);
  let run: string[] = [];
  const flushRun = (): void => {
    if (run.length === 1) terms.push(run[0] ?? "");
    for (let index = 0; index + 1 < run.length; index += 1) terms.push(`${run[index] ?? ""}${run[index + 1] ?? ""}`);
    for (const char of run) chars.push(`1:${char}`);
    run = [];
  };
  let latin = "";
  for (const char of normalized) {
    if (isWide(char)) {
      if (latin.length > 0) {
        for (const word of latin.match(WORD) ?? []) latinTerms(word, terms);
        latin = "";
      }
      // 全角标点不算字
      if (/[\p{L}\p{N}]/u.test(char)) run.push(char);
      else flushRun();
    } else {
      flushRun();
      latin += char;
    }
  }
  flushRun();
  for (const word of latin.match(WORD) ?? []) latinTerms(word, terms);
  return { terms, chars };
}

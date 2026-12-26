import { normalizeSearch, tokenize } from "./tokenize";

export type SearchMode = "hybrid" | "keyword" | "semantic";
export type QueryShape = "code" | "keywords" | "sentence";

/** 引号括住整句时，按规范化的原句查找。引号内部仍保留标点、空格和代码符号。 */
export function quotedText(query: string): string | null {
  const text = normalizeSearch(query);
  const match = /^(?:"(.+)"|“(.+)”)$/u.exec(text);
  return (match?.[1] ?? match?.[2])?.trim() || null;
}

export function wantsVectors(query: string, mode?: unknown): boolean {
  if (mode === "keyword" || quotedText(query) !== null) return false;
  return mode === "semantic" || !identifierParts(normalizeSearch(query));
}

// 结构化标识符只共用一段（例如错误码前缀）不代表同一项。允许连写或分隔符变化。
function identifierParts(text: string): string[] | undefined {
  if (!/^[a-zA-Z][\w.\-+/#]*$/u.test(text)) return undefined;
  if (/^[a-zA-Z](?:\+\+|#)\d*$/u.test(text)) return text.toLowerCase().match(/^[a-z](?:\+\+|#)|\d+/gu) ?? undefined;
  const parts = text.replace(/([A-Z])([A-Z][a-z])/gu, "$1 $2").replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .toLowerCase().split(/[._\-+/\s]+/u).filter(Boolean);
  return parts.length > 1 || /\d/u.test(text) ? parts : undefined;
}

export function queryShape(query: string): QueryShape {
  const text = normalizeSearch(query);
  const wide = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  if (wide <= 6 && text.length <= 60 &&
      /[A-Za-z][_.\-/]?\d|[a-z][A-Z]|[a-zA-Z][_.\-][a-zA-Z]|[a-zA-Z](?:\+\+|#)|[a-zA-Z]\/\d/u.test(text)) return "code";
  if (wide <= 6 && text.split(/[\s,，、]+/u).length <= 4) return "keywords";
  return "sentence";
}

const STOP = new Set(["怎么", "么办", "什么", "如何", "为什", "是不", "不是", "有没", "没有", "之前", "那个", "这个", "哪个", "哪些", "关于", "一下", "一个", "我们", "你们", "可以", "应该", "的话", "以前", "上次", "那次", "来着", "多少", "的是", "的那", "里的", "能否", "怎样", "时候", "为啥", "有没有"]);

export function searchQuery(query: string) {
  const quoted = quotedText(query);
  const text = quoted ?? normalizeSearch(query);
  const shape = queryShape(text);
  const { terms, chars } = tokenize(text);
  const all = [...new Set(terms)];
  const content = quoted ? all : all.filter(term => !STOP.has(term));
  return {
    shape, text: text.toLowerCase(), strict: quoted !== null,
    identifier: quoted ? undefined : identifierParts(text),
    terms: content.length ? content : all,
    chars: [...new Set(chars)],
  };
}
export type SearchQuery = ReturnType<typeof searchQuery>;

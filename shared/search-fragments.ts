/** 命中范围使用原文的 UTF-16 下标。前后端共用，显示时不把规范化后的文本冒充原文。 */
export interface SearchSpan {
  readonly start: number;
  readonly end: number;
  readonly term: string;
}

export function searchSpans(text: string, terms: readonly string[], firstOnly = false): SearchSpan[] {
  if (!text || !terms.length) return [];
  const folded = text.normalize("NFKC").toLowerCase();
  const spans: SearchSpan[] = [];
  // 全角英文等通常等长。只有连字、组合字符等长度改变时才建立下标映射。
  const offsets: number[] = [];
  if (folded.length !== text.length) {
    let index = 0;
    for (const cluster of text.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
      const value = cluster[0].normalize("NFKC").toLowerCase();
      for (let i = 0; i < value.length; i++) offsets.push(index);
      index += cluster[0].length;
    }
    offsets.push(text.length);
  }
  function add(at: number, end: number, term: string) {
    const start = offsets[at] ?? at;
    let after = end;
    while (after < offsets.length && offsets[after] === offsets[end - 1]) after++;
    spans.push({ start, end: offsets[after] ?? end, term });
  }
  const aliases = new Set<string>();
  for (const raw of terms.slice(0, 48)) {
    const term = raw.normalize("NFKC").toLowerCase();
    if (!term) continue;
    let at = folded.indexOf(term);
    if (at < 0 && /^[a-z][a-z0-9]{2,}$/u.test(term)) aliases.add(term);
    for (; at >= 0; at = folded.indexOf(term, at + term.length)) {
      add(at, at + term.length, term);
      if (firstOnly) return spans;
    }
  }
  // 连写也能定位到带分隔符的原文，例如 BT403 → BT-403。
  if (aliases.size) {
    for (const token of folded.matchAll(/[a-z0-9]+(?:[._-]+[a-z0-9]+)+/gu)) {
      const term = token[0].replace(/[._-]/gu, "");
      if (aliases.has(term)) {
        add(token.index!, token.index! + token[0].length, term);
        if (firstOnly) return spans;
      }
    }
  }
  return spans.sort((a, b) => a.start - b.start || b.end - a.end);
}

/** 邻接或重叠的二元组连成一处高亮。 */
export function highlights(text: string, terms: readonly string[]): Array<{ start: number; end: number }> {
  const merged: Array<{ start: number; end: number }> = [];
  for (const { start, end } of searchSpans(text, terms)) {
    const last = merged[merged.length - 1];
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else merged.push({ start, end });
  }
  return merged;
}

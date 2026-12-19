/**
 * 文字处理：规则总表 2.4–2.7 的字面实现（前端、后端都只准用这里的函数，实现方案第 7 节）。
 *
 * 约定：
 * - 计数一律按 Unicode 字符（码点），不用字符串的 length；
 * - 字宽、切句、规范化照 2.4 的字面定义；
 * - 引文核验、机械抽取、指纹照 2.5–2.7；
 * - 词表旁边注明出处；词表是汉语和英语本身的事实，发现漏了补词，不改规则。
 *
 * 本文件不依赖 Bun 专有的东西，浏览器里也能用；只有指纹用到 SHA-256
 * （实现方案第 2 节：哈希用 Bun.CryptoHasher），因此指纹部分在浏览器里
 * 需要调用方换成 Web Crypto，其余函数不受影响。
 */

// ---------------------------------------------------------------------------
// 2.4 计数与字宽
// ---------------------------------------------------------------------------

/** 按 Unicode 字符（码点）计数。生僻字、emoji 在 JS 里占两个 length，这里都算 1 个字符。 */
export function charCount(text: string): number {
  return Array.from(text).length;
}

/**
 * 算 1 字宽的码点区块：汉字（含各扩展区）和全角符号。
 * 「其余字符算 0.5」——emoji、组合符号、ZWJ、变体选择符都按码点各 0.5 算。
 */
const WIDE_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x2e80, 0x2eff], // CJK 部首补充
  [0x2f00, 0x2fdf], // 康熙部首
  [0x3000, 0x303f], // CJK 符号和标点（、。「」〇　等）
  [0x3400, 0x4dbf], // 汉字扩展 A
  [0x4e00, 0x9fff], // 汉字基本区
  [0xf900, 0xfaff], // 汉字兼容表意文字
  [0xfe30, 0xfe4f], // CJK 兼容形式（竖排标点等）
  [0xff00, 0xffef], // 全角形式（全角字母、标点）
  [0x20000, 0x2fa1f], // 汉字扩展 B–F 与兼容补充
  [0x30000, 0x323af], // 汉字扩展 G–I
];

/** 这个码点算不算 1 字宽（汉字或全角符号）。 */
export function isWideCodePoint(codePoint: number): boolean {
  for (const [start, end] of WIDE_RANGES) {
    if (codePoint >= start && codePoint <= end) return true;
  }
  return false;
}

/** 单个字符的字宽：汉字和全角符号 1，其余 0.5。 */
export function charWidth(char: string): number {
  const codePoint = char.codePointAt(0);
  return codePoint !== undefined && isWideCodePoint(codePoint) ? 1 : 0.5;
}

/** 一段文字的字宽：逐字符累加后向上取整（规则总表 2.4）。 */
export function textWidth(text: string): number {
  let sum = 0;
  for (const char of text) {
    sum += charWidth(char);
  }
  return Math.ceil(sum);
}

// ---------------------------------------------------------------------------
// 2.4 句子、一句话、规范化文字
// ---------------------------------------------------------------------------

/** 句末标点：按 `。！？；!?;` 和换行切分（规则总表 2.4）。 */
const SENTENCE_END_PUNCTUATION = new Set(["。", "！", "？", "；", "!", "?", ";"]);
const SENTENCE_END_PATTERN = /[。！？；!?;\n]/u;

/** 切句：按句末标点和换行切分，去掉首尾空白后非空的部分（规则总表 2.4）。 */
export function splitSentences(text: string): string[] {
  return text
    .split(SENTENCE_END_PATTERN)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
}

/** 切句并给出每句在原文里的位置（UTF-16 下标，与 findQuote 的 originalStart/End 一致）；切法同 splitSentences。 */
export function sentenceSpans(text: string): Array<{ text: string; start: number; end: number }> {
  const spans: Array<{ text: string; start: number; end: number }> = [];
  const pattern = new RegExp(SENTENCE_END_PATTERN.source, "gu");
  let from = 0;
  const push = (start: number, end: number): void => {
    const raw = text.slice(start, end);
    const trimmed = raw.trim();
    if (trimmed.length === 0) return;
    const lead = raw.length - raw.trimStart().length;
    spans.push({ text: trimmed, start: start + lead, end: start + lead + trimmed.length });
  };
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    push(from, index);
    from = index + match[0].length;
  }
  push(from, text.length);
  return spans;
}

/**
 * 是不是“一句话”：去掉首尾空白后，句末标点只出现在最后一个字符或不出现（规则总表 2.4）。
 * 空串按“不出现句末标点”算一句话；是否允许为空由 C1 另行检查。
 */
export function isOneSentence(text: string): boolean {
  const chars = Array.from(text.trim());
  const lastIndex = chars.length - 1;
  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index];
    if (char !== undefined && SENTENCE_END_PUNCTUATION.has(char) && index !== lastIndex) {
      return false;
    }
  }
  return true;
}

/**
 * 规范化文字：连续空白合并成一个空格，去掉首尾空白；其余不变
 * （全角半角、大小写都保留，不做“差不多就行”的归一，规则总表 2.4）。
 *
 * 注意：引文的原文位置换算（findQuote 里的 originalRange）依赖“这里只动空白”。
 * 要加别的变换（全角转半角、改大小写……），得同时改那里的换算；text-quote.test.ts 有随机测试会报出来。
 */
export function normalizeText(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

// ---------------------------------------------------------------------------
// 2.5 引文
// ---------------------------------------------------------------------------

export interface QuoteFound {
  readonly kind: "found";
  /** 在规范化原文里的起止（码元下标，左闭右开）。 */
  readonly start: number;
  readonly end: number;
  /** 在原文里的起止（码元下标，左闭右开），前端“出处”高亮用。 */
  readonly originalStart: number;
  readonly originalEnd: number;
}

export interface QuoteAmbiguous {
  readonly kind: "ambiguous";
  /** 在规范化原文里找到的处数。 */
  readonly count: number;
}

export interface QuoteNotFound {
  readonly kind: "not_found";
  /** 原文里与引文重合字最多的一句（已去首尾空白；原文没有句子时为空串）。 */
  readonly nearestSentence: string;
  /** 那一句与引文的重合字数（最长公共子序列长度，按码点）。 */
  readonly overlap: number;
}

export type QuoteSearchResult = QuoteFound | QuoteAmbiguous | QuoteNotFound;

/**
 * 只在唯一命中后定位两个边界，不给整份原文的每个字建立位置表。引文首尾没有空白。
 * 前提：normalizeText 只把连续空白合成一个空格、去掉首尾空白，其余字原样保留。
 * 所以规范化文本就是原文里的“非空白片段”用单个空格连起来，按片段往回数就能换算出原文位置。
 */
function originalRange(source: string, start: number, end: number): Pick<QuoteFound, "originalStart" | "originalEnd"> {
  let normalized = 0;
  let originalStart = 0;
  for (const match of source.matchAll(/\S+/gu)) {
    if (normalized > 0) normalized += 1; // 两段非空白文字之间的空白规范化成一个空格
    const next = normalized + match[0].length;
    if (start >= normalized && start < next) originalStart = match.index + start - normalized;
    if (end > normalized && end <= next) {
      let originalEnd = match.index + end - normalized;
      // 与原有位置表一致：即使引文截在代理对中间，终点也包含这个完整码点。
      const last = source.charCodeAt(originalEnd - 1);
      const following = source.charCodeAt(originalEnd);
      if (last >= 0xd800 && last <= 0xdbff && following >= 0xdc00 && following <= 0xdfff) originalEnd += 1;
      return { originalStart, originalEnd };
    }
    normalized = next;
  }
  throw new Error("引文的规范化位置无法映射回原文");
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
export function findQuote(source: string, quote: string): QuoteSearchResult {
  const normalizedQuote = normalizeText(quote);
  if (normalizedQuote.length === 0) {
    return { kind: "not_found", nearestSentence: "", overlap: 0 };
  }
  const normalized = normalizeText(source);
  let count = 0;
  let only = -1;
  let from = 0;
  while (from <= normalized.length) {
    const found = normalized.indexOf(normalizedQuote, from);
    if (found < 0) break;
    count += 1;
    only = found;
    from = found + 1;
  }

  if (count === 1) {
    const end = only + normalizedQuote.length;
    return {
      kind: "found",
      start: only,
      end,
      ...originalRange(source, only, end),
    };
  }
  if (count > 1) {
    return { kind: "ambiguous", count };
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

// ---------------------------------------------------------------------------
// 2.6 机械抽取
// ---------------------------------------------------------------------------

/** 否定词（规则总表 2.6 原文，逐字）。 */
export const NEGATION_WORDS = [
  "不",
  "没",
  "无",
  "非",
  "未",
  "别",
  "勿",
  "莫",
  "否",
  "毋",
  "并非",
  "绝非",
  "毫无",
  "从未",
  "未曾",
  "no",
  "not",
  "never",
  "none",
  "without",
  "cannot",
  "n't",
] as const;

/** 条件词（规则总表 2.6 原文，逐字）。 */
export const CONDITION_WORDS = [
  "如果",
  "若",
  "假如",
  "要是",
  "当",
  "只要",
  "只有",
  "除非",
  "否则",
  "一旦",
  "仅",
  "只",
  "至少",
  "至多",
  "最多",
  "最少",
  "不超过",
  "不少于",
  "以上",
  "以下",
  "以内",
  "超过",
  "低于",
  "高于",
  "前提",
  "条件",
  "if",
  "unless",
  "only",
  "when",
  "at least",
  "at most",
] as const;

/** 模糊词（规则总表 2.6 原文，逐字）。 */
export const VAGUE_WORDS = [
  "已优化",
  "优化了",
  "效果良好",
  "效果不错",
  "较好",
  "更好",
  "显著",
  "明显",
  "大幅",
  "提升",
  "改善",
  "基本",
  "大致",
  "有效",
  "稳定",
  "合理",
  "适当",
  "一些",
  "若干",
  "很多",
  "较少",
] as const;

/** 数字后接的单位：数字后面紧跟的第一个汉字，或紧跟（可隔一个空格）的英文单词。 */
export interface NumberToken {
  /** 原文里匹配到的文字。 */
  readonly text: string;
  /** 阿拉伯数字形式（中文数字已换算，unicode 负号改成 `-`）。 */
  readonly value: string;
  /** 单位：紧跟的第一个汉字或英文单词；没有就是 null。 */
  readonly unit: string | null;
}

const NUMBER_FRACTION_PATTERN = /^[-+−]?\d+(?:[.,]\d+)*\s*\/\s*\d+(?:[.,]\d+)*(?:%|‰)?/;
const NUMBER_POWER_PATTERN = /^[-+−]?\d+(?:[.,]\d+)*\s*\^\s*[-+−]?\d+(?:[.,]\d+)*/;
const NUMBER_PATTERN = /^[-+−]?\d+(?:[.,]\d+)*(?:%|‰)?/;
const CHINESE_NUMERAL_PATTERN = /^[零一二三四五六七八九十百千万亿两]+/u;
/** 以字母开头的英文术语、代码标识符（同 TERM_PATTERN）：里面的数字是名字的一部分，不算数字。 */
const TERM_AT_START_PATTERN = /^[A-Za-z_][A-Za-z0-9_.\-/]*/;
/**
 * 例外：整个写法正好是“一个字母 + 数字”（Q3、V1、x2、H100），数字本身就是信息（第几季度、第几版、几倍），照样算数字。
 * 字母更多或带下划线、点的（HY2、IPv6、v2rayNG、x86_64）才当名字。
 */
const LETTER_NUMBER_PATTERN = /^[A-Za-z](\d+(?:\.\d+)?)$/;

/**
 * 含中文数字、但不表示数量的固定词（规则总表 2.6）。这些词里的数字字不算数字，
 * 否则“统一、一致、一些”这类改写都会被当成数字变了。表是汉语本身的事实，漏了就补词。
 */
export const NON_NUMERAL_WORDS = [
  "统一", "一致", "一些", "一般", "一直", "一起", "一定", "一切", "唯一", "同一", "一样", "一下", "一点",
  "一边", "一旦", "一面", "一再", "一律", "一向", "一度", "一同", "一贯", "一味", "一齐", "一概", "一并",
  "一旁", "一来", "一时", "一番", "一阵", "一体", "一心", "一方面", "进一步", "万一", "千万", "万分",
  "一一", "之一", "不一", "专一", "单一", "纯一", "划一", "整一", "一手", "一口气", "一模一样",
] as const;

/** 从 index 起，若落在某个“不表示数量的固定词”里，返回从 index 到这个词结尾的长度；否则 0。 */
export function nonNumeralWordAt(text: string, index: number): number {
  let skip = 0;
  for (const word of NON_NUMERAL_WORDS) {
    // 词可能从 index 之前开始（例如“统一”里的“一”）
    for (let start = Math.max(0, index - word.length + 1); start <= index; start += 1) {
      if (text.startsWith(word, start) && start + word.length > index) skip = Math.max(skip, start + word.length - index);
    }
  }
  return skip;
}
const CHINESE_DIGITS: ReadonlyMap<string, number> = new Map([
  ["零", 0],
  ["一", 1],
  ["二", 2],
  ["两", 2],
  ["三", 3],
  ["四", 4],
  ["五", 5],
  ["六", 6],
  ["七", 7],
  ["八", 8],
  ["九", 9],
]);
const CHINESE_UNITS: ReadonlyMap<string, number> = new Map([
  ["十", 10],
  ["百", 100],
  ["千", 1000],
]);

/** 汉字（表意文字）的码点区块——只用于取“数字后面紧跟的第一个汉字”作单位。 */
const HAN_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xf900, 0xfaff],
  [0x20000, 0x2fa1f],
  [0x30000, 0x323af],
];

function isHanCodePoint(codePoint: number): boolean {
  for (const [start, end] of HAN_RANGES) {
    if (codePoint >= start && codePoint <= end) return true;
  }
  return false;
}

/**
 * 中文数字连续出现时换算成阿拉伯数字（规则总表 2.6）：
 * “两千零五” → 2005，“十” → 10，“二零二五” → 2025，“一万零一” → 10001。
 * 解析不了（理论上不会有，字符集已限定）返回 null。
 */
export function chineseNumeralToNumber(text: string): number | null {
  if (text.length === 0) return null;
  let total = 0;
  let section = 0;
  let number = 0;
  let lastWasDigit = false;
  for (const char of text) {
    const digit = CHINESE_DIGITS.get(char);
    if (digit !== undefined) {
      number = lastWasDigit ? number * 10 + digit : digit;
      lastWasDigit = true;
      continue;
    }
    const unit = CHINESE_UNITS.get(char);
    if (unit !== undefined) {
      section += (number === 0 ? 1 : number) * unit;
      number = 0;
      lastWasDigit = false;
      continue;
    }
    if (char === "万") {
      section += number;
      total += section * 10000;
      section = 0;
      number = 0;
      lastWasDigit = false;
      continue;
    }
    if (char === "亿") {
      section += number;
      total = (total + section) * 1_0000_0000;
      section = 0;
      number = 0;
      lastWasDigit = false;
      continue;
    }
    return null;
  }
  if (!Number.isSafeInteger(total + section + number)) return null;
  return total + section + number;
}

/**
 * 数字后接单位：数字后面紧跟的第一个汉字，或紧跟（可隔一个空格）的英文单词。
 * 单位不越过句末标点，也不吞掉下一个数字。
 */
function readUnitAfter(text: string, from: number): string | null {
  let index = from;
  while (index < text.length) {
    const codePoint = text.codePointAt(index);
    if (codePoint === undefined) break;
    const char = String.fromCodePoint(codePoint);
    if (!/\s/u.test(char)) break;
    index += char.length;
  }
  const codePoint = text.codePointAt(index);
  if (codePoint === undefined) return null;
  if (isHanCodePoint(codePoint)) {
    return String.fromCodePoint(codePoint);
  }
  const word = /^[A-Za-z]+/.exec(text.slice(index));
  return word?.[0] ?? null;
}

/**
 * 抽取数字（阿拉伯数字、分数、幂、中文数字），每个数字连同它后面的单位成为一项（规则总表 2.6）。
 * 英文术语、代码标识符整个跳过：HY2、v2rayNG、IPv6 里的数字是名字，不是数量；
 * 只有“一个字母 + 数字”（Q3、V1）例外，数字照样算。
 */
export function extractNumbers(text: string): NumberToken[] {
  const tokens: NumberToken[] = [];
  let index = 0;
  while (index < text.length) {
    const rest = text.slice(index);
    const term = TERM_AT_START_PATTERN.exec(rest);
    if (term !== null) {
      const digits = LETTER_NUMBER_PATTERN.exec(term[0])?.[1];
      if (digits !== undefined) tokens.push({ text: digits, value: digits, unit: readUnitAfter(text, index + term[0].length) });
      index += term[0].length;
      continue;
    }
    let match = NUMBER_FRACTION_PATTERN.exec(rest);
    if (match === null) match = NUMBER_POWER_PATTERN.exec(rest);
    if (match === null) match = NUMBER_PATTERN.exec(rest);

    if (match !== null) {
      const raw = match[0];
      const value = raw.replace(/−/gu, "-");
      tokens.push({ text: raw, value, unit: readUnitAfter(text, index + raw.length) });
      index += raw.length;
      continue;
    }

    const skip = nonNumeralWordAt(text, index);
    if (skip > 0 && CHINESE_NUMERAL_PATTERN.test(rest)) {
      index += skip;
      continue;
    }
    const chinese = CHINESE_NUMERAL_PATTERN.exec(rest);
    if (chinese !== null) {
      const raw = chinese[0];
      const value = chineseNumeralToNumber(raw);
      tokens.push({
        text: raw,
        value: value === null ? raw : String(value),
        unit: readUnitAfter(text, index + raw.length),
      });
      index += raw.length;
      continue;
    }

    const codePoint = text.codePointAt(index);
    index += codePoint === undefined ? 1 : String.fromCodePoint(codePoint).length;
  }
  return tokens;
}

/** 数字项的判重键（值 + 单位），多重集合比较用。 */
export function numberKey(token: NumberToken): string {
  return `${token.value}\u0000${token.unit ?? ""}`;
}

/** 数字的多重集合：键是 numberKey，值出现次数。 */
export function countNumbers(text: string): Map<string, number> {
  return countItems(extractNumbers(text).map(numberKey));
}

/** 英文术语、代码标识符（规则总表 2.6）：`[A-Za-z_][A-Za-z0-9_.\-/]*`，区分大小写。 */
const TERM_PATTERN = /[A-Za-z_][A-Za-z0-9_.\-/]*/g;

export function extractTerms(text: string): string[] {
  const terms: string[] = [];
  for (const match of text.matchAll(TERM_PATTERN)) {
    const term = match[0];
    if (term !== undefined) terms.push(term);
  }
  return terms;
}

/** 术语的多重集合。 */
export function countTerms(text: string): Map<string, number> {
  return countItems(extractTerms(text));
}

/** 大写缩写（规则总表 2.6）：`\b[A-Z][A-Z0-9]+\b`，至少两个字符。 */
const ABBREVIATION_PATTERN = /\b[A-Z][A-Z0-9]+\b/g;

export function extractAbbreviations(text: string): string[] {
  const abbreviations: string[] = [];
  for (const match of text.matchAll(ABBREVIATION_PATTERN)) {
    const abbreviation = match[0];
    if (abbreviation !== undefined) abbreviations.push(abbreviation);
  }
  return abbreviations;
}

/** 缩写的多重集合。 */
export function countAbbreviations(text: string): Map<string, number> {
  return countItems(extractAbbreviations(text));
}

/**
 * 词表匹配：每个词独立数出现次数（不重叠），同一段文字里嵌着的词各算各的
 * （规则总表 2.6：“比较时每一类都当作多重集合，同一个词出现几次就算几次”）。
 */
export function countWordList(
  text: string,
  words: readonly string[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const word of new Set(words)) {
    let count = 0;
    let from = 0;
    while (word.length > 0) {
      const found = text.indexOf(word, from);
      if (found < 0) break;
      count += 1;
      from = found + word.length;
    }
    if (count > 0) counts.set(word, count);
  }
  return counts;
}

export function countNegations(text: string): Map<string, number> {
  return countWordList(text, NEGATION_WORDS);
}

export function countConditions(text: string): Map<string, number> {
  return countWordList(text, CONDITION_WORDS);
}

export function countVagueWords(text: string): Map<string, number> {
  return countWordList(text, VAGUE_WORDS);
}

/** 把一个序列数成多重集合。 */
function countItems(items: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  return counts;
}

// ---------------------------------------------------------------------------
// 2.7 指纹
// ---------------------------------------------------------------------------

/**
 * 请求指纹：请求内容按固定键序序列化后的哈希，用于幂等（规则总表 2.7）。
 * 固定键序 = 对象键递归排序；数组保持原顺序。
 */
export function requestFingerprint(request: unknown): string {
  return sha256Hex(canonicalJson(request));
}

/**
 * 改动指纹：（目标记录，哪一处，规范化后的新值）的哈希，用于判重（规则总表 2.7）。
 * 新值先规范化，所以只有空白差别的两次改动指纹相同。
 */
export function changeFingerprint(targetRecordId: string, aspect: string, newValue: string): string {
  return sha256Hex(canonicalJson([targetRecordId, aspect, normalizeText(newValue)]));
}

/** 键序固定的 JSON：对象键排序，数组保持顺序。 */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const fields = keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
  return `{${fields.join(",")}}`;
}

function sha256Hex(input: string): string {
  return new Bun.CryptoHasher("sha256").update(input, "utf8").digest("hex");
}

// ---------------------------------------------------------------------------
// C11 链接、C13 缩写的解释、检索用的字符二元组
// ---------------------------------------------------------------------------

/** C11 的链接：`[[记录编号]]`。 */
export function recordLinks(text: string): Set<string> {
  const links = new Set<string>();
  for (const match of text.matchAll(/\[\[([^[\]\s]+)\]\]/gu)) {
    const id = match[1];
    if (id !== undefined) links.add(id);
  }
  return links;
}

const STANDALONE_ABBREVIATION = /(?<![A-Za-z0-9_])[A-Z][A-Z0-9]+(?![A-Za-z0-9_])/gu;

/** 文字里的大写缩写（2.6）。`[[记录编号]]` 是链接不是缩写，先去掉；前后紧挨字母数字的不算独立的词。 */
export function abbreviationsIn(text: string): string[] {
  return [...text.replace(/\[\[[^[\]\s]+\]\]/gu, " ").matchAll(STANDALONE_ABBREVIATION)].map((match) => match[0]);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** C13：文字里有没有某一句把缩写紧跟括号解释过。 */
export function explainedIn(text: string, abbreviation: string): boolean {
  const pattern = new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(abbreviation)}\\s*[（(]`, "u");
  return splitSentences(text).some((sentence) => pattern.test(sentence));
}

/** 一段文字解释过的全部缩写。 */
export function explainedAbbreviations(text: string): string[] {
  return [...new Set(abbreviationsIn(text))].filter((abbreviation) => explainedIn(text, abbreviation));
}

/** 检索用：规范化后的字符二元组集合（R11、P1）。只有一个字时用这个字本身。 */
export function bigrams(text: string): Set<string> {
  const grams = new Set<string>();
  forEachBigram(text, gram => grams.add(gram));
  return grams;
}

/** 按码点枚举，可重复。规范化只折叠空白，最终会被剔除，直接跳过即可。 */
export function forEachBigram(text: string, emit: (gram: string) => void): void {
  let previous = "";
  let emitted = false;
  for (const char of text) {
    if (!char.trim()) continue;
    if (previous) {
      emit(previous + char);
      emitted = true;
    }
    previous = char;
  }
  if (!emitted && previous) emit(previous);
}

// ---------------------------------------------------------------------------
// 卡片：正文小节、进展索引（按层取内容，E10、C15）
// ---------------------------------------------------------------------------

export interface DetailSection {
  /** 小标题：Markdown 标题、段首“××：”的标签，或第一句（太长截断）。 */
  readonly head: string;
  readonly text: string;
}

/** 段首标签最长几个字（“代理独立：”“网络与防滥用：”这一类）。 */
const SECTION_LABEL_MAX = 16;
/** 没有标签时，用第一句当小标题，最多显示几个字。 */
const SECTION_HEAD_MAX = 24;

function sectionHead(text: string): string {
  const label = /^([^：:\n。！？；!?;]{1,16})[：:]/u.exec(text)?.[1]?.trim();
  if (label !== undefined && charCount(label) <= SECTION_LABEL_MAX) return label;
  const first = Array.from(splitSentences(text)[0] ?? text);
  return first.length <= SECTION_HEAD_MAX ? first.join("") : `${first.slice(0, SECTION_HEAD_MAX).join("")}…`;
}

/** 正文按段切成小节：空行分段，Markdown 标题另起一节。读卡片时按小节取，检索命中也落到小节上。 */
export function detailSections(detail: string): DetailSection[] {
  const sections: DetailSection[] = [];
  for (const block of detail.split(/\n\s*\n|\n(?=#{1,6}\s)/u)) {
    const trimmed = block.trim();
    if (trimmed.length === 0) continue;
    const heading = /^#{1,6}\s+(.+)\n?([\s\S]*)$/u.exec(trimmed);
    if (heading !== null) {
      const body = (heading[2] ?? "").trim();
      sections.push({ head: (heading[1] ?? "").trim(), text: body.length > 0 ? body : (heading[1] ?? "").trim() });
    } else {
      sections.push({ head: sectionHead(trimmed), text: trimmed });
    }
  }
  return sections;
}

export type ProgressKind = "现状" | "下一步" | "未决";
export const PROGRESS_KINDS: readonly ProgressKind[] = ["现状", "下一步", "未决"];

export interface ProgressLine {
  readonly kind: ProgressKind;
  readonly text: string;
  readonly links: string[];
}

const PROGRESS_LINE = /^\s*(?:[-*•]\s*)?(现状|下一步|未决)[：:]\s*(\S.*)$/u;

/** 进展索引：每行“现状：……[[r12]]”“下一步：……”“未决：……”。有一行不合格式就返回 null（旧的整段写法）。 */
export function parseProgress(progress: string): ProgressLine[] | null {
  const lines = progress.split("\n").filter((line) => line.trim().length > 0);
  if (lines.length === 0) return null;
  const parsed: ProgressLine[] = [];
  for (const line of lines) {
    const match = PROGRESS_LINE.exec(line);
    if (match === null) return null;
    const text = (match[2] ?? "").trim();
    parsed.push({ kind: match[1] as ProgressKind, text, links: [...recordLinks(text)] });
  }
  return parsed;
}

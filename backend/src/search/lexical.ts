/**
 * 字面检索：每个单位一份 BM25（看词有多稀有、出现几次、单位有多长），各层分开算平均长度。
 * 增量维护：实体变了只替换它的单位。
 */
import { tokenize } from "./tokenize";
import type { Layer, Unit } from "./units";

const K1 = 1.2;
const B = 0.75;

export class LexicalIndex {
  private readonly postings = new Map<string, Map<number, number>>();
  private latinWords: string[] | undefined;
  /** 单位序号 → 单位；空洞太多时整体压紧，保持存活单位的先后顺序。 */
  readonly units: Array<Unit | undefined> = [];
  private readonly lengths: number[] = [];
  private readonly unitTerms: Array<string[] | undefined> = [];
  private readonly layerTotals = new Map<Layer, { count: number; length: number }>();
  private live = 0;

  add(unit: Unit): number {
    const ordinal = this.units.push(unit) - 1;
    const { terms, chars } = tokenize(unit.text);
    const counts = new Map<string, number>();
    for (const term of [...terms, ...chars]) counts.set(term, (counts.get(term) ?? 0) + 1);
    for (const [term, tf] of counts) {
      let list = this.postings.get(term);
      if (list === undefined) {
        this.postings.set(term, (list = new Map()));
        if (/^[a-z]/u.test(term)) this.latinWords = undefined;
      }
      list.set(ordinal, tf);
    }
    this.unitTerms[ordinal] = [...counts.keys()];
    this.lengths[ordinal] = Math.max(1, terms.length);
    const total = this.layerTotals.get(unit.layer) ?? { count: 0, length: 0 };
    this.layerTotals.set(unit.layer, { count: total.count + 1, length: total.length + (this.lengths[ordinal] ?? 1) });
    this.live += 1;
    return ordinal;
  }

  remove(ordinal: number): void {
    const unit = this.units[ordinal];
    if (unit === undefined) return;
    for (const term of this.unitTerms[ordinal] ?? []) {
      const list = this.postings.get(term);
      list?.delete(ordinal);
      if (list?.size === 0) {
        this.postings.delete(term);
        if (/^[a-z]/u.test(term)) this.latinWords = undefined;
      }
    }
    const total = this.layerTotals.get(unit.layer);
    if (total !== undefined) this.layerTotals.set(unit.layer, { count: total.count - 1, length: total.length - (this.lengths[ordinal] ?? 1) });
    this.units[ordinal] = undefined;
    this.unitTerms[ordinal] = undefined;
    this.live -= 1;
  }

  get size(): number {
    return this.live;
  }

  /** 只搬序号，不重新切词或算分。返回旧序号到新序号，让实体索引一起更新。 */
  compact(): Map<number, number> | null {
    if (this.units.length <= Math.max(1024, this.live * 2)) return null;
    const ordinals = new Map<number, number>();
    for (let old = 0, next = 0; old < this.units.length; old += 1) {
      const unit = this.units[old];
      if (unit === undefined) continue;
      ordinals.set(old, next);
      this.units[next] = unit;
      this.lengths[next] = this.lengths[old] ?? 1;
      this.unitTerms[next] = this.unitTerms[old];
      next += 1;
    }
    this.units.length = this.live;
    this.lengths.length = this.live;
    this.unitTerms.length = this.live;
    for (const [term, list] of this.postings) {
      this.postings.set(term, new Map([...list].map(([ordinal, tf]) => [ordinals.get(ordinal)!, tf])));
    }
    return ordinals;
  }

  /** 一个词有多稀有：ln(1 + (N − df + 0.5)/(df + 0.5))。 */
  idf(term: string): number {
    const df = this.postings.get(term)?.size ?? 0;
    return Math.log(1 + (this.live - df + 0.5) / (df + 0.5));
  }

  df(term: string): number {
    return this.postings.get(term)?.size ?? 0;
  }

  /** 仅对尚未命中的英文词做前缀补全，过宽就放弃，避免把编号和短缩写扩成一大片。 */
  completions(prefix: string): string[] {
    if (!/^[a-z]{3,}$/u.test(prefix)) return [];
    const words = this.latinWords ??= [...this.postings.keys()].filter(term => /^[a-z]/u.test(term)).sort();
    let lo = 0, hi = words.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (words[mid]! < prefix) lo = mid + 1;
      else hi = mid;
    }
    const result: string[] = [];
    for (let i = lo; i < words.length && words[i]!.startsWith(prefix); i++) {
      if (result.length === 24) return [];
      result.push(words[i]!);
    }
    return result;
  }

  /**
   * 给查询词打分：返回 单位序号 → { BM25 分, 命中了哪些查询词 }。
   * terms 去重后传入。
   */
  score(terms: readonly string[]): Map<number, { score: number; matched: Set<string> }> {
    const averages = new Map<Layer, number>();
    for (const [layer, total] of this.layerTotals) {
      averages.set(layer, total.count === 0 ? 1 : total.length / total.count);
    }
    const result = new Map<number, { score: number; matched: Set<string> }>();
    for (const term of terms) {
      const list = this.postings.get(term);
      if (list === undefined) continue;
      const idf = this.idf(term);
      for (const [ordinal, tf] of list) {
        const unit = this.units[ordinal];
        if (unit === undefined) continue;
        const average = averages.get(unit.layer) ?? 1;
        const length = this.lengths[ordinal] ?? 1;
        const part = (idf * tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * length) / average));
        let entry = result.get(ordinal);
        if (entry === undefined) result.set(ordinal, (entry = { score: 0, matched: new Set() }));
        entry.score += part;
        entry.matched.add(term);
      }
    }
    return result;
  }
}

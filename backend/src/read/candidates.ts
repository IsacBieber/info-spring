/**
 * 候选挂载位置（待解算法问题 P1 的结论）。
 *
 * 1. 字符倒排索引只索引记录本身（search_index，写入事务里增量维护），不复制子树文字。
 * 2. 查询：查询文字的字符二元组，按 idf（log(1 + N / df)）给分，取自身相似度最高的约 128 条有效记录。
 * 3. 把这些记录和它们的祖先都当作候选父节点，重排：
 *      score(u) = 自身 · sim(u) + 子 · max(sim(u 的子记录)) + 后代 · Σ sim(更远后代) / 2^(距离 − 1)
 *    直觉：适合当父节点的，不只自己像，它的子记录（将来的兄弟）也像。
 * 4. 被取代的记录不当候选；取前 5。
 * 权重从设置读（T-42 用创建历史拟合），没有就用初值。
 */
import type { Store } from "../store/store";
import { normalizeText } from "../../../shared/text";

export interface CandidateWeights {
  readonly self: number;
  readonly child: number;
  readonly descendants: number;
}

export const DEFAULT_WEIGHTS: CandidateWeights = { self: 1, child: 0.8, descendants: 0.5 };
const TOP_HITS = 128;
const TOP_CANDIDATES = 5;

export function candidateWeights(store: Store): CandidateWeights {
  const row = store.db.query("SELECT value FROM kv WHERE key = ?").get("settings.candidate_weights") as { value: string } | null;
  if (row === null) return DEFAULT_WEIGHTS;
  try {
    const parsed = JSON.parse(row.value) as Partial<Record<keyof CandidateWeights, unknown>>;
    const pick = (key: keyof CandidateWeights): number => (typeof parsed[key] === "number" ? (parsed[key] as number) : DEFAULT_WEIGHTS[key]);
    return { self: pick("self"), child: pick("child"), descendants: pick("descendants") };
  } catch {
    return DEFAULT_WEIGHTS;
  }
}

/** 查询用的字符二元组；只有一个字时用单字（短查询）。 */
export function queryGrams(text: string): string[] {
  const chars = Array.from(normalizeText(text)).filter((char) => char.trim().length > 0);
  const grams = new Set<string>();
  for (let index = 0; index + 1 < chars.length; index += 1) grams.add(`${chars[index] ?? ""}${chars[index + 1] ?? ""}`);
  if (grams.size === 0) for (const char of chars) grams.add(char);
  return [...grams];
}

/** 自身相似度：按 idf 加权的共有二元组之和。只算有效记录；exclude 里的不算（留一法用）。 */
export function similarities(store: Store, text: string, exclude: ReadonlySet<string> = new Set()): Map<string, number> {
  const grams = queryGrams(text);
  const scores = new Map<string, number>();
  if (grams.length === 0) return scores;
  const total = Number((store.db.query("SELECT COUNT(*) AS n FROM d_p6_valid WHERE valid = 1").get() as { n: number }).n) || 1;
  const placeholders = grams.map(() => "?").join(", ");
  const df = new Map(
    (store.db.query(`SELECT gram, COUNT(*) AS df FROM search_index WHERE doc_kind = 'record' AND gram IN (${placeholders}) GROUP BY gram`).all(...grams) as Array<{ gram: string; df: number }>).map((row) => [row.gram, row.df]),
  );
  const rows = store.db
    .query(
      `SELECT s.gram AS gram, s.doc_id AS doc_id FROM search_index s JOIN d_p6_valid v ON v.record_id = s.doc_id AND v.valid = 1 ` +
        `WHERE s.doc_kind = 'record' AND s.gram IN (${placeholders})`,
    )
    .all(...grams) as Array<{ gram: string; doc_id: string }>;
  for (const row of rows) {
    if (exclude.has(row.doc_id)) continue;
    const idf = Math.log(1 + total / (df.get(row.gram) ?? total));
    scores.set(row.doc_id, (scores.get(row.doc_id) ?? 0) + idf);
  }
  return scores;
}

export interface RankedCandidate {
  readonly record_id: string;
  readonly score: number;
}

/** P1：候选父节点前 5（含分数）。 */
export function rankCandidates(store: Store, text: string, weights: CandidateWeights = candidateWeights(store), exclude: ReadonlySet<string> = new Set()): RankedCandidate[] {
  const sims = similarities(store, text, exclude);
  const top = [...sims.entries()].sort((left, right) => right[1] - left[1] || (left[0] < right[0] ? -1 : 1)).slice(0, TOP_HITS);
  const parentQuery = store.db.query("SELECT parent_id FROM d_p1_records WHERE record_id = ?");
  const parents = new Map<string, string | null>();
  const parentOf = (id: string): string | null => {
    if (!parents.has(id)) {
      const row = parentQuery.get(id) as { parent_id: string | null } | null;
      parents.set(id, row?.parent_id ?? null);
    }
    return parents.get(id) ?? null;
  };
  const self = new Map<string, number>();
  const bestChild = new Map<string, number>();
  const farther = new Map<string, number>();
  for (const [id, sim] of top) {
    self.set(id, sim);
    let distance = 1;
    const seen = new Set<string>([id]);
    for (let ancestor = parentOf(id); ancestor !== null && !seen.has(ancestor); ancestor = parentOf(ancestor)) {
      seen.add(ancestor);
      if (distance === 1) bestChild.set(ancestor, Math.max(bestChild.get(ancestor) ?? 0, sim));
      else farther.set(ancestor, (farther.get(ancestor) ?? 0) + sim / 2 ** (distance - 1));
      distance += 1;
    }
  }
  const validQuery = store.db.query("SELECT valid FROM d_p6_valid WHERE record_id = ?");
  const candidates = new Set([...self.keys(), ...bestChild.keys(), ...farther.keys()]);
  const ranked: RankedCandidate[] = [];
  for (const id of candidates) {
    if (exclude.has(id)) continue;
    if (Number((validQuery.get(id) as { valid: number } | null)?.valid ?? 0) !== 1) continue;
    const score = weights.self * (self.get(id) ?? sims.get(id) ?? 0) + weights.child * (bestChild.get(id) ?? 0) + weights.descendants * (farther.get(id) ?? 0);
    ranked.push({ record_id: id, score });
  }
  return ranked.sort((left, right) => right.score - left.score || (left.record_id < right.record_id ? -1 : 1)).slice(0, TOP_CANDIDATES);
}

/**
 * 同一主题往往同时收录肯定、否定和旧版说法。只对已召回的结果排序，
 * 不扩展查询，不认定一句话为真。比较分句和动作对象，避免拿别处的“不”作依据。
 */
import { normalizeSearch, tokenize } from "./tokenize";
import type { SearchQuery } from "./query";
import type { Unit } from "./units";

type Sign = -1 | 0 | 1;
type Label = { value: string; before: string; after: string };
type Modal = { group: "permission" | "requirement" | "supply"; sign: Sign; before: string; after: string };
export type SearchIntent = {
  text: string;
  time: Sign;
  subject: string[];
  action: string[];
  modal: Modal | undefined;
  label: Label | undefined;
};

// 只识别明确的版本或时态提示。历史学、旧物等普通名词没有版本方向。
const PAST = /旧(?:版|规|的|方案|办法|结论|政策|流程)|历史(?:版|方案|结论)|原(?:来|先|规定|方案)|曾经|当初|以往|修订前/u;
const OBSOLETE = /已(?:经)?(?:废止|废弃|作废|失效|过时)|不再生效/u;
const CURRENT = /现(?:在|行|阶段|如今|改为|调整为)|目前|当前|如今|最新|新(?:版|规|方案|办法|政策)|修订后|生效中|执行中|已生效/u;
const EARLIER = /以前|之前|过去/u;
function period(text: string, allowInline = false): Sign {
  if (OBSOLETE.test(text)) return -1;
  // 正文中“周三以前提交”是期限，不是历史版本。
  const past = PAST.test(text) || (allowInline ? EARLIER.test(text) : /^\s*(?:以前|之前|过去)/u.test(text));
  const current = CURRENT.test(text);
  return past === current ? 0 : past ? -1 : 1;
}

// “不用做”与“禁止做”含义不同。否定式必须先于内部的肯定式匹配。
const CUES = [
  ["requirement", -1, /无需|无须|不再?需要|不必|不用|免于/u],
  ["requirement", 1, /需要|必须|务必|须要|须(?=\p{Script=Han}{2})/u],
  ["supply", -1, /不再?提供|未提供|没有/u],
  ["supply", 1, /提供/u],
  ["permission", -1, /不再?(?:允许|支持|可以|能|准|可)|未(?:允许|支持)|禁止|严禁|不得|不许/u],
  ["permission", 1, /允许|支持|可以|准许|可(?!能|靠|信|惜|疑|爱|见|是|行性)(?=\p{Script=Han}{2})/u],
] as const;
// 每种语气一组，只编译一次。
const CUE = new RegExp(CUES.map(([, , pattern]) => "(" + pattern.source + ")").join("|"), "u");
const QUESTION = /是否|能否|可否|有无|有没有|要不要|用不用|该不该|需不需|能不能|可不可|支(?:持)?不支持|允(?:许)?不允许|提(?:供)?不提供|吗/u;
const UNCERTAIN = /并非|不是|不代表|不等于|不能不|不得不|不一定|未必/u;
function modalOf(text: string): Modal | undefined {
  const match = CUE.exec(text);
  if (!match || QUESTION.test(text) || UNCERTAIN.test(text)) return;
  const before = text.slice(0, match.index);
  const after = text.slice(match.index + match[0].length);
  // 双重否定、连用多个情态词时不猜测。
  if (/[不未无非]$/u.test(before) || /^(?:不|未|没有)/u.test(after) || CUE.test(after)) return;
  const cue = CUES.find((_, i) => match[i + 1] !== undefined);
  return cue && { group: cue[0], sign: cue[1], before, after };
}

function terms(text: string): string[] {
  const clean = text.replace(OBSOLETE, " ").replace(PAST, " ").replace(EARLIER, " ").replace(CURRENT, " ");
  return [...new Set(tokenize(clean).terms.filter(t => t.length > 1))];
}

/** 中文标题中的一处独立字母或数字。比较相同位置的限定词，不能把正文里任意两个数字当成冲突。 */
function labelOf(text: string): Label | undefined {
  const matches = [...text.matchAll(/[a-z0-9]+(?:[-_.][a-z0-9]+)*/gu)];
  const item = matches[0];
  if (matches.length !== 1 || !item || !/^(?:[a-z]|\d+)$/u.test(item[0])) return;
  const before = text.slice(0, item.index).trimEnd().slice(-2);
  const after = text.slice(item.index + item[0].length).trimStart().slice(0, 1);
  return { value: item[0], before, after };
}

function compareLabel(wanted: Label, title: string): Sign {
  const found = labelOf(title);
  if (!found || /^\d/u.test(found.value) !== /^\d/u.test(wanted.value)) return 0;
  if (found.value === wanted.value) return 1;
  const sameSlot = (wanted.before.length === 2 && wanted.before === found.before) ||
    (/\p{Script=Han}/u.test(wanted.after) && wanted.after === found.after);
  return sameSlot ? -1 : 0;
}

export function searchIntent(query: SearchQuery): SearchIntent | undefined {
  if (query.strict || query.identifier || query.text.length > 256 || !/\p{Script=Han}/u.test(query.text)) return;
  const time = period(query.text, true);
  const modal = modalOf(query.text);
  const label = /[a-z0-9]/u.test(query.text) ? labelOf(query.text) : undefined;
  if (!time && !modal && !label) return;
  const subject = terms(modal?.before ?? query.text);
  const action = modal ? terms(modal.after) : [];
  // 也允许“先说对象，后说是否支持”的检索语序。
  if (modal && !action.length) action.push(...subject);
  return { text: query.text, time, subject, action, modal, label };
}

type Signal = { sign: Sign; strength: number; era: Sign; unit: Unit; clause: string };

// 长句把摘录定位在提示词附近，保留前文以区分重复出现的动作和紧邻的否定词。
function focus(clause: string, at: number): string {
  return clause.slice(Math.max(0, at - 12));
}

function prefer(best: Signal | undefined, candidate: Signal, requested: Sign = 0): Signal {
  if (!best) return candidate;
  if (candidate.strength !== best.strength) return candidate.strength > best.strength ? candidate : best;
  if (requested && candidate.era !== best.era) return requested * candidate.era > requested * best.era ? candidate : best;
  // 同一对象、同样具体而意见相反时，保留原始排序。
  return best.sign === candidate.sign ? best : { ...best, sign: 0 };
}

function overlap(terms: readonly string[], text: string) {
  let score = 0;
  for (const term of terms) if (text.includes(term)) score++;
  return score;
}

/** version 由明确的原文版本边决定，绝不靠写入顺序、编号或事件时间推断。 */
export function intentMatch(intent: SearchIntent, units: ReadonlySet<Unit>, title: string, version: Sign) {
  let time: Signal | undefined;
  let action: Signal | undefined;
  let label = intent.label && overlap(intent.subject, title) >= 2 ? compareLabel(intent.label, title) : 0;
  // 篇名是所有分句共享的上下文，重复篇名不能让旧段落在省略主语的新段落之前。
  const conditions = intent.subject.filter(term => !title.includes(term));
  for (const unit of units) {
    if (label < 0 && unit.layer !== "title") {
      // 新版手册可能完整收录旧版。正文有原句时，不能单凭标题中的年份将其降级。
      const text = normalizeSearch(unit.text).toLowerCase().replace(/\s+/gu, "");
      if (text.includes(intent.text.replace(/\s+/gu, ""))) label = 0;
    }
    if (!intent.modal && (!intent.time || version)) continue;
    const changed = CURRENT.test(unit.text);
    const clauses = unit.text.split(/[。！？；，,;!?\n]+|但是|不过|然而|但(?!凡)/u).filter(c => c.trim());
    for (const clause of clauses) {
      const text = clause.toLowerCase();
      const era = period(text, changed);
      if (intent.time && !version && era) {
        const strength = unit.layer === "title" ? Infinity : overlap(conditions, text);
        // 多个主题并列时，旁边一条历史说明不能给全文判旧。独立的版本声明可承接篇名。
        if (strength || clauses.length === 1 || overlap(intent.subject, text) || /^\s*(?:本|此|该|上述|已)/u.test(text)) {
          const at = era > 0 ? text.search(CURRENT) : Math.max(text.search(OBSOLETE), text.search(PAST), text.search(EARLIER));
          time = prefer(time, { sign: era, strength, era, unit, clause: focus(clause, at) });
        }
      }
      if (!intent.modal) continue;
      const modal = modalOf(text);
      if (!modal || intent.modal.group !== modal.group) continue;
      const target = overlap(intent.action, modal.after || modal.before);
      if (!target) continue;
      // 同一动作还可能对不同条件有不同规定，优先匹配查询里的限定词。
      const strength = target + overlap(conditions, modal.before);
      // 同一动作有前后两种规定时按问题指定的时期选择，没指明时先看现行说法。
      action = prefer(action, { sign: modal.sign, strength, era, unit, clause: focus(clause, modal.before.length) }, intent.time || 1);
    }
  }
  const polarity = (intent.modal?.sign ?? 0) * (action?.sign ?? 0);
  const era = time?.unit.layer === "title" ? time.sign : (action?.sign && action.era) || time?.sign || 0;
  const currency = intent.time * (version || era);
  const conflict = label < 0 || currency < 0 || polarity < 0;
  const evidence = polarity ? action : currency && !version ? time : undefined;
  return { conflict, evidence, aligned: polarity > 0 || currency > 0 || label > 0 };
}

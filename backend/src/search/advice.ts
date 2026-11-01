/**
 * 归档前的写法提醒（prepare 的 advice）：写的时候就为以后搜索做准备。
 * 只提醒、不拒绝——拿不准的写法由 Agent 判断；判断标准见《Agent 接入》“工作”场景。
 */

import { charCount, detailSections } from "../../../shared/text";

/** 空泛标题：只有这些词，搜不到也认不出是哪件事。 */
const VAGUE_TITLES = /^(讨论|讨论记录|记录|结论|总结|小结|笔记|备忘|问题|想法|方案|进展|更新|其他|杂项|待办|todo|notes?)$/iu;
/** 卡面上的空话：“这是在做什么”在目录里就是这条的卡面，只说“记录了……”看不出里面有什么。 */
const EMPTY_PURPOSE = /^(本记录|这条记录|此记录|记录|存档|保存|用于记录|用于存档|整理)/u;
/** 离开上下文看不懂的开头。 */
const DANGLING = /^(它|它们|这|这个|这些|这样|那|那个|那些|该|此|其|上述|以上|前者|后者|同上)/u;

const TITLE_MIN = 4;
const PURPOSE_MIN = 12;
const POINT_MAX = 80;
/** 正文超过这个长度还只有一节，就该分节写小标题（与检索切块的目标长度一致，units.ts 的 CHUNK）。 */
const DETAIL_SECTION_MIN = 400;

export function writingAdvice(input: { title: string; purpose: string; key_points: readonly string[]; detail?: string }): string[] {
  const advice: string[] = [];
  const title = input.title.trim();
  if (title.length < TITLE_MIN || VAGUE_TITLES.test(title)) {
    advice.push(`标题“${title}”太短或太泛：写出具体对象和结论方向，例如“缓存过期策略：惰性删除加定期删除”。`);
  }
  const purpose = input.purpose.trim();
  if (purpose.length < PURPOSE_MIN) {
    advice.push(`“这是在做什么”只有 ${purpose.length} 个字：写一两句，说明什么场景、要解决什么问题，并带上用户口头的叫法和简称——模糊的问题最先靠它找到。`);
  }
  if (EMPTY_PURPOSE.test(purpose)) {
    advice.push(`“这是在做什么”以“${EMPTY_PURPOSE.exec(purpose)?.[0] ?? ""}”开头：这句是目录里的卡面，别人只看它决定要不要打开，直接写里面有什么（场景、问题、结论方向）。`);
  }
  input.key_points.forEach((point, index) => {
    const text = point.trim();
    if (DANGLING.test(text)) advice.push(`第 ${index + 1} 条结论以“${text.slice(0, 2)}”开头，单独看不知道指什么：换成具体名字。`);
    if (text.length > POINT_MAX) advice.push(`第 ${index + 1} 条结论有 ${text.length} 个字：一条只讲一个结论，细节放正文。`);
  });
  if (input.detail !== undefined && charCount(input.detail) > DETAIL_SECTION_MIN && detailSections(input.detail).length < 2) {
    advice.push(`正文有 ${charCount(input.detail)} 字却只有一节：用空行分节，每节以“小标题：”开头，读的人按小标题挑着读，搜索命中也会落到那一节。`);
  }
  return advice;
}

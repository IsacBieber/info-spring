/**
 * 归档前的写法提醒（prepare 的 advice）：写的时候就为以后搜索做准备。
 * 只提醒、不拒绝——拿不准的写法由 Agent 判断；判断标准见《Agent 接入》“工作”场景。
 */

/** 空泛标题：只有这些词，搜不到也认不出是哪件事。 */
const VAGUE_TITLES = /^(讨论|讨论记录|记录|结论|总结|小结|笔记|备忘|问题|想法|方案|进展|更新|其他|杂项|待办|todo|notes?)$/iu;
/** 离开上下文看不懂的开头。 */
const DANGLING = /^(它|它们|这|这个|这些|这样|那|那个|那些|该|此|其|上述|以上|前者|后者|同上)/u;

const TITLE_MIN = 4;
const PURPOSE_MIN = 12;
const POINT_MAX = 80;

export function writingAdvice(input: { title: string; purpose: string; key_points: readonly string[] }): string[] {
  const advice: string[] = [];
  const title = input.title.trim();
  if (title.length < TITLE_MIN || VAGUE_TITLES.test(title)) {
    advice.push(`标题“${title}”太短或太泛：写出具体对象和结论方向，例如“缓存过期策略：惰性删除加定期删除”。`);
  }
  const purpose = input.purpose.trim();
  if (purpose.length < PURPOSE_MIN) {
    advice.push(`“这是在做什么”只有 ${purpose.length} 个字：写一两句，说明什么场景、要解决什么问题，并带上用户口头的叫法和简称——模糊的问题最先靠它找到。`);
  }
  input.key_points.forEach((point, index) => {
    const text = point.trim();
    if (DANGLING.test(text)) advice.push(`第 ${index + 1} 条结论以“${text.slice(0, 2)}”开头，单独看不知道指什么：换成具体名字。`);
    if (text.length > POINT_MAX) advice.push(`第 ${index + 1} 条结论有 ${text.length} 个字：一条只讲一个结论，细节放正文。`);
  });
  return advice;
}

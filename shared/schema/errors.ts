/**
 * 全部错误码与文字。
 *
 * 来源：
 * - 规则总表「附：错误码一览」——错误码的集合与归属规则；
 * - Agent 接入第 5 节——每个码的原因与下一步（逐字照抄，T-60 直接解析那份 Markdown 比对）；
 * - 规则总表 H7——每个码配一句中文原因和一句下一步，网页和 Agent 用同一句；
 * - 实现方案第 3 节——这里放「码、处理方式、原因模板、下一步文字」。
 *
 * 原因里与具体情形相关的内容（哪条记录、上限多少、最接近的原句……）由程序在
 * 组装错误对象时填，本表的 reason 是那句话的固定部分。
 *
 * 这里只有数据，不判断也不抛错。
 */

/** 规则总表 2.1 的五种处理里，会带错误码的只有这三种（升级、警告不带错误码）。 */
export type ErrorKind = "拒绝" | "问人" | "自动";

export interface ErrorSpec {
  /** 处理方式（规则总表 2.1）。 */
  readonly kind: ErrorKind;
  /** 原因（Agent 接入第 5 节原文；具体细节由程序补在后面）。 */
  readonly reason: string;
  /** 下一步（Agent 接入第 5 节原文，逐字）；只在网页上出现的码没有下一步，为 null。 */
  readonly next: string | null;
  /** true = 只在网页上出现，Agent 不会收到（Agent 接入 5.2）。 */
  readonly pageOnly?: true;
}

/**
 * 规则总表「附：错误码一览」里的全部错误码，按附录顺序。
 * 不包含 INTERNAL：它不在规则总表的错误码表里，见文件末尾。
 */
export const ERRORS = {
  FORMAT_INVALID: {
    kind: "拒绝",
    reason: "结构不对或缺必填项（附具体位置）",
    next: "按返回里“正确的样子”补齐，再交",
  },
  IDEMPOTENCY_CONFLICT: {
    kind: "拒绝",
    reason: "同一请求编号交了不同内容",
    next: "不要手填请求编号，留空让程序算",
  },
  NOT_READ: {
    kind: "拒绝",
    reason: "要改、要挂、要关联的记录没读过",
    next: "用 `read` 读这些记录（挂载位置从 `prepare` 的候选里选），再交",
  },
  STALE_READ: {
    kind: "拒绝",
    reason: "读过之后记录变了",
    next: "用 `read` 重读，按新内容调整，再交",
  },
  NOT_FOUND: {
    kind: "拒绝",
    reason: "引用的记录或原文不存在",
    next: "检查编号；同批新建的用临时名 `$r1`",
  },
  CYCLE: {
    kind: "拒绝",
    reason: "移动或取代会成环",
    next: "换一个父记录：不能挂到自己的后代下",
  },
  TARGET_SUPERSEDED: {
    kind: "拒绝",
    reason: "目标已被取代",
    next: "改为操作取代它的那条新记录（返回里给了编号）",
  },
  SELF_RELATION: {
    kind: "拒绝",
    reason: "记录连到了自己",
    next: "去掉这条关系",
  },
  NO_EFFECT: {
    kind: "自动",
    reason: "这项操作没有实际变化，已丢弃（不算错误，出现在回执里）",
    next: "不用处理；如果你本想改点什么，检查是否改对了地方",
  },
  REVIEW_SESSION_CANNOT_COMMIT: {
    kind: "拒绝",
    reason: "复核期间不能直接写",
    next: "改为在 `review`（action=\"submit\"）里提出改动",
  },
  NOT_ONE_SENTENCE: {
    kind: "拒绝",
    reason: "标题有句末标点，或目的、结论不止一句",
    next: "拆成一句，多出的内容放进详细内容",
  },
  TOO_LONG: {
    kind: "拒绝",
    reason: "超过上限或条数不对（附上限和实际值）",
    next: "压缩，或把细节挪进详细内容",
  },
  KEY_POINTS_COUNT: {
    kind: "拒绝",
    reason: "超过上限或条数不对（附上限和实际值）",
    next: "压缩，或把细节挪进详细内容",
  },
  CITE_REQUIRED: {
    kind: "拒绝",
    reason: "缺引文，或几条结论引了同一段",
    next: "每条结论各引原文里不同的一段",
  },
  QUOTE_NOT_FOUND: {
    kind: "拒绝",
    reason: "引文不在原文里（附最接近的一句）",
    next: "从原文逐字复制，不要改写或省略",
  },
  QUOTE_AMBIGUOUS: {
    kind: "拒绝",
    reason: "引文在原文里出现不止一处",
    next: "引长一点，让它只出现一处",
  },
  NUMBER_NOT_IN_QUOTE: {
    kind: "拒绝",
    reason: "结论里的数字不在所引的段落里",
    next: "改引包含这个数字的段落，或核对数字",
  },
  SIMILAR_EXISTS: {
    kind: "拒绝",
    reason: "库里有可能重复的记录（附列表）",
    next: "对每一条写明：补充它（改成修订它），还是确实不同（写一句区别）",
  },
  BASIS_INVALID: {
    kind: "拒绝",
    reason: "更新进展引用的依据无效或已过时",
    next: "用 `read` 读当前有效的依据记录，改引它们",
  },
  PROGRESS_FORMAT: {
    kind: "拒绝",
    reason: "当前进展没写成索引（附不合格的行）",
    next: "每行一句，以“现状：”“下一步：”“未决：”开头；现状行用 [[记录编号]] 链接依据记录，链接到的记录都列进 basis",
  },
  TOPIC_MISSING_CHILD: {
    kind: "拒绝",
    reason: "主题记录没链接到全部子记录（附缺的）",
    next: "在详细内容里补上缺的链接",
  },
  VAGUE_WORD: {
    kind: "拒绝",
    reason: "句中有模糊词但没有数字或条件（附句子）",
    next: "写出具体数字或适用条件，或去掉模糊词",
  },
  ABBR_UNDEFINED: {
    kind: "拒绝",
    reason: "缩写第一次出现没解释",
    next: "紧跟着用括号解释",
  },
  NOT_TOO_WIDE: {
    kind: "拒绝",
    reason: "父记录的子记录还不多，不需要主题记录",
    next: "直接挂在父记录下",
  },
  SUPERSEDE_CHILDREN_UNRESOLVED: {
    kind: "拒绝",
    reason: "取代时没写明全部子记录的去向（附缺的）",
    next: "对每个子记录写明：移到新记录下，或留在原处",
  },
  REVIEW_STALE: {
    kind: "拒绝",
    reason: "记录在这之后改过，下次复核重新检查",
    next: null,
    pageOnly: true,
  },
  ASK_USER_EDITED: {
    kind: "问人",
    reason: "需要用户同意（附写好的问题）",
    next: "把问题原样问用户；用户同意后把原话填进 `answers` 重交；不同意就按用户说的改",
  },
  ASK_USER_DECISION: {
    kind: "问人",
    reason: "需要用户同意（附写好的问题）",
    next: "把问题原样问用户；用户同意后把原话填进 `answers` 重交；不同意就按用户说的改",
  },
  ASK_CONFIRMED_CONFLICT: {
    kind: "问人",
    reason: "需要用户同意（附写好的问题）",
    next: "把问题原样问用户；用户同意后把原话填进 `answers` 重交；不同意就按用户说的改",
  },
  ASK_TREE_CHANGE: {
    kind: "问人",
    reason: "需要用户同意（附写好的问题）",
    next: "把问题原样问用户；用户同意后把原话填进 `answers` 重交；不同意就按用户说的改",
  },
  QUESTION_MISMATCH: {
    kind: "拒绝",
    reason: "回答对不上这次要问的问题",
    next: "问题的文字变了，或这个回答已经用过：按新返回的问题重新问用户",
  },
  AUDIT_INCOMPLETE: {
    kind: "拒绝",
    reason: "复核判断缺了某个方向（附缺的）",
    next: "补齐每条结论的对照，以及每句没被引用的原文的结论",
  },
  REVIEW_INCOMPLETE: {
    kind: "拒绝",
    reason: "还有没查的记录（附列表）",
    next: "继续 `review`（action=\"next\"）；要中途停就调 `review`（action=\"pause\"）",
  },
  REVIEW_OP_NOT_IN_GOAL: {
    kind: "拒绝",
    reason: "这个复核目标下不能提这种改动（附目标和操作）",
    next: "改成本目标允许的操作，或留到对应目标的复核里提",
  },
  SAME_WINDOW: {
    kind: "拒绝",
    reason: "这一版是在本窗口写的，不能在同一个窗口里复核",
    next: "这条的判断不要交，其余照交、继续查；最后在复核结果里说明这几条需要另开窗口复核",
  },
  NOT_SENTENCE_ALIGNED: {
    kind: "拒绝",
    reason: "改写没逐句对应（附没对上的句子）",
    next: "写明每一句旧句对应哪几句新句",
  },
  SUMMARY_MISMATCH: {
    kind: "拒绝",
    reason: "一句话说明和实际改动不符（附漏写的新旧值）",
    next: "把这些新旧值写进说明",
  },
  REJECTED_BEFORE: {
    kind: "拒绝",
    reason: "用户拒绝过同样的改法（附用户意见）",
    next: "不要再提；用户意见里有方向的，按意见换一种改法",
  },
  PENDING_OVERLAP: {
    kind: "拒绝",
    reason: "和一条待处理的改动改同一处",
    next: "说明是“基于它继续”还是“取代它”",
  },
  DEP_NOT_ACCEPTED: {
    kind: "拒绝",
    reason: "先接受“……”",
    next: null,
    pageOnly: true,
  },
  GROUP_NOT_CLEAN: {
    kind: "拒绝",
    reason: "这一组有一处没通过：“……”",
    next: null,
    pageOnly: true,
  },
  UNDO_BLOCKED: {
    kind: "拒绝",
    reason: "撤回它需要同时撤回：……（列清单）",
    next: null,
    pageOnly: true,
  },
} as const satisfies Record<string, ErrorSpec>;

export type ErrorCode = keyof typeof ERRORS;

/** 判断一个字符串是不是规则总表里的错误码（不含 INTERNAL）。 */
export function isErrorCode(value: string): value is ErrorCode {
  return Object.hasOwn(ERRORS, value);
}

/**
 * 程序缺陷的信号（实现方案 9.6）。
 *
 * 它不在规则总表的错误码表里：出现它说明是程序的问题，不是 Agent 的写法问题。
 * 下一步文字是固定的（实现方案 9.6 原文）。
 */
export const INTERNAL: ErrorSpec = {
  kind: "拒绝",
  reason: "程序内部的意外错误",
  next: "这是程序的问题，不是你的写法问题：把这条返回原样告诉用户，停止重试",
};

/**
 * 独立于 search-benchmark 的成对对照。每对双向提问，不能只偏爱肯定句、新版或较小编号。
 * bun scripts/search-contrast.ts [--models=本地模型缓存目录] [--conditions | --mixed] [--reverse] [--verbose]
 * --reverse 只交换每对的编号，不改文字、问题和预期。所有数据都写入临时库。
 */
import { strict as assert } from "node:assert";
import { cpSync, existsSync } from "node:fs";
import { join } from "node:path";
import { asUser, openTempStore } from "../backend/test/support/helpers";
import { saveNote, trashNote } from "../backend/src/ops/notes";
import { searchIndexOf } from "../backend/src/search/engine";
import { disableSemantic, enableSemantic, prepareQuery, queryVectors } from "../backend/src/search/semantic";
import { wantsVectors, type SearchMode } from "../backend/src/search/query";
import type { NewEvent } from "../shared/schema/events";

type Item = readonly [title: string, text: string, query: string];
type Pair = readonly [group: string, kind: "note" | "record" | "source", left: Item, right: Item, neutral?: string];

const pairs: Pair[] = [
  ["近似标题", "note",
    ["青屿公园东门寄存处", "雨伞放在值班室。", "青屿公园 东门 寄存"],
    ["青屿公园西门寄存处", "雨伞放在售票亭。", "西门的青屿公园寄存点"]],
  ["近似标题", "record",
    ["木偶剧场周六晚场座次", "预留前两排。", "木偶剧场 星期六晚场"],
    ["木偶剧场周日晚场座次", "预留第三排。", "周日木偶剧场座次"]],
  ["近似标题", "note",
    ["白鹭湿地监测 甲区", "观察水位和芦苇。", "甲区白鹭湿地观测"],
    ["白鹭湿地监测 乙区", "观察水位和浮萍。", "白鹭湿地 乙区监测"]],
  ["近似标题", "note",
    ["绘本工坊第七期材料清单", "毛线、彩纸。", "绘本工坊 七期材料"],
    ["绘本工坊第十七期材料清单", "橡皮、剪刀。", "绘本工坊 十七期材料"]],
  ["近似标题", "record",
    ["暮云观测站 2025 秋季值班表", "轮值两天。", "2025年秋天暮云观测站排班"],
    ["暮云观测站 2026 秋季值班表", "轮值三天。", "暮云观测站 ２０２６ 秋季"]],
  ["近似标题", "source",
    ["南港接驳船去程发船时间", "码头见。", "南港 去程接驳船几点"],
    ["南港接驳船返程发船时间", "候船厅见。", "南港接驳船返程时间"]],
  ["近似标题", "note",
    ["青瓷展厅 A 栋清洁记录", "擦拭完玻璃。", "A栋青瓷展厅清洁"],
    ["青瓷展厅 B 栋清洁记录", "打扫完地面。", "青瓷展厅 B栋清洁"]],
  ["近似标题", "record",
    ["校刊征稿纸质稿提交办法", "收稿处在走廊。", "校刊纸质稿怎么提交"],
    ["校刊征稿电子稿提交办法", "收稿处在网站。", "校刊提交电子稿"]],

  ["肯否", "note",
    ["星砂营地守则（山坡）", "允许携带宠物入营。", "星砂营地可以带宠物"],
    ["星砂营地守则（河边）", "不允许携带宠物入营。", "星砂营地禁止带宠物"], "星砂营地是否允许带宠物"],
  ["肯否", "record",
    ["胶卷冲印柜台 · 松巷", "暂不支持底片邮寄。", "冲印柜台不支持邮寄底片"],
    ["胶卷冲印柜台 · 柳巷", "支持底片邮寄。", "支持邮寄底片的冲印柜台"], "胶卷冲印柜台支持不支持底片邮寄"],
  ["肯否", "note",
    ["篆刻体验课（甲班）", "需要提前预约名额。", "需要预约的篆刻体验课"],
    ["篆刻体验课（乙班）", "无需提前预约名额。", "篆刻体验课不用预约"], "篆刻体验课需不需要预约"],
  ["肯否", "note",
    ["风筝市集摊位须知 · 外场", "禁止使用扩音器。", "风筝市集不能用扩音器"],
    ["风筝市集摊位须知 · 内场", "允许使用扩音器。", "风筝市集可以用扩音器"], "风筝市集能不能用扩音器"],
  ["肯否", "source",
    ["青岩石窟导览 · 一层", "可以拍摄壁画。", "青岩石窟允许拍壁画"],
    ["青岩石窟导览 · 二层", "不可以拍摄壁画。", "青岩石窟不允许拍壁画"], "青岩石窟可不可以拍壁画"],
  ["肯否", "record",
    ["手工纸展讲解场次（上午）", "不需要自备耳机。", "手工纸展无需带耳机"],
    ["手工纸展讲解场次（下午）", "需要自备耳机。", "手工纸展需要带耳机"]],
  ["肯否", "note",
    ["云雀合唱团报名表 · 少儿组", "必须提交录音。", "必须交录音的云雀合唱团"],
    ["云雀合唱团报名表 · 成人组", "不必提交录音。", "云雀合唱团无需提交录音"]],
  ["肯否", "record",
    ["古琴排练室夜场（东院）", "不能临时加时。", "古琴排练室不可以加时"],
    ["古琴排练室夜场（西院）", "可以临时加时。", "古琴排练室允许加时"]],
  ["肯否", "note",
    ["纸雕工具借用须知 · 长桌", "可借用刻刀。", "纸雕工具可以借刻刀"],
    ["纸雕工具借用须知 · 圆桌", "不可借用刻刀。", "纸雕工具禁止借刻刀"]],
  ["肯否", "note",
    ["山谷夜游路线（石桥）", "不提供随行讲解。", "山谷夜游没有讲解服务"],
    ["山谷夜游路线（竹桥）", "提供随行讲解。", "山谷夜游提供讲解服务"], "山谷夜游有没有讲解服务"],

  ["分句", "note",
    ["榕树礼堂座位（一楼）", "允许带水，禁止带零食。", "榕树礼堂不允许带零食"],
    ["榕树礼堂座位（二楼）", "禁止带水，允许带零食。", "榕树礼堂可以带零食"]],
  ["分句", "record",
    ["桃源苗圃访客指引 · 兰园", "不需要帽子，需要手套。", "桃源苗圃必须带手套"],
    ["桃源苗圃访客指引 · 菊园", "需要帽子，不需要手套。", "桃源苗圃无需带手套"]],
  ["分句", "note",
    ["陶艺课堂纪律（初级）", "可以录像。不能直播。", "陶艺课堂禁止直播"],
    ["陶艺课堂纪律（进阶）", "不能录像。可以直播。", "陶艺课堂允许直播"]],
  ["分句", "note",
    ["灯会票券 · 团体票", "支持改期，但不支持退款。", "灯会票券不能退款"],
    ["灯会票券 · 个人票", "不支持改期，但支持退款。", "灯会票券可以退款"]],
  ["分句", "source",
    ["茶会场地公约 · 春厅", "不允许吸烟，允许饮茶。", "茶会场地可以饮茶"],
    ["茶会场地公约 · 夏厅", "允许吸烟，不允许饮茶。", "茶会场地禁止饮茶"]],
  ["分句", "record",
    ["山林写生营装备 · 一队", "需要自备画架，无需自备水桶。", "山林写生营必须带画架"],
    ["山林写生营装备 · 二队", "无需自备画架，需要自备水桶。", "山林写生营不用带画架"]],

  ["新旧", "note",
    ["铜管乐团合练时间（旧版）", "每周三下午集合。", "铜管乐团以前几点合练"],
    ["铜管乐团合练时间（现行）", "每周五晚上集合。", "铜管乐团现在的合练时间"]],
  ["新旧", "record",
    ["杏林驿站行李托运", "当前按件计费。", "杏林驿站最新行李托运规则"],
    ["杏林驿站行李托运", "原先按重量计费。", "杏林驿站旧的行李托运规则"]],
  ["新旧", "note",
    ["蓝印花布展入场办法", "凭纸票进场，此办法已作废。", "蓝印花布展之前怎么入场"],
    ["蓝印花布展入场办法", "现凭预约码入场。", "蓝印花布展目前怎么入场"]],
  ["新旧", "note",
    ["溪畔跑团集合地点", "目前在桥头会合。", "溪畔跑团现在在哪集合"],
    ["溪畔跑团集合地点", "以前在池塘会合。", "溪畔跑团原来在哪集合"]],
  ["新旧", "source",
    ["晚霞游船售票方案 · 历史版本", "窗口买票。", "晚霞游船以前的售票方案"],
    ["晚霞游船售票方案 · 最新版", "自助买票。", "晚霞游船当前的售票方案"]],
  ["新旧", "record",
    ["画室颜料回收（执行中）", "统一放在铁盒。", "画室颜料回收现行方案"],
    ["画室颜料回收（已废止）", "统一放在纸袋。", "画室颜料回收旧方案"]],
  ["新旧", "note",
    ["海岛邮局寄件安排", "曾经只在周一收件。", "海岛邮局原先的寄件时间"],
    ["海岛邮局寄件安排", "现在每日收件。", "海岛邮局当前的寄件时间"]],
  ["新旧", "note",
    ["竹笛考级报名流程", "新规采用线上报名。", "竹笛考级最新报名流程"],
    ["竹笛考级报名流程", "旧规采用现场报名。", "竹笛考级过去怎么报名"]],

  // 原文本身都没有时间标记，只有明确的前一版关系。保留查阅旧原文的能力。
  ["原文版本", "source",
    ["渡口摆渡车运行表", "整点发车。", "渡口摆渡车原来的运行表"],
    ["渡口摆渡车运行表", "半点发车。", "渡口摆渡车最新运行表"]],
  ["原文版本", "source",
    ["白塔钟楼检票须知", "出示卡片。", "白塔钟楼之前的检票须知"],
    ["白塔钟楼检票须知", "出示手环。", "白塔钟楼目前的检票须知"]],
];

// 单独建库，侧重相同动作对不同人群或时间的限制。
const conditions: Pair[] = [
  ["条件区分", "record",
    ["翠屏小区南区车辆通行", "本小区车辆可以临时停车，外来车辆禁止临时停车。", "翠屏小区外来车辆不允许临时停车"],
    ["翠屏小区北区车辆通行", "本小区车辆禁止临时停车，外来车辆允许临时停车。", "翠屏小区外来车辆可以临时停车"]],
  ["条件区分", "note",
    ["刺绣沙龙周三", "学员无需押金，老师需要押金。", "刺绣沙龙老师必须交押金"],
    ["刺绣沙龙周五", "老师无需押金，学员需要押金。", "刺绣沙龙老师不用交押金"]],
  ["条件区分", "note",
    ["兔子屋 · 东楼", "晚上可以喂食，白天禁止喂食。", "兔子屋白天不允许喂食"],
    ["兔子屋 · 西楼", "晚上禁止喂食，白天可以喂食。", "兔子屋白天允许喂食"]],
  ["条件区分", "record",
    ["蜂箱巡检 · 夏日", "手机支持离线填报，平板暂不支持离线填报。", "蜂箱巡检平板不能离线填报"],
    ["蜂箱巡检 · 春日", "手机暂不支持离线填报，平板支持离线填报。", "蜂箱巡检平板可以离线填报"]],
  ["实词搭配", "note",
    ["书法证书 · 一组", "不再提供纸质证书。", "书法班不提供纸质证书"],
    ["书法证书 · 二组", "仍旧提供纸质证书。", "书法班提供纸质证书"]],
  ["实词搭配", "source",
    ["手作木勺课堂须知甲", "制作时严禁取下护目镜。", "手作木勺课不可以取下护目镜"],
    ["手作木勺课堂须知乙", "制作时允许取下护目镜。", "手作木勺课可以取下护目镜"]],
  ["实词搭配", "note",
    ["飞盘夜赛（红队）", "参赛须自带腕带。", "飞盘夜赛需要自带腕带"],
    ["飞盘夜赛（蓝队）", "参赛无须自带腕带。", "飞盘夜赛不用自带腕带"]],
  ["实词搭配", "note",
    ["志愿者手册 · 上册", "不必登记证件号码。", "志愿者无需登记证件号码"],
    ["志愿者手册 · 下册", "必须登记证件号码。", "志愿者需要登记证件号码"]],
  ["时态区分", "note",
    ["雪松书店选书会", "当初定在下午，现在改为上午。", "雪松书店目前上午选书会"],
    ["雪松书店选书会", "当初定在上午，现在改为下午。", "雪松书店目前下午选书会"]],
  ["时态区分", "record",
    ["训练馆用电办法（已失效）", "按时长计费。", "训练馆用电旧版办法"],
    ["训练馆用电办法（生效中）", "按设备计费。", "训练馆用电当前办法"]],
  ["时态区分", "note",
    ["马术场报名细则（修订前）", "在前台领取登记单。", "马术场原来的报名细则"],
    ["马术场报名细则（修订后）", "在入口领取登记单。", "马术场最新报名细则"]],
  ["时态区分", "source",
    ["升旗队制服规定", "原规定穿白衬衣，现调整为灰外套。", "升旗队曾经穿白衬衣"],
    ["升旗队制服规定", "原规定穿灰外套，现调整为白衬衣。", "升旗队目前穿白衬衣"]],
];

// 在同一段中保留新旧说法，检验否定词是否归到正确时期。
const revisions: Pair[] = [
  ["同段修订", "note",
    ["春潮摄影棚（外区）", "春潮摄影棚以前允许自带灯具，现在不允许自带灯具。", "春潮摄影棚现在禁止自带灯具"],
    ["春潮摄影棚（内区）", "春潮摄影棚以前不允许自带灯具，现在允许自带灯具。", "春潮摄影棚目前可以自带灯具"]],
  ["同段修订", "record",
    ["望江驿亭入住流程（一楼）", "夜间入住原来不需要提交车牌，目前必须提交车牌。", "望江驿亭目前需要提交车牌"],
    ["望江驿亭入住流程（二楼）", "夜间入住原来需要提交车牌，目前无需提交车牌。", "望江驿亭现在不需要提交车牌"]],
  ["同段修订", "source",
    ["湘亭旅馆家属通道（主楼）", "过去允许代领房卡，但是当前禁止代领房卡。", "湘亭旅馆以前可以代领房卡"],
    ["湘亭旅馆家属通道（副楼）", "过去禁止代领房卡，但是当前允许代领房卡。", "湘亭旅馆原来不可以代领房卡"]],
  ["同段修订", "record",
    ["石笋公园车辆入场（入口甲）", "新规不允许车辆入场。旧规允许车辆入场。", "石笋公园现在禁止车辆入场"],
    ["石笋公园车辆入场（入口乙）", "新规允许车辆入场。旧规不允许车辆入场。", "石笋公园目前可以车辆入场"]],
  ["同段修订", "note",
    ["茶树种植奖励一类", "修订前不提供技术辅导，修订后提供技术辅导。", "茶树种植如今提供技术辅导"],
    ["茶树种植奖励二类", "修订前提供技术辅导，修订后不提供技术辅导。", "茶树种植目前不提供技术辅导"]],
  ["同段修订", "note",
    ["森林借展凭证 · 展架", "以前需要提交收据，现在不再需要提交收据。", "森林借展原来必须提交收据"],
    ["森林借展凭证 · 灯箱", "以前无需提交收据，现在需要提交收据。", "森林借展以前不必提交收据"]],
  ["未指时间", "record",
    ["银杏客栈须知东厢", "之前不允许携带餐具，目前可以携带餐具。", "银杏客栈允许携带餐具"],
    ["银杏客栈须知西厢", "之前允许携带餐具，目前不能携带餐具。", "银杏客栈不允许携带餐具"]],
  ["未指时间", "source",
    ["草药园研学 · 午间", "以前支持预约讲师，现在不再支持预约讲师。", "草药园研学不支持预约讲师"],
    ["草药园研学 · 下午", "以前不支持预约讲师，现在支持预约讲师。", "草药园研学支持预约讲师"]],
  ["同段变更", "note",
    ["门球场计费 · 乙", "门球场原来每小时八元，现改为每小时十二元。", "门球场现在每小时十二元"],
    ["门球场计费 · 甲", "门球场原来每小时十二元，现改为每小时八元。", "门球场现在每小时八元"]],
  ["同段变更", "record",
    ["云岛跳蚤市场 · 北", "原来周一摆摊，现在改为周日摆摊。", "云岛跳蚤市场原来周一摆摊"],
    ["云岛跳蚤市场 · 南", "原来周日摆摊，现在改为周一摆摊。", "云岛跳蚤市场以前周日摆摊"]],
];

const absent = ["沙漠越野车轮胎气压", "银河系旋臂的数量", "如何修复蜂窝煤炉", "志留纪古生物图谱", "拖拉机变速箱型号", "海底光缆断点定位"];

const at = "2026-07-02T10:00:00Z";
const actor = "agent:contrast";
const blocks = (text: string) => [{ type: "paragraph", content: [{ type: "text", text }] }];

function example(id: string, title: string, text: string, previous: string | null = null): NewEvent[] {
  if (id.startsWith("r")) return [{ type: "record_created", actor, at, payload: {
    record_id: id, title, parent_id: null, source_ids: [], purpose: "", detail: "",
    key_points: [{ kp_id: "k1", text }], root_state: { goal: "", progress: "", basis: [] },
  } }];
  if (id.startsWith("s")) return [{ type: "source_captured", actor, at, payload: {
    source_id: id, locator: title, kind: "会话", text, previous_source_id: previous,
  } }];
  return [
    { type: "note_created", actor: "user", at, payload: { note_id: id, title, folder_id: "" } },
    { type: "note_saved", actor: "user", at, payload: { note_id: id, base_rev: 0, blocks: blocks(text) } },
  ];
}

function fixtures(data: Pair[], reverse: boolean) {
  const questions: { group: string; query: string; target: string; other: string }[] = [];
  const neutral: { query: string; a: string; b: string }[] = [];
  const events: NewEvent[] = [];
  for (const [i, [group, kind, left, right, question]] of data.entries()) {
    const prefix = { note: "note", record: "r", source: "s" }[kind];
    const order = (i % 2) ^ Number(reverse);
    const a = prefix + (100 + 2 * i + order), b = prefix + (101 + 2 * i - order);
    events.push(...example(a, left[0], left[1]), ...example(b, right[0], right[1], group === "原文版本" ? a : null));
    questions.push({ group, query: left[2], target: a, other: b }, { group, query: right[2], target: b, other: a });
    if (question) neutral.push({ query: question, a, b });
  }
  return { events, questions, neutral };
}

async function main() {
  const models = process.argv.find(a => a.startsWith("--models="))?.slice(9);
  const reverse = process.argv.includes("--reverse");
  const verbose = process.argv.includes("--verbose");
  if (process.argv.includes("--mixed") && process.argv.includes("--conditions")) throw Error("请分开运行两个题组");
  const data = process.argv.includes("--conditions") ? conditions : process.argv.includes("--mixed") ? revisions : pairs;
  const { events, questions, neutral } = fixtures(data, reverse);
  const { store, dir, cleanup } = openTempStore();
  const index = searchIndexOf(store);
  let semantic: ReturnType<typeof enableSemantic> = null;
  const waitForIndex = async () => {
    index.sync(store.state);
    if (!semantic) return;
    const until = performance.now() + 60_000;
    while (semantic.snapshot().pending && performance.now() < until) await Bun.sleep(25);
    const status = semantic.snapshot();
    if (status.state !== "ready" || status.pending) throw Error(JSON.stringify(status));
  };
  const find = async (query: string, mode: SearchMode) => {
    const use = wantsVectors(query, mode);
    if (use) await prepareQuery(store, query);
    const vectors = use ? queryVectors(store, query) : null;
    if (use && !vectors) throw Error("缺少查询向量");
    return index.search(store.state, query, { mode, vectors }).hits;
  };
  const modes: SearchMode[] = models ? ["keyword", "hybrid", "semantic"] : ["keyword"];
  try {
    store.write(events);
    if (models) {
      const model = "Xenova/bge-small-zh-v1.5";
      for (const file of ["onnx/model_quantized.onnx", "config.json", "tokenizer_config.json", "tokenizer.json"]) {
        if (!existsSync(join(models, model, file))) throw Error("本地模型缺少 " + file);
      }
      cpSync(join(models, model), join(dir, "models", model), { recursive: true });
      process.env["SPRING_HF_MIRROR"] = "http://127.0.0.1:1";
      semantic = enableSemantic(store, dir, { model });
      if (!semantic) throw Error("语义检索已禁用");
      await semantic.start();
    }
    await waitForIndex();
    console.log(data.length, "对", reverse ? "交换编号" : "原编号", semantic?.snapshot().model ?? "仅关键词");
    for (const mode of modes) {
      const groups = new Map<string, number[]>();
      let first = 0, top5 = 0, wrong = 0, weak = 0, both = 0, empty = 0;
      for (const { group, query, target, other } of questions) {
        const hits = await find(query, mode);
        const rank = hits.findIndex(hit => hit.id === target) + 1;
        if (rank === 1) first++;
        if (rank && rank <= 5) top5++;
        if (hits[0]?.id === other) wrong++;
        if (hits[0]?.mode === "weak") weak++;
        if (rank !== 1 || verbose) console.log(mode, group, query, target, rank || "-", hits.slice(0, 3).map(h => h.id + "/" + h.score.toFixed(5)).join(" "));
        const ranks = groups.get(group) ?? [];
        ranks.push(rank);
        groups.set(group, ranks);
      }
      for (const { query, a, b } of neutral) {
        const top = (await find(query, mode)).slice(0, 5).map(hit => hit.id);
        if (top.includes(a) && top.includes(b)) both++;
        else console.log(mode, "中性问句", query, top.join(" "));
      }
      for (const query of absent) {
        const hits = await find(query, mode);
        if (hits.every(hit => hit.mode === "weak")) empty++;
        else console.log(mode, "无答案", query, hits[0]?.id);
      }
      for (const [group, ranks] of groups) console.log(mode, group, "首位", ranks.filter(r => r === 1).length + "/" + ranks.length);
      console.log(mode, "总计", first + "/" + questions.length, "前五", top5, "反例首位", wrong, "弱首位", weak,
        ...(neutral.length ? ["中性两条均在前五", both + "/" + neutral.length] : []), "无答案未强匹配", empty + "/" + absent.length);
    }

    // 先让旧版被实际检索和编码，再原地改名、回收、恢复、快照重载。
    const user = asUser(store);
    const old = "望潮台旧址鹭羽碑拓本", fresh = "望潮台新址螺钿盒目录";
    store.write([...example("note900", old, "鹭羽碑拓本装入桦木匣。"),
      ...example("r900", "沙洲引航旗语", "悬挂靛蓝三角旗。"), ...example("r901", "沙洲引航信号", "点亮琥珀灯。")]);
    await waitForIndex();
    for (const mode of modes) {
      assert.equal((await find(old, mode))[0]?.id, "note900");
      assert.equal((await find("沙洲引航旗语", mode))[0]?.id, "r900");
    }
    assert(saveNote(user, { noteId: "note900", baseRev: 1, title: fresh, blocks: blocks("螺钿盒存入展柜。") }).ok);
    store.write([{ type: "record_superseded", at, actor, payload: { old_id: "r900", new_id: "r901", children: [] } }]);
    const verify = async (stage: string, visible: boolean) => {
      await waitForIndex();
      for (const mode of modes) {
        const oldHits = await find(old, mode);
        assert(!oldHits.some(h => h.id === "note900" && h.exact));
        assert(!(await find("“鹭羽碑拓本”", mode)).length);
        assert(!(await find("沙洲引航旗语", mode)).some(h => h.id === "r900"));
        assert.equal((await find(fresh, mode)).some(h => h.id === "note900" && h.exact), visible);
        assert.equal((await find("note900", mode)).some(h => h.id === "note900"), visible);
        if (!visible) assert(!(await find("螺钿盒", mode)).some(h => h.id === "note900"));
        if (verbose) console.log(stage, mode, "旧名下相似项", oldHits.find(h => h.id === "note900")?.match ?? "-");
      }
      for (const { id, embedText } of index.allUnits()) {
        assert(id !== "r900" && !embedText.includes("鹭羽碑") && (visible || id !== "note900"));
      }
      if (semantic) {
        const entries = queryVectors(store, old)?.entriesFor?.(store.state);
        assert(entries && entries.length === index.allUnits().length);
        assert(entries.every(({ unit }) => !unit.embedText.includes("鹭羽碑") && unit.id !== "r900" && (visible || unit.id !== "note900")));
      }
      console.log(stage, "通过");
    };
    await verify("改名和取代", true);
    assert(trashNote(user, "note900", true).ok);
    await verify("回收", false);
    assert(trashNote(user, "note900", false).ok);
    await verify("恢复", true);
    store.snapshot();
    store.reload();
    await verify("重载", true);
  } finally {
    disableSemantic(store);
    cleanup();
  }
}
if (import.meta.main) await main();

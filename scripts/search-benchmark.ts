/**
 * 固定的检索对照组。只写临时库，默认只跑关键词。
 * bun scripts/search-benchmark.ts [--models=本地模型缓存目录] [--notes | --related] [--verbose]
 * 指定模型时把模型拷到临时库再启动真实子进程，不读取已有库的记录或向量。
 */
import { cpSync, existsSync } from "node:fs";
import { join } from "node:path";
import { openTempStore } from "../backend/test/support/helpers";
import { searchIndexOf } from "../backend/src/search/engine";
import { enableSemantic, disableSemantic, noteVectors, prepareQuery, queryVectors } from "../backend/src/search/semantic";
import { wantsVectors, type SearchMode } from "../backend/src/search/query";
import type { NewEvent } from "../shared/schema/events";

const records = [
  ["r1", "缓存清理策略", "控制键值的生存时间", "Redis 的 TTL 耗尽后，键会被惰性删除。", "过期时间由写入端指定。"],
  ["r2", "缓存性能监控", "观察热点数据命中率", "使用 cache_hits_total 和 cache_misses_total 两个指标。", "通过仪表盘收集性能数据。"],
  ["r3", "灰度发布", "逐步把流量切换到新版本", "小范围验证后再全量上线。", "首批只切换百分之一的请求。"],
  ["r4", "服务故障恢复", "回滚有问题的部署", "先停定时任务，避免还原后再次写入。", "将应用切回上一版镜像。"],
  ["r5", "桌面程序冷启动", "缩短首次打开窗口的耗时", "把字体扫描移到后台，按需载入编辑器。", "测量从双击图标到可以输入的时间。"],
  ["r6", "桌面窗口管理", "恢复上次的窗口大小", "关闭窗口时最小化到系统托盘。", "再次单击通知区图标可以唤醒窗口。"],
  ["r7", "查找账户资料", "读取联系人", "用 getUserProfile 查邮箱。", "HTTPClientFactory 用于创建客户端。"],
  ["r8", "请求失败处理", "网络不稳定时限制重试频率", "采用指数退避与随机抖动。", "Retry-After 表示下次请求前的等待秒数。"],
  ["r9", "备份迁移", "在新电脑恢复全部资料", "把完整目录复制到另一台机器再导入。", "不能只带走索引。"],
  ["r10", "数据库连接池", "减少频繁握手的开销", "复用已有连接，避免重复鉴权。", "连接超时配置见 db_pool_timeout。"],
  ["r11", "图上最短路径", "给地图导航规划路线", "用 A* 搜索配合曼哈顿距离。", "路径代价按经过的方格数累计。"],
  ["r12", "图片导出", "调整打印分辨率", "导出 PNG 时指定每英寸像素数。", "保留透明背景。"],
  ["r13", "GPU 显存管理", "降低大模型推理时的空间占用", "减少批大小或进行权重量化。", "不等于减少计算量。"],
  ["r14", "长文档", "测试后段召回", "前言讨论文件格式。", "文件大小是重要指标。".repeat(45) + "附录仅提到一次冷杉观测站和冻土厚度。"],
  ["r15", "索引重建", "重新生成倒排表", "切词规则改变后要重建索引。", "索引是派生数据。"],
  ["r16", "配置部署", "校验配置路径", "读取 /opt/work/spring.conf 后启动。", "环境变量 SPRING_MODEL 指定模型名。"],
  ["r17", "缓存预热", "降低缓存冷启动压力", "预先填入常用键。", "这里也测冷启动耗时。"],
  ["r18", "归档记录格式", "保存结构化知识", "先给出出处，再提炼结论。", "标题采用简短名词。"],
  ["r19", "C 语言工具链", "编译本地程序", "C 编译器的命令是 cc。", ""],
  ["r20", "语言兼容表", "对照编译选项", "C++ 的默认标准为 C++20，C# 依赖运行时。", ""],
  ["r21", "磁盘空间不足", "清理日志文件", "轮转过期日志并压缩。", "压缩工具使用 zstd。"],
  ["r22", "缓存 策略 清理", "整理文档", "列出词汇，不涉及具体操作。", "缓存 缓存 策略 清理"],
  ["r23", "Cache Hits", "统计浏览器缓存", "首屏资源命中次数。", ""],
  ["r24", "协议版本", "排查兼容问题", "旧版支持 HTTP/1.1，新版用 HTTP/2。", "请使用 X-Request-ID 关联上下游日志。"],
  ["r25", "设备连接", "排查蓝牙配对错误", "错误码 BT-403 表示配对密钥不符。", ""],
  ["r26", "蓝牙设备", "设备连接失败", "错误码 BT-401 表示没有开启权限。", ""],
  ["r27", "R2", "这个名字与另一条记录的编号相同", "另一个同名项目。", ""],
  ["r28", "读书会纪要 补遗", "整理个人阅读摘录", "引用《读书会纪要》。", ""],
  ["r29", "夜景摄影", "拍摄星空", "使用三脚架进行长时间曝光。", ""],
  ["r30", "移动端开发", "调整屏幕适配", "视口宽度按设备计算。", "移动端页面要有手势。"],
] as const;
const notes = [
  ["note1", "读书会纪要", "下次讨论《长日将尽》，带上批注。"],
  ["note2", "周五待办", "交差旅报销凭证，预订返程高铁。"],
  ["note3", "手冲配方", "水温九十二度，咖啡粉与水的比例为一比十五。"],
  ["note4", "发布复盘", "恢复后检查缓存，用 checkCacheState 打印结果。"],
  ["note5", "组件开发", "在浏览器中用 Ctrl+S 提交草稿，网络失败时保留本地内容。"],
] as const;
const sources = [
  ["s1", "迁移演练原始日志", "凌晨启动迁移任务，归档完整目录。"],
  ["s2", "图书借阅告示", "逾期未还将暂停借阅资格，归还后自动恢复。"],
  ["s3", "上线工单 #421", "通知值班人暂停批处理任务再回退服务。"],
] as const;

const cases: Record<string, string[][]> = {
  精确: [["r2", "r2"], ["Ｒ２", "r2"], ["NOTE2", "note2"], ["s1", "s1"], ["读书会纪要", "note1"], ["图书借阅告示", "s2"], ["gpu 显存管理", "r13"], ["缓存清理策略", "r1"]],
  标识符: [["cache_hits_total", "r2"], ["cacheHitsTotal", "r2"], ["cache hits total", "r2"], ["cachehitstotal", "r2"], ["http client factory", "r7"], ["get_user_profile", "r7"], ["check_cache_state", "note4"], ["dbPoolTimeout", "r10"], ["C++", "r20"], ["ＨＴＴＰ／２", "r24"], ["BT-403", "r25"], ["BT403", "r25"], ["XRequestID", "r24"], ["SPRING_MODEL", "r16"], ["Ctrl+S", "note5"]],
  关键词: [["灰度 流量", "r3"], ["缓存 惰性删除", "r1"], ["托盘 图标", "r6"], ["部署 回滚 定时任务", "r4"], ["地图 曼哈顿", "r11"], ["权重 量化", "r13"], ["透明 背景 图片", "r12"], ["压缩 日志 轮转", "r21"], ["连接池 超时", "r10"], ["归档 完整目录", "s1"], ["冷杉观测站", "r14"], ["冻土", "r14"], ["缓存清理", "r1"], ["自动恢复 借阅", "s2"], ["等待秒数 Retry", "r8"], ["咖啡粉 水温", "note3"], ["标题 出处", "r18"], ["蓝牙 配对 BT-401", "r26"]],
  换说法: [["怎样让软件双击以后更快能用", "r5"], ["关掉窗口后去哪里找它", "r6"], ["怎么把我的东西搬到另一台电脑", "r9"], ["发布新版本后出了事故怎么退回去", "r4", "s3"], ["网络一直失败时怎么避免马上反复请求", "r8"], ["一开始只给少部分用户用新功能", "r3"], ["怎么降低渲染大模型时占用的显卡内存", "r13"], ["资料存多久会自动消失", "r1"], ["要还书的日子过了怎么办", "s2"], ["在地图上怎么走最近", "r11"], ["如何避免反复建立数据库会话", "r10"], ["磁盘快满了怎么办", "r21"], ["咖啡要用多热的水冲", "note3"], ["坐火车出差回来要办什么手续", "note2"], ["拍星星用什么器材", "r29"], ["下回读书会看哪本小说", "note1"], ["图片怎样印出来更清楚", "r12"], ["怎么知道之前的请求是哪一次", "r24"]],
  无答案: [["朱鹮的迁徙路线"], ["周末怎么做意大利面"], ["ZX-98273-UNRELATED"], ["光合作用的化学方程式"], ["黄金期货结算日期"], ["附近的快递柜在哪"], ["海底火山喷发"], ["木星的卫星有多少颗"]],
};

// 独立的笔记库，保留口语、相近主题与不存在的错误码作为回归题。
const notebook = [
  ["note1","展览出行","参观市立美术馆要提前网上预约，周二闭馆。拍照禁用闪光灯。"],
  ["note2","海洋馆开放日","周末可以参观水族馆，凭电子票入场。"],
  ["note3","水彩笔清洗","使用后以温水轻揉笔毛，平放阴干。"],
  ["note4","公寓搬家","先处理不常用的冬装。书籍用小号纸箱，箱子记得标注房间。"],
  ["note5","整理行李","出差前把充电器、雨伞和降噪耳机放进背包。"],
  ["note6","意面晚餐","番茄酱加少量煮面水充分乳化，拌入罗勒叶。"],
  ["note7","盆栽日志","新买的薄荷叶子发黄，移到光照充足处等土干再浇水。"],
  ["note8","湿度监测","给花房加装了温湿度传感器，接入家庭自动化。"],
  ["note9","差旅行程","周五上午八点从车站出发去宁波开会。退票凭证先留着。"],
  ["note10","无线网络","路由器离微波炉远一点，优先连接 5GHz 频段。"],
  ["note11","随手记","下周交接时别忘了归还门禁卡，清空储物柜。"],
  ["note12","音乐节入场","演出开场前半小时检票，携带购票时使用的身份证件。"],
  ["note13","相机模块","人像抓拍设置：镜头切到连续自动对焦，加快快门速度。"],
  ["note14","会议回声","两台电脑在同一间屋内进入视频通话，要让其中一台静音。"],
  ["note15","照片存档","导出保留原始 EXIF，按照拍摄年月建立目录。"],
  ["note16","下载器","客户端支持使用 Range 请求做断点续传，每次保存下载偏移。"],
  ["note17","数据导出","csv 文件在表格软件中打开时乱码，输出 UTF-8 BOM。"],
  ["note18","并发写入","乐观锁检查版本，检测到冲突时仍保留未提交的修改。"],
  ["note19","断线重连","蓝牙设备配对断开后，先尝试重新开关适配器。"],
  ["note20","订单同步","重复提交时复用操作编号，服务根据幂等键去重。"],
  ["note21","搜索快捷键","按 Alt+P 调出命令面板，Ctrl+K 打开全文检索。"],
  ["note22","剪贴板工具","Windows 里用 Win+V 看复制过的文字和图片。"],
  ["note23","收件箱筛选","旧版默认排序使用字段 mail_sent_at。"],
  ["note24","耗时分析","迁移后更新变量 ParseHTTPHeader、SDK_MAX_COUNT 和 requestLatencyMs。"],
  ["note25","交通卡充值","提示代码 PAY-501 时，检查余额。"],
  ["note26","支付凭证","交易单报错 PAY-505 时先联系商户。"],
  ["note27","工作记录归档","将《公寓搬家》《展览出行》两篇笔记置顶。"],
  ["note28","厨房收纳","准备几只带标签的密封罐来分装香料。"],
  ["note29","远程协同","开会前提前整理会议材料，文档同步给参会者。"],
  ["note30","文档编辑器","用半角井号开始标题，通过大纲找到指定段落。"]
] as const;
const noteQuestions: Record<string, string[][]> = {
  字面: [
    ["公寓搬家","note4"],
    ["温湿度 传感器","note8"],
    ["退票 凭证","note9"],
    ["罗勒 番茄","note6"],
    ["5GHz","note10"],
    ["Pay505","note26"],
    ["pay-501","note25"],
    ["pay 505","note26"],
    ["parse_http_header","note24"],
    ["SDKMaxCount","note24"],
    ["mailSentAt","note23"],
    ["request latency ms","note24"],
    ["utf8 bom","note17"],
    ["win+v","note22"],
    ["Alt+P","note21"],
    ["相机 连续对焦","note13"],
    ["展览出行","note1"],
    ["EXIF 目录","note15"],
    ["断线 适配器","note19"],
    ["命令面板","note21"],
    ["搬家 书籍 纸箱","note4"],
  ],
  口语: [
    ["画展哪天不开门","note1"],
    ["怎样预订美术馆门票","note1"],
    ["刷子用完要怎么洗","note3"],
    ["怎样打包家里的书","note4"],
    ["出门旅行要带什么","note5"],
    ["做面条的时候酱怎么调","note6"],
    ["香草的叶片变黄怎么办","note7"],
    ["如何实时知道种花房间的温度","note8"],
    ["几点出发去宁波","note9"],
    ["怎么解决家里wifi受干扰","note10"],
    ["离职前还得还什么东西","note11"],
    ["去听现场音乐需要带什么证件","note12"],
    ["拍移动的人怎样对焦","note13"],
    ["开视频时怎样避免啸叫","note14"],
    ["怎么按时间整理照片","note15"],
    ["以前下了一半的文件怎样接着下","note16"],
    ["Excel打开中文全是问号","note17"],
    ["两个人同时保存笔记会覆盖吗","note18"],
    ["无线外设老是断开怎么办","note19"],
    ["点两次下单怎么避免重复处理","note20"],
    ["哪个组合键能查找所有文章","note21"],
    ["在哪里能查到前几次复制的东西","note22"],
    ["怎么保存调料方便分类","note28"],
    ["会议前发资料给谁","note29"],
    ["怎么快速跳到文章的某一节","note30"],
  ],
  负例: [
    ["PAY-999"],
    ["SDK_MIN_SIZE"],
    ["地球到太阳的距离"],
    ["钓鱼用几号线"],
    ["刻录光盘失败"],
    ["QX-0009"],
    ["国际空间站"],
    ["如何调制一杯摩卡咖啡"],
  ],
};

export function sampleEvents(notesOnly = false): NewEvent[] {
  const at = "2026-11-01T10:00:00Z", actor = "agent:fixture";
  return [
    ...(notesOnly ? [] : records).map(([record_id, title, purpose, text, detail]): NewEvent => ({
      type: "record_created", actor, at, payload: { record_id, title, purpose, detail, parent_id: null, source_ids: [],
        key_points: [{ kp_id: "k1", text }], root_state: { goal: "", progress: "", basis: [] } },
    })),
    ...(notesOnly ? notebook : notes).flatMap(([note_id, title, text]): NewEvent[] => [
      { type: "note_created", actor: "user", at, payload: { note_id, title, folder_id: "" } },
      { type: "note_saved", actor: "user", at, payload: { note_id, base_rev: 0, blocks: [{ type: "paragraph", content: [{ type: "text", text }] }] } },
    ]),
    ...(notesOnly ? [] : sources).map(([source_id, locator, text]): NewEvent => ({
      type: "source_captured", actor, at, payload: { source_id, kind: "会话", locator, text, previous_source_id: null },
    })),
  ];
}

// 每对笔记互相查找。额外的独立笔记用来检查是否在缺乏依据时仍凑数。
const pairs = [
  ["归还书籍","从学校借的几本小说要在下周三前交回去。","逾期处理","过了规定日期未还的读者会被暂停借阅资格。"],
  ["旅途开销","回公司后把出行的发票寄给财务。","差旅报销","出差结束要留好票据申请费用。"],
  ["相片备份","手机里的照片要定期拷贝到另一台设备。","云端相册","将拍摄的影像自动同步到网盘。"],
  ["界面主题","窗口最好采用暗色背景和白字。","夜间模式","使用深色底和高亮的文字减轻眼睛负担。"],
  ["程序性能分析","记录每个函数花费的时间，排查运行缓慢的原因。","速度优化","先测量代码中最耗时的部分，重点处理瓶颈。"],
  ["出门购物","去超市买两袋牛奶和一个面包。","早餐菜单","明早吃吐司加乳制品。"],
  ["收藏的文章","用浏览器给常用页面加书签。","网址管理","整理我保存过的网页链接，按用途放入文件夹。"],
  ["手机电池","出差之前别忘了给移动电话插电。","续航提示","长途旅行带上充电宝，防止路上没电。"],
  ["投影机接线","会议开始前，用视频线把笔记本接到大屏。","外接显示器","电脑上的画面通过 HDMI 输出到电视。"],
  ["数据清理","删掉早就不再需要的大型安装包。","释放空间","硬盘快满了，可以移除体积大的旧文件。"],
  ["机票改期","把原本周三的航班换到周四。","更换出发日期","航空公司允许更改起飞时间，要补差价。"],
  ["搜索优化","关键词之外还应该按照意思理解问题。","语义检索","用向量找出表述不同但含义接近的内容。"],
] as const;
const controls = [
  ["数字日记","000000 12345 xyz"],
  ["吉他练习","练习扫弦和左手指法。"],
  ["果树修剪","春天梨树萌芽时削掉枯枝。"],
  ["海龟","海洋中会长距离洄游的动物。"],
  ["家居装修","新厨房的瓷砖选用米白色。"],
  ["抄写","山重水复疑无路，柳暗花明又一村。"],
] as const;

function relatedNotes(): NewEvent[] {
  const at = "2026-11-01T10:00:00Z", actor = "user";
  const items = [...pairs.flatMap(([a,b,c,d]) => [[a,b], [c,d]]), ...controls];
  return items.flatMap(([title, text], i): NewEvent[] => {
    const note_id = "n" + i;
    return [
      { type: "note_created", actor, at, payload: { note_id, title: title!, folder_id: "" } },
      { type: "note_saved", actor, at, payload: { note_id, base_rev: 0, blocks: [{ type: "paragraph", content: [{ type: "text", text }] }] } },
    ];
  });
}

async function benchmark() {
  const models = process.argv.find(a => a.startsWith("--models="))?.slice(9);
  const { store, dir, cleanup } = openTempStore();
  try {
    const notesOnly = process.argv.includes("--notes");
    const related = process.argv.includes("--related");
    if (notesOnly && related) throw Error("--notes 和 --related 请分开运行");
    store.write([...sampleEvents(notesOnly), ...(related ? relatedNotes() : [])]);
    const model = "Xenova/bge-small-zh-v1.5";
    const index = searchIndexOf(store);
    index.sync(store.state);
    if (models) {
      if (!existsSync(join(models, model, "onnx/model_quantized.onnx"))) throw Error("模型目录不完整");
      cpSync(join(models, model), join(dir, "models", model), { recursive: true });
      const semantic = enableSemantic(store, dir, { model });
      if (!semantic) throw Error("按意思检索已禁用");
      await semantic.start();
      const until = performance.now() + 60_000;
      while (semantic.snapshot().pending > 0 && performance.now() < until) await Bun.sleep(25);
      const status = semantic.snapshot();
      if (status.state !== "ready" || status.pending !== 0) throw Error(JSON.stringify(status));
      console.log(model, status.encoded, "个已编码片段");
    }
    if (related) {
      const ranks: number[] = [];
      let suggestions = 0, empty = 0;
      for (let i = 0; i < pairs.length * 2 + controls.length; i++) {
        const id = "n" + i;
        const hits = index.related(store.state, id, noteVectors(store, id), 5);
        suggestions += hits.length;
        if (i >= pairs.length * 2) empty += Number(hits.length === 0);
        else ranks.push(1 + hits.findIndex(hit => hit.id === "n" + (i ^ 1)));
        if (process.argv.includes("--verbose")) console.log(id, "→", hits.map(hit => hit.id + "/" + hit.match).join(" "));
      }
      console.log("关联笔记", stats(ranks), "独立笔记无推荐", empty + "/" + controls.length, "建议总数", suggestions);
      return;
    }
    const modes: SearchMode[] = models ? ["keyword", "hybrid", "semantic"] : ["keyword"];
    for (const mode of modes) {
      console.log(mode);
      const ranks: number[] = [];
      let correct = 0, absent = 0, weakFirst = 0;
      for (const [kind, questions] of Object.entries(notesOnly ? noteQuestions : cases)) {
        const group: number[] = [];
        for (const [q, ...expected] of questions) {
          if (!q) throw Error("缺少查询");
          const hybrid = wantsVectors(q, mode);
          if (hybrid) await prepareQuery(store, q);
          const vectors = hybrid ? queryVectors(store, q) : null;
          if (hybrid && !vectors) throw Error("没有生成查询向量");
          const { hits } = index.search(store.state, q, { mode, vectors });
          const pos = hits.findIndex(h => expected.includes(h.id));
          const rank = pos < 0 ? 0 : pos + 1;
          const empty = hits.every(h => h.mode === "weak");
          if (!expected.length) {
            absent++;
            if (empty) correct++;
          } else {
            group.push(rank);
            ranks.push(rank);
            if (rank === 1 && hits[0]?.mode === "weak") weakFirst++;
          }
          if (process.argv.includes("--verbose") || (expected.length ? rank !== 1 : !empty)) {
            console.log(" ", kind, q, "→", rank || "-", hits.slice(0, 4).map(h => h.id + "/" + h.mode).join(" "));
          }
        }
        if (group.length) console.log(kind, stats(group));
      }
      console.log("全部可回答", stats(ranks), "其中弱匹配首位", weakFirst, "无答案未强匹配", correct + "/" + absent);
    }
  } finally {
    disableSemantic(store);
    cleanup();
  }
}

function stats(ranks: number[]) {
  return ["首位 " + ranks.filter(r => r === 1).length + "/" + ranks.length, "前五 " + ranks.filter(r => r > 0 && r <= 5).length,
    "MRR " + (ranks.reduce((sum, r) => sum + (r ? 1 / r : 0), 0) / ranks.length).toFixed(3)].join("  ");
}
if (import.meta.main) await benchmark();

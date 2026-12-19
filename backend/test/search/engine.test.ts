/**
 * 分层混合检索（search/engine.ts）：按真实记录的结构（标题、做什么、要点、正文、原文）造一个小库，
 * 看各层能不能各自命中、长文会不会霸榜、模糊时会不会反问。
 */
import { describe, expect, test } from "bun:test";
import type { NewEvent } from "../../../shared/schema/events";
import { search } from "../../src/ops/read";
import { searchIndexOf, SearchIndex, SEMANTIC_LAYER_WEIGHT, queryShape, type VectorEntry, type VectorSource } from "../../src/search/engine";
import { tokenize } from "../../src/search/tokenize";
import { chunkText } from "../../src/search/units";
import { asAgent, openTempStore } from "../support/helpers";

const AT = "2026-10-28T20:00:00+08:00";
const actor = "agent:test";

function record(id: string, parent: string | null, title: string, purpose: string, points: string[], detail = ""): NewEvent {
  return {
    type: "record_created",
    actor,
    at: AT,
    payload: {
      record_id: id,
      title,
      purpose,
      key_points: points.map((text, index) => ({ kp_id: `k${index + 1}`, text })),
      detail,
      parent_id: parent,
      source_ids: [],
      ...(parent === null ? { root_state: { goal: `${title}的目标`, progress: "进行中", basis: [] } } : {}),
    },
  };
}

const LONG_DETAIL = `${"这一段讲的是部署流程里和本题无关的各种琐事，比如目录怎么建、权限怎么给、日志放哪里。".repeat(30)}\n\n最后补一句：回滚时要先停掉定时任务，否则会把旧数据又写回去。`;

function library(): NewEvent[] {
  return [
    {
      type: "source_captured",
      actor,
      at: AT,
      payload: { source_id: "s1", kind: "会话", locator: "缓存讨论会话", text: "我们测了一下，Redis 的过期策略改成惰性删除加定期删除以后，cache_hits 从 70% 涨到了 92%。", previous_source_id: null },
    },
    record("r1", null, "缓存层改造", "把查询结果缓存起来，减轻数据库压力", ["先做读缓存，写操作直接失效"]),
    record("r2", "r1", "缓存过期策略", "决定缓存数据什么时候失效", ["用惰性删除加定期删除", "cache_hits 从 70% 涨到 92%"]),
    record("r3", "r1", "部署与回滚", "上线和出问题时怎么退回", ["灰度发布先放 5% 流量"], LONG_DETAIL),
    record("r4", null, "数据库连接池", "连接池大小怎么定", ["连接数按 CPU 核数的两倍起步"], "提到过一次缓存，但这里主要讲连接池。缓存不是重点。"),
    record("r5", null, "前端性能优化", "首页加载太慢，想办法提速", ["图片懒加载", "接口结果在浏览器里缓存五分钟"]),
  ];
}

function withLibrary(run: (ctx: ReturnType<typeof asAgent>, store: ReturnType<typeof openTempStore>["store"]) => void): void {
  const { store, cleanup } = openTempStore();
  try {
    store.write(library());
    run(asAgent(store, actor, AT), store);
  } finally {
    cleanup();
  }
}

describe("切词与切块", () => {
  test("汉字两两成词，英文整词小写，标识符另拆出各段", () => {
    const { terms } = tokenize("缓存 cache_hits fooBar");
    expect(terms).toContain("缓存");
    expect(terms).toContain("cache_hits");
    expect(terms).toContain("cache");
    expect(terms).toContain("hits");
    expect(terms).toContain("foobar");
    expect(terms).toContain("bar");
  });

  test("长正文按段切块，单块不超过上限，末尾一段不丢", () => {
    const chunks = chunkText(LONG_DETAIL);
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every((chunk) => chunk.length <= 600)).toBe(true);
    expect(chunks.at(-1)).toContain("回滚时要先停掉定时任务");
  });

  test("查询的样子：代码样的词、关键词、一句话", () => {
    expect(queryShape("cache_hits")).toBe("code");
    expect(queryShape("缓存")).toBe("keywords");
    expect(queryShape("之前那个关于数据什么时候失效的讨论")).toBe("sentence");
  });
});

describe("分层命中", () => {
  test("标题命中排在只在正文顺带提到的前面", () => {
    withLibrary((ctx) => {
      const result = search(ctx, { query: "连接池" });
      expect(result.hits[0]?.id).toBe("r4");
      const caching = search(ctx, { query: "缓存层" });
      expect(caching.hits[0]?.id).toBe("r1");
    });
  });

  test("要点里的具体结论能直接找到，并标出命中在“关键结论”", () => {
    withLibrary((ctx) => {
      const result = search(ctx, { query: "惰性删除" });
      const hit = result.hits.find((item) => item.kind === "record");
      expect(hit?.id).toBe("r2");
      expect(hit?.where).toBe("关键结论");
      expect(hit?.path).toEqual(["缓存层改造"]);
    });
  });

  test("长正文的最后一段也能搜到，片段给的是命中那段而不是开头", () => {
    withLibrary((ctx) => {
      const result = search(ctx, { query: "回滚 定时任务" });
      const hit = result.hits.find((item) => item.id === "r3");
      expect(hit).toBeDefined();
      expect(hit?.snippet).toContain("定时任务");
    });
  });

  test("长正文不霸榜：重复很多遍的无关词不会把它顶到标题命中前面", () => {
    withLibrary((ctx) => {
      const result = search(ctx, { query: "部署" });
      expect(result.hits[0]?.id).toBe("r3");
      const pool = search(ctx, { query: "权限" });
      // 只有 r3 的正文提到“权限”：能找到，但它是正文命中
      expect(pool.hits[0]?.where).toBe("正文");
    });
  });

  test("代码名整词和拆开的段都能命中；原文也一起搜", () => {
    withLibrary((ctx) => {
      const result = search(ctx, { query: "cache_hits" });
      expect(result.hits.map((hit) => hit.id)).toContain("r2");
      expect(result.hits.map((hit) => hit.id)).toContain("s1");
      expect(search(ctx, { query: "hits" }).hits.map((hit) => hit.id)).toContain("r2");
    });
  });

  test("记录编号精确命中，排第一，不反问", () => {
    withLibrary((ctx) => {
      const result = search(ctx, { query: "r4" });
      expect(result.hits[0]?.id).toBe("r4");
      expect(result.clarify).toBeUndefined();
    });
  });

  test("目标与进展也进索引", () => {
    withLibrary((ctx) => {
      const result = search(ctx, { query: "前端性能优化的目标" });
      expect(result.hits[0]?.id).toBe("r5");
    });
  });
});

describe("模糊时反问", () => {
  test("几个课题都沾边、分不出高下：给出 clarify，每个课题一条", () => {
    withLibrary((ctx) => {
      const result = search(ctx, { query: "缓存" });
      expect(result.clarify).toBeDefined();
      const ids = result.clarify?.options.map((option) => option.id) ?? [];
      expect(ids.length).toBeGreaterThanOrEqual(2);
      // r1、r2 同属“缓存层改造”，只出一条
      expect(ids.filter((id) => id === "r1" || id === "r2").length).toBe(1);
      expect(ids).toContain("r5");
      expect(result.hint).toContain("clarify");
    });
  });

  test("明显只有一个答案时不反问", () => {
    withLibrary((ctx) => {
      expect(search(ctx, { query: "灰度发布" }).clarify).toBeUndefined();
    });
  });
});

describe("增量更新", () => {
  test("跨多次写入同步记录、原文和笔记，回收与恢复后仍和全量重建一致", () => {
    withLibrary((_ctx, store) => {
      const index = new SearchIndex();
      const units = (target: SearchIndex) => {
        target.sync(store.state);
        return target.allUnits().sort((a, b) => a.key.localeCompare(b.key));
      };
      units(index);
      store.write([
        { type: "root_state_updated", actor, at: AT, payload: { record_id: "r1", goal: "压缩内存", progress: "完成", basis: [] } },
        { type: "source_captured", actor, at: AT, payload: { source_id: "s2", kind: "会话", locator: "测量", text: "性能取样", previous_source_id: null } },
        record("r6", "r1", "新的记录", "跟踪成本", ["压缩比例"]),
        { type: "record_superseded", actor, at: AT, payload: { old_id: "r2", new_id: "r6", children: [] } },
      ]);
      store.write([{ type: "note_created", actor: "user", at: AT, payload: { note_id: "n1", folder_id: "", title: "读书笔记" } }]);
      expect(units(index)).toEqual(units(new SearchIndex()));
      for (const type of ["note_trashed", "note_restored"] as const) {
        store.write([{ type, actor: "user", at: AT, payload: { note_id: "n1" } }]);
        expect(units(index)).toEqual(units(new SearchIndex()));
      }
    });
  });

  test("事务回滚后同序号、同版本号的内容不能复用失败事务的索引", () => {
    withLibrary((_ctx, store) => {
      const index = new SearchIndex();
      const add = (title: string) => store.write([
        { type: "note_created", actor: "user", at: AT, payload: { note_id: "n1", folder_id: "", title } },
        { type: "source_captured", actor, at: AT, payload: { source_id: "s2", kind: "会话", locator: "实验", text: title, previous_source_id: null } },
      ]);
      expect(() => store.atomically(() => {
        add("待定方案");
        index.sync(store.state);
        throw new Error("放弃");
      })).toThrow("放弃");
      add("最终定稿");
      index.sync(store.state);
      expect(index.allUnits().filter(unit => unit.text === "最终定稿")).toHaveLength(2);
      expect(index.allUnits().some(unit => unit.text === "待定方案")).toBe(false);
    });
  });

  test("反复修改后索引空间有界，字面、弱匹配和向量结果与重建相同", () => {
    withLibrary((_ctx, store) => {
      const index = new SearchIndex();
      index.sync(store.state);
      for (let revision = 0; revision < 1200; revision += 1) {
        store.write([{ type: "content_revised", actor, at: AT, payload: { record_id: "r2", aspect: "detail", value: `本次缓存调整 ${revision}，连接池保持原样。` } }]);
        index.sync(store.state);
      }
      expect(index.lexical.units.length).toBeLessThanOrEqual(Math.max(1024, index.lexical.size * 2));
      const rebuilt = new SearchIndex();
      const near = new Float32Array([1, 0]);
      const vectors = { query: near, floor: 0.5, vectorOf: () => near };
      for (const query of ["缓存", "连接池", "r2", "缓存过期策略", "调样", "完全不同的查询"]) {
        expect(index.search(store.state, query)).toEqual(rebuilt.search(store.state, query));
        expect(index.search(store.state, query, { vectors })).toEqual(rebuilt.search(store.state, query, { vectors }));
      }
      expect(store.verify().ok).toBe(true);
    });
  });

  test("改了记录：旧说法搜不到，新说法搜得到；取代后旧记录不出现", () => {
    withLibrary((ctx, store) => {
      expect(search(ctx, { query: "灰度发布" }).hits[0]?.id).toBe("r3");
      store.write([{ type: "content_revised", actor, at: AT, payload: { record_id: "r3", aspect: "key:k1", value: { text: "蓝绿部署，两套环境切换" } } }]);
      expect(search(ctx, { query: "灰度发布" }).hits.some((hit) => hit.id === "r3")).toBe(false);
      expect(search(ctx, { query: "蓝绿部署" }).hits[0]?.id).toBe("r3");
    });
  });

  test("同一个库重复检索只建一次索引；库没变不重建", () => {
    withLibrary((ctx, store) => {
      search(ctx, { query: "缓存" });
      const index = searchIndexOf(store);
      const size = index.lexical.size;
      search(ctx, { query: "连接池" });
      expect(index.lexical.size).toBe(size);
      expect(index).toBeInstanceOf(SearchIndex);
    });
  });
});

describe("按意思检索（用假向量代替模型）", () => {
  test("没有共同字词时靠向量找到，mode=semantic，并提示先确认", () => {
    withLibrary((_ctx, store) => {
      const index = searchIndexOf(store);
      // 假向量：只让 r2 的“做什么”和查询意思相近
      const near = new Float32Array([1, 0]);
      const far = new Float32Array([0, 1]);
      const outcome = index.search(store.state, "条目多久会作废", {
        vectors: { query: near, floor: 0.5, vectorOf: (unit) => (unit.id === "r2" && unit.layer === "purpose" ? near : far) },
      });
      expect(outcome.hits[0]?.id).toBe("r2");
      expect(outcome.hits[0]?.mode).toBe("semantic");
    });
  });

  test("SEMANTIC_LAYER_WEIGHT：过线用原始余弦，过线后按层微调且不让低分标题压过高分正文", () => {
    withLibrary((_ctx, store) => {
      const index = searchIndexOf(store);
      index.sync(store.state);
      const query = new Float32Array([1, 0]);
      const far = new Float32Array([0, 1]);
      const vec = (cos: number): Float32Array => new Float32Array([cos, Math.sqrt(Math.max(0, 1 - cos * cos))]);

      expect(SEMANTIC_LAYER_WEIGHT.title).toBeGreaterThan(SEMANTIC_LAYER_WEIGHT.source);
      // 原始余弦接近时 title(0.70 * 1.08 = 0.756) 胜过 source(0.71 * 0.95 = 0.6745)
      // 强匹配 detail(0.85 * 1.0 = 0.85) 仍胜过弱 title(0.65 * 1.08 = 0.702)
      // 低于 floor 的 title(0.49) 即使乘权重仍会被原始余弦门槛拦截
      const vectorOf = (unit: { kind: string; id: string; layer: string }): Float32Array => {
        if (unit.id === "r3" && unit.layer === "detail") return vec(0.85);
        if (unit.id === "r4" && unit.layer === "title") return vec(0.65);
        if (unit.id === "r1" && unit.layer === "title") return vec(0.70);
        if (unit.kind === "source" && unit.id === "s1" && unit.layer === "source") return vec(0.71);
        if (unit.id === "r5" && unit.layer === "title") return vec(0.49);
        return far;
      };
      const outcome = index.search(store.state, "完全无关的询问语句", {
        vectors: { query, floor: 0.5, vectorOf },
      });
      const ids = outcome.hits.map((hit) => hit.id);
      expect(ids).toEqual(["r3", "r1", "r4", "s1"]);
      expect(ids).not.toContain("r5");
    });
  });

  test("entriesFor 快速路径与 vectorOf 回退结果完全一致", () => {
    withLibrary((_ctx, store) => {
      const index = searchIndexOf(store);
      index.sync(store.state);
      const query = new Float32Array([1, 0]);
      const far = new Float32Array([0, 1]);
      const near = new Float32Array([0.8, 0.6]);
      const vectorOf = (unit: { id: string; layer: string }): Float32Array | undefined =>
        unit.id === "r2" && unit.layer === "purpose" ? near : unit.id === "r4" ? far : undefined;

      const entries: VectorEntry[] = [];
      for (const unit of index.lexical.units) {
        if (unit === undefined) continue;
        const vector = vectorOf(unit);
        if (vector !== undefined) entries.push({ unit, vector });
      }

      const baseline: VectorSource = { query, floor: 0.5, vectorOf };
      const fast: VectorSource = { query, floor: 0.5, vectorOf, entriesFor: () => entries };
      const fallback: VectorSource = { query, floor: 0.5, vectorOf, entriesFor: () => undefined };

      const expected = index.search(store.state, "条目多久会作废", { vectors: baseline });
      expect(index.search(store.state, "条目多久会作废", { vectors: fast })).toEqual(expected);
      expect(index.search(store.state, "条目多久会作废", { vectors: fallback })).toEqual(expected);
    });
  });
});

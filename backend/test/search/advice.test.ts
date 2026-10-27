import { describe, expect, test } from "bun:test";
import { writingAdvice } from "../../src/search/advice";

describe("归档写法提醒", () => {
  test("空泛标题、过短的目的、指代开头、过长的结论各给一条", () => {
    const advice = writingAdvice({ title: "讨论记录", purpose: "缓存", key_points: ["它比之前快", "很长".repeat(50)] });
    expect(advice.some((item) => item.includes("标题"))).toBe(true);
    expect(advice.some((item) => item.includes("这是在做什么"))).toBe(true);
    expect(advice.some((item) => item.includes("第 1 条") && item.includes("“它比”"))).toBe(true);
    expect(advice.some((item) => item.includes("第 2 条") && item.includes("一条只讲一个结论"))).toBe(true);
  });

  test("写得好的不提醒", () => {
    expect(writingAdvice({ title: "缓存过期策略：惰性删除加定期删除", purpose: "订单服务的 Redis 缓存什么时候失效（也叫缓存过期、TTL）", key_points: ["Redis 改成惰性删除加定期删除后命中率从 70% 到 92%"] })).toEqual([]);
  });
});

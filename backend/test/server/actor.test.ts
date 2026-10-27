/** 执行者（F6 的窗口）：模型名必填；窗口编号只在安装时配了 SPRING_WINDOW_FROM 且那个变量有值时才带。 */
import { describe, expect, test } from "bun:test";
import { agentActor } from "../../src/server/client";

describe("agentActor", () => {
  test("没配窗口：只带模型名，复核不做窗口限制", () => {
    expect(agentActor({ SPRING_MODEL: "deepseek-v4" })).toBe("agent:deepseek-v4");
  });

  test("配了 SPRING_WINDOW_FROM：带上那个变量里的会话编号", () => {
    expect(agentActor({ SPRING_MODEL: "deepseek-v4", SPRING_WINDOW_FROM: "DSH_SESSION_ID", DSH_SESSION_ID: "abc123" })).toBe("agent:deepseek-v4#abc123");
  });

  test("配了但那个变量是空的：当作没配", () => {
    expect(agentActor({ SPRING_MODEL: "deepseek-v4", SPRING_WINDOW_FROM: "DSH_SESSION_ID" })).toBe("agent:deepseek-v4");
  });

  test("没有模型名：返回 agent:，写入会被拒", () => {
    expect(agentActor({ SPRING_WINDOW_FROM: "X", X: "1" })).toBe("agent:");
  });
});

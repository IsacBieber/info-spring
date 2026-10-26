/** 事件 zod 定义：生成器与固定场景产出的每一条事件都能解析；结构坏了要报错。 */
import { describe, expect, test } from "bun:test";
import { parseEvent } from "../../../shared/schema/event-schemas";
import { advancedScenario, asStoredEvents, baseScenario } from "../support/scenario";
import { generate } from "../support/generator";

describe("事件的 zod 定义", () => {
  test("固定场景和 50 个随机种子的全部事件都能解析，多出来的字段原样保留", () => {
    const batches = [[...baseScenario(), ...advancedScenario()], ...Array.from({ length: 50 }, (_, seed) => generate(seed + 1, 200).events)];
    for (const events of batches) {
      for (const stored of asStoredEvents(events)) {
        const typed = parseEvent(stored);
        expect(typed.type).toBe(stored.type);
        expect(typed.payload).toEqual(stored.payload as never);
      }
    }
  });

  test("结构坏了就报错，不猜", () => {
    const [bad] = asStoredEvents([{ type: "record_moved", actor: "agent:x", at: "t", payload: { record_id: 7 } as never }]);
    expect(() => parseEvent(bad as never)).toThrow("record_moved");
  });
});

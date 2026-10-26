/** G3b 逐组比对的细节。 */
import { describe, expect, test } from "bun:test";
import { compareFidelity } from "../../src/ops/fidelity";

describe("G3b 一句拆成几句", () => {
  test("拆开的句子之间不粘连：数字后面不会把下一句的字当成单位", () => {
    const result = compareFidelity("开P性能+20%，适用全部场景", "开启 P 后，延迟下降约 16.7%。这个结果来自预热场景。", [{ old: [1], new: [1, 2] }]);
    const numbers = result.findings.find((finding) => finding.category === "数字");
    expect(numbers?.message).toBe("数字变了：+20% → 16.7%");
  });
});

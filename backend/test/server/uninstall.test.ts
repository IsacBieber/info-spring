/** T-94 卸载：标记段与 MCP 注册删得干净，数据永不自动删。 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { markerRange, mcpEntry, stripMarkedBlock, uninstallSteps } from "../../src/server/uninstall";

function fakeHome(): { readonly home: string; readonly env: NodeJS.ProcessEnv } {
  const root = mkdtempSync(join(tmpdir(), "spring-uninstall-"));
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  return { home, env: { HOME: home } };
}

const MARKED = `# 全局约定

## 我的规矩

- 先读编年史。

<!-- info-spring:start 由 Info Spring 安装时加入；升级时整段替换，不用了整段删掉 -->
## info-spring（我的个人知识库）

- 先查库再回答。
<!-- info-spring:end -->

## 结尾

- 保留我。
`;

describe("T-94 卸载", () => {
  test("标记段认得准，删得只剩标记外的内容", () => {
    const range = markerRange(MARKED);
    expect(range).toEqual({ from: 7, to: 11 });
    const stripped = stripMarkedBlock(MARKED);
    expect(stripped).not.toContain("info-spring");
    expect(stripped).toContain("## 我的规矩");
    expect(stripped).toContain("## 结尾");
    expect(stripped).toContain("- 保留我。");
  });

  test("DSH 配置里 mcp-info-spring 一条认得准，不碰相邻条目", () => {
    const yml = [
      "- id: mcp-info-spring",
      "  name: \"@deepseek-ai/dsh-mcp-client\"",
      "  config:",
      "    serverName: info-spring",
      "- id: mcp-other",
      "  name: \"@deepseek-ai/dsh-mcp-client\"",
    ].join("\n");
    expect(mcpEntry(yml)).toEqual({ from: 1, to: 4, indent: "" });
    expect(mcpEntry("- id: mcp-other\n  name: x")).toBeNull();
  });

  test("--yes 但没 --edit-agent：Agent 的指令段和 MCP 注册一个都不动", () => {
    const { home, env } = fakeHome();
    const dsh = join(home, ".dsh");
    mkdirSync(join(dsh, "profiles", "web"), { recursive: true });
    writeFileSync(join(dsh, "AGENTS.md"), MARKED);
    writeFileSync(join(dsh, "profiles", "web", "cordis.patch.yml"), "- id: mcp-info-spring\n  name: x\n");
    mkdirSync(join(home, ".config", "info-spring"), { recursive: true });
    writeFileSync(join(home, ".config", "info-spring", "config.json"), "{}");
    mkdirSync(join(home, "info-spring"), { recursive: true });
    const steps = uninstallSteps({ home: join(home, "info-spring"), dryRun: false, yes: true, editAgent: false }, env);
    expect(readFileSync(join(dsh, "AGENTS.md"), "utf8")).toContain("info-spring:start");
    expect(readFileSync(join(dsh, "profiles", "web", "cordis.patch.yml"), "utf8")).toContain("mcp-info-spring");
    expect(steps.some((step) => step.action.includes("--edit-agent"))).toBe(true);
  });

  test("--dry-run 只报不动手", () => {
    const { home, env } = fakeHome();
    const dsh = join(home, ".dsh");
    mkdirSync(join(dsh, "profiles", "web"), { recursive: true });
    writeFileSync(join(dsh, "AGENTS.md"), MARKED);
    writeFileSync(join(dsh, "profiles", "web", "cordis.patch.yml"), "- id: mcp-info-spring\n  name: x\n");
    mkdirSync(join(home, ".config", "info-spring"), { recursive: true });
    writeFileSync(join(home, ".config", "info-spring", "config.json"), "{}");
    mkdirSync(join(home, "info-spring"), { recursive: true });

    const steps = uninstallSteps({ home: join(home, "info-spring"), dryRun: true, yes: true, editAgent: true }, env);
    expect(steps.some((step) => step.action.includes("会删全局指令段"))).toBe(true);
    expect(readFileSync(join(dsh, "AGENTS.md"), "utf8")).toContain("info-spring");
    expect(existsSync(join(home, ".config", "info-spring", "config.json"))).toBe(true);
  });

  test("--yes 真删：指令段、MCP 注册、程序配置都没了；库和标记外内容还在", () => {
    const { home, env } = fakeHome();
    const dsh = join(home, ".dsh");
    mkdirSync(join(dsh, "profiles", "web"), { recursive: true });
    writeFileSync(join(dsh, "AGENTS.md"), MARKED);
    writeFileSync(join(dsh, "profiles", "web", "cordis.patch.yml"), "- id: mcp-info-spring\n  name: x\n");
    mkdirSync(join(home, ".config", "info-spring"), { recursive: true });
    writeFileSync(join(home, ".config", "info-spring", "config.json"), "{}");
    const library = join(home, "info-spring");
    mkdirSync(library, { recursive: true });
    writeFileSync(join(library, "spring.db"), "data");

    uninstallSteps({ home: library, dryRun: false, yes: true, editAgent: true }, env);
    expect(readFileSync(join(dsh, "AGENTS.md"), "utf8")).not.toContain("info-spring");
    expect(readFileSync(join(dsh, "AGENTS.md"), "utf8")).toContain("## 我的规矩");
    expect(readFileSync(join(dsh, "profiles", "web", "cordis.patch.yml"), "utf8")).not.toContain("mcp-info-spring");
    expect(existsSync(join(home, ".config", "info-spring", "config.json"))).toBe(false);
    expect(existsSync(join(library, "spring.db"))).toBe(true); // 数据不动
  });

  test("连库删必须路径写对：不带 --yes、路径写错、目录不像库，都不删", () => {
    const { home, env } = fakeHome();
    const library = join(home, "info-spring");
    mkdirSync(library, { recursive: true });
    writeFileSync(join(library, "spring.db"), "data");
    for (const options of [
      { home: library, dryRun: false, yes: false, editAgent: false, purgeDataPath: library },
      { home: library, dryRun: false, yes: true, editAgent: false, purgeDataPath: "/tmp/别的地方" },
      { home: library, dryRun: false, yes: true, editAgent: false, purgeDataPath: join(home, "空目录") },
    ]) {
      const steps = uninstallSteps(options, env);
      expect(existsSync(join(library, "spring.db"))).toBe(true);
      expect(steps.some((step) => step.action.includes("保留不动"))).toBe(true);
    }
    const wrong = uninstallSteps({ home: library, dryRun: false, yes: true, editAgent: false, purgeDataPath: "/tmp/别的地方" }, env);
    expect(wrong.find((step) => step.action.includes("保留不动"))?.detail ?? "").toContain("不一致");
  });

  test("路径写对且 --yes：才真的连库删", () => {
    const { home, env } = fakeHome();
    const library = join(home, "info-spring");
    mkdirSync(library, { recursive: true });
    writeFileSync(join(library, "spring.db"), "data");
    const steps = uninstallSteps({ home: library, dryRun: false, yes: true, editAgent: true, purgeDataPath: library }, env);
    expect(existsSync(library)).toBe(false);
    expect(steps.some((step) => step.action.includes("已删知识库"))).toBe(true);
  });
});

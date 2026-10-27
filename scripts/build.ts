/**
 * 打包成单个可执行文件，网页（frontend/dist）一起内嵌进去。
 *
 *   bun scripts/build.ts [--target=bun-linux-x64] [--outfile=dist/spring]
 *
 * 先在 frontend 里 npm run build；没有网页产物就停下（不打一个没有网页的包）。
 * 做法：生成一个临时入口，用 `with { type: "file" }` 逐个引入网页文件（Bun 会原样内嵌），
 * 登记给 web-files.ts，再调命令行入口。
 */
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..");
const WEB = join(ROOT, "frontend", "dist");

function option(name: string, fallback: string): string {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length) ?? fallback;
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

if (!existsSync(join(WEB, "index.html"))) {
  console.error("没有网页产物：先在 frontend 目录里运行 npm ci 和 npm run build");
  process.exit(1);
}

const files = filesUnder(WEB).map((path) => relative(WEB, path).split("\\").join("/"));
const entryDir = join(ROOT, "dist");
mkdirSync(entryDir, { recursive: true });
const entry = join(entryDir, ".build-entry.ts");
const importPath = (file: string): string => relative(entryDir, join(WEB, file)).split("\\").join("/");
writeFileSync(
  entry,
  [
    "// 由 scripts/build.ts 生成，打包后删除",
    'import { registerEmbeddedWeb } from "../backend/src/server/web-files";',
    'import { run } from "../backend/src/server/cli";',
    ...files.map((file, index) => `import f${index} from ${JSON.stringify(importPath(file))} with { type: "file" };`),
    `registerEmbeddedWeb({ ${files.map((file, index) => `${JSON.stringify(file)}: f${index}`).join(", ")} });`,
    // 按意思检索的编码子进程（search/encoder-worker.ts）不打进单文件：运行时到构建它的仓库里找，用系统的 bun 启动
    `(globalThis as Record<string, unknown>).SPRING_BUILD_ROOT = ${JSON.stringify(ROOT)};`,
    "await run(process.argv.slice(2));",
    "",
  ].join("\n"),
);

const target = option("target", "");
const outfile = option("outfile", join("dist", "spring"));
const args = [process.execPath, "build", "--compile", ...(target === "" ? [] : [`--target=${target}`]), entry, "--outfile", outfile];
const built = Bun.spawnSync(args, { cwd: ROOT, stdout: "inherit", stderr: "inherit" });
rmSync(entry, { force: true });
if (built.exitCode !== 0) process.exit(built.exitCode ?? 1);
console.log(`已打包（内嵌网页文件 ${files.length} 个）：${outfile}`);

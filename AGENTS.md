# AGENTS.md — 在这个仓库里干活之前先读

## 唯一发布线

- **只有 `main` 是发布线，也是唯一的构建来源。** 不要从其他分支构建、部署，也不要把别的分支内容混进来。
- 新改动直接在 `main` 上做；做实验可以开分支，但**部署只认 `main`**。
- 部署完要把 `main` 推到 GitHub（`IsacBieber/info-spring`）。

## 改完怎么算完（两条都过才算）

1. `bun run typecheck` 和 `bun test`，必须全绿（含 `backend/test/build` 的打包测试；动过前端先在 `frontend` 里 `npm run build`，打包测试会把网页一起内嵌）。
2. 动过 `backend/src/server/**` 或 `frontend/**` 的话：在部署用的 Linux 机器上跑 `bash scripts/deploy.sh`（脚本按 Linux 写，Windows 上跑不了；在 Windows 上开发时只做第 1 条，部署留到服务器上）。

`scripts/deploy.sh` 会依次做：前端构建 → 单文件打包 → 停服务 → 换二进制 → 起服务 → **逐个冒烟 `/`、`/api/settings`、`/api/library`、`/api/fs/dirs`、`/api/trees` 必须全 200** → 打印新网址。任何一步失败都会停下。

**不要绕过这个脚本手工 `cp` 二进制**——历史上就是手工换包，把缺接口的包换上去、网页设置页 404。

## 端口每次会变

服务重启后端口是随机的，以 `spring web` 打印的地址为准；别人的旧标签页会失效，这是正常的。

## 文档和代码必须一致

`backend/test/mcp/**` 会逐字校验 MCP 工具描述与 `docs/design/2026-10-26-Agent接入.md` 第 2 节。**改工具描述必须同步改文档**，否则测试会红。

## 库数据

- 库在 `~/info-spring`（可用 `SPRING_HOME` 覆盖），是只追加的事件账本。
- 换程序、回滚程序都**不影响库数据**；但不要 `rm -rf` 这个目录，也不要在服务运行时手工改库文件。
- 备份：`spring backup`（就是复制整个库目录）。

## 红线

- 不要动 `~/.dsh/skills/**` 和 `~/.dsh/AGENTS.md`（那是用户本人的）。
- 不要把设计稿、研究资料、截图塞回仓库（它们已被移出，历史里还有）。
- 不要给仓库加新的发布分支；`main` 之外的分支一律视为临时实验。

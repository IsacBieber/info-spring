# Info Spring 重新设计

**这是在做什么：** Info Spring 的重构工作区。前端、后端、设计文档和原型都在这里。

**关键结论：**

- 你决定存什么，Agent 记录；新窗口沿有效记录读全文接上；复核在空闲时自动跑，你在评审页接受或拒绝。
- 只有一种节点：记录。Agent 只能追加事件，当前状态全部由程序从事件算出。
- 网页四个分区：首页、笔记、资料、评审，外加设置。

## 目录

| 位置 | 内容 |
|---|---|
| `docs/design/` | 设计文档，从需求文档读起 |
| `docs/sources/` | 7 个 GPT 研究包的原文、验证脚本和结果（理论来源） |
| `docs/2026-10-26-交接：前端完成与后端起点.md` | 新窗口从这里开始 |
| `prototype/index.html` | 单文件界面原型（第 3 版），只用于验证设计 |
| `frontend/` | 正式前端：React + TypeScript + Vite + shadcn/ui |
| `backend/` | 正式后端（设计中） |

## 运行前端

需要 Node.js 22 或更新版本。

```text
cd frontend
npm install
npm run dev
```

打开 http://localhost:5173 。目前使用 `src/data/sample.ts` 里的示例数据，尚未连接后端。

## 设计文档阅读顺序

1. [需求与理论对照](docs/design/2026-10-25-重新设计需求与理论对照.md)
2. [职责分配表](docs/design/2026-10-25-职责分配表.md)
3. [信息分类与变化矩阵](docs/design/2026-10-25-信息分类与变化矩阵.md)
4. [前端页面说明](docs/design/2026-10-25-前端页面说明.md)
5. [理论脉络与需求支撑](docs/design/2026-10-26-理论脉络与需求支撑.md)

旧版产品代码在 `D:\EGG\info-spring`（0.1.11），只作对照，不作设计起点。

#!/usr/bin/env python3
"""把 docs/安装提示词.md 从「GitHub 版」就地渲染成「公司 CodeHub 版」。

源文件（仓库里提交的那份）只写 GitHub；公司仓库那份由 scripts/sync-codehub.sh
调用本脚本渲染后提交，因此两边只有这一个文件的内容不同，其余完全一致。

渲染是确定性的：任何一处锚点找不到就直接报错退出，不会产出半成品。
"""
import pathlib
import sys

DOC = pathlib.Path(__file__).resolve().parent.parent / "docs" / "安装提示词.md"

REPLACEMENTS = [
    # 1) 关键结论第一条：不用装 Bun / GitHub Releases → 源码编译
    (
        "- **不用装 Bun。** 每次发版，GitHub 会自动把程序编译成单个可执行文件（Bun 运行时已经打包在里面），放在仓库的 Releases 里。Agent 直接下载对应系统的那一个文件就能运行。只有下载不了时，才退回去拉源码、装 Bun 自己编译。两种方式都要联网：下载程序和装 Bun 一样，都是从网上取一个几十 MB 的文件。",
        "- **要从源码编译。** 公司仓库没有发布流水线（没有 Releases），程序一律从源码编译：需要 Bun（版本以仓库里的 `.bun-version` 为准）和 Node.js 22 以上（编网页用），见第 2 步。",
    ),
    # 2) 前提第 1 条
    (
        "1. 仓库的 Releases 里有程序文件。每推一个 `v` 开头的标签（例如 `git tag v0.3.0 && git push origin v0.3.0`），GitHub 就会自动编出 Windows、Linux 两个文件挂上去。",
        "1. 公司仓库没有 Releases，程序从源码编译（第 2 步）。",
    ),
    # 3) 前提第 2 条
    (
        "2. 仓库是私有的，安装的那台电脑要装了 `gh` 并已登录（`gh auth login`），才能下载 Releases。没有 `gh` 时会退回到用 SSH 拉源码自己编译，那样要配好 SSH 密钥，还要有 Node.js 22 以上（编网页用）。",
        "2. 仓库在 CodeHub 上：克隆要本机 CodeHub 账号或访问令牌；编译要 Node.js 22 以上（编网页用）。",
    ),
    # 4) 贴进 Agent 的仓库地址
    (
        "仓库：IsacBieber/info-spring（GitHub 私有仓库）",
        "仓库：codehub-y.huawei.com/h30085625/info-spring（CodeHub，公司内网）",
    ),
    # 5) 第 2 步：去掉下载分支，直接从公司仓库拉源码
    (
        """第 2 步：取得程序（优先下载现成的，不用装任何运行环境）
- 2a 下载编好的程序。按本机系统选文件：
    Windows x64 → spring-windows-x64.exe
    Linux x64 → spring-linux-x64
  运行：gh release download --repo IsacBieber/info-spring --pattern "<文件名>" --dir ~/info-spring-app/download --clobber
  下载后改名放到「程序路径」；Linux 上再 chmod +x。
  gh 没装或没登录：告诉我运行 gh auth login，或者让我选择走 2b。
- 2b 下载不了时，用源码编译：
  - git clone git@github.com:IsacBieber/info-spring.git ~/info-spring-app/src（已有就 git pull）。
    私有仓库用 https 匿名 clone 会报 "Repository not found"——那是没鉴权，不是仓库不存在；用 SSH 密钥或先 `gh auth login`。""",
        """第 2 步：取得程序（从公司仓库拉源码编译）
- 公司仓库没有 Releases，不走下载，直接从源码编译。
  - git clone https://codehub-y.huawei.com/h30085625/info-spring.git ~/info-spring-app/src（已有就 git pull）。
    要本机 CodeHub 账号或访问令牌；报 401/403 是凭证问题，不是仓库不存在。""",
    ),
]


def main() -> int:
    text = DOC.read_text(encoding="utf-8")
    for i, (old, new) in enumerate(REPLACEMENTS, 1):
        if old not in text:
            print(f"✗ 第 {i} 处锚点没找到，安装提示词可能被改过；停下，别硬渲染。", file=sys.stderr)
            return 1
        if text.count(old) > 1:
            print(f"✗ 第 {i} 处锚点出现不止一次，无法确定改哪一处。", file=sys.stderr)
            return 1
        text = text.replace(old, new, 1)
    for banned in ("GitHub", "gh release", "gh auth", "git@github.com"):
        if banned in text:
            print(f"✗ 渲染后仍出现外网字样「{banned}」，检查上面的替换规则。", file=sys.stderr)
            return 1
    DOC.write_text(text, encoding="utf-8")
    print(f"✓ 已渲染公司版：{DOC}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

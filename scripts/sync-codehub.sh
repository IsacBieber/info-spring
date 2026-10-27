#!/usr/bin/env bash
# 把 main 同步到 CodeHub 仓库，并把 docs/安装提示词.md 渲染成「只写 CodeHub 仓库」的版本。
#
# 两个仓库除这一个文件外内容完全一致；这个文件按仓库渲染：
#   GitHub 仓库：只写 GitHub 地址（仓库里提交的就是这一版）
#   CodeHub 仓库：只写 CodeHub 地址（本脚本渲染后提交）
# 用法：bash scripts/sync-codehub.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
PROJECT_ID=301000326
CRED="$HOME/.git-credentials"
DOC="docs/安装提示词.md"
say() { printf '\n== %s\n' "$1"; }

say "检查分支与工作区"
[ "$(git rev-parse --abbrev-ref HEAD)" = "main" ] || { echo "✗ 只能在 main 上同步" >&2; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "✗ 工作区有未提交改动，先提交" >&2; git status --short >&2; exit 1; }

say "准备隧道与凭证"
sh "$HOME/.git-certs/start_tunnel.sh"
TOKEN="$(grep -o 'codehub-y\.huawei\.com' "$CRED" >/dev/null 2>&1 && sed -nE 's|https://[^:]*:([^@]*)@codehub-y\.huawei\.com.*|\1|p' "$CRED" | head -1 || true)"
[ -n "$TOKEN" ] || { echo "✗ ~/.git-credentials 里没有 codehub-y.huawei.com 的凭证" >&2; exit 1; }
export no_proxy= NO_PROXY= https_proxy=http://127.0.0.1:44302 http_proxy=http://127.0.0.1:44302
API="https://codehub-y.huawei.com/api/v4/projects/$PROJECT_ID"
unprotect() { curl -sk --max-time 20 -X DELETE -H "PRIVATE-TOKEN: $TOKEN" -o /dev/null -w "  解保护 HTTP %{http_code}\n" "$API/protected_branches/main" || true; }
protect()   { curl -sk --max-time 20 -X POST -H "PRIVATE-TOKEN: $TOKEN" -H "Content-Type: application/json" \
              -d '{"name":"main","allow_force_push":false}' -o /dev/null -w "  保护 HTTP %{http_code}\n" "$API/protected_branches" || true; }

say "推共享提交到 CodeHub"
unprotect
# CodeHub 仓库 main 上会多一个“本地渲染”提交（派生提交），所以这里必须强推覆盖它；
# 保护分支已在上一步临时解除，推完会恢复。
git push -f codehub main
git fetch -q codehub main

say "渲染 CodeHub 版安装提示词"
python3 scripts/render-codehub-prompt.py
if git diff --quiet -- "$DOC"; then
  echo "  CodeHub 版已经是当前内容，无需额外提交"
else
  git add "$DOC"
  git commit -q -m "本地渲染：安装提示词改为 CodeHub 版（勿手工改，见 scripts/sync-codehub.sh）"
  git push codehub main
fi

say "恢复保护并回到共享提交"
protect
git reset -q --hard origin/main
echo "  本地已回到 origin/main：$(git log --oneline -1)"

say "完成"
echo "GitHub:  $(git rev-parse --short origin/main)"
echo "CodeHub: $(git ls-remote codehub main | cut -c1-7)"

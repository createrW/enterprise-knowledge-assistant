#!/usr/bin/env bash
# 导出本项目相对上游固定 commit 的改动（在 ckb 隔离容器内执行）。
# 用法：
#   scripts/export-patches.sh all                       -> patches/all.patch（全部改动）
#   scripts/export-patches.sh <名称> <路径> [<路径>...]  -> patches/<名称>.patch（只含指定路径，路径相对 upstream/anything-llm）
# 做法：在临时 git 仓库里提交纯净上游树，再覆盖为当前 upstream/anything-llm（排除 node_modules），
# 由 git 生成补丁，因此自动遵守上游各级 .gitignore（运行期数据库、存储、构建产物不会进入补丁）。
set -euo pipefail
NAME="${1:?用法: scripts/export-patches.sh <名称|all> [路径...]}"
shift || true
case "$NAME" in *[!a-zA-Z0-9._-]*) echo "名称只能包含字母、数字、点、下划线、连字符" >&2; exit 2 ;; esac
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mkdir -p "$REPO_DIR/patches"

"$REPO_DIR/env/bin/dx" bash -s -- "$NAME" "$@" <<'INNER'
set -euo pipefail
NAME="$1"; shift
SHA=b01447009150507ae0cfd1304e3492fcaf2a92d8
SRC=/workspace/upstream/anything-llm
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
git init -q
git config user.email "patch-export@ckb.local"
git config user.name "ckb patch export"
# 纯净上游树：优先用调研 clone（同一 commit），否则从 GitHub 浅取
if [ -d /workspace/.research/anything-llm/.git ] && [ "$(git -C /workspace/.research/anything-llm rev-parse HEAD)" = "$SHA" ]; then
  git -C /workspace/.research/anything-llm archive "$SHA" | tar -x -C "$TMP"
else
  git remote add origin https://github.com/Mintplex-Labs/anything-llm.git
  git -c http.version=HTTP/1.1 fetch -q --depth 1 origin "$SHA"
  git archive FETCH_HEAD | tar -x -C "$TMP"
fi
git add -A && git commit -qm "pristine upstream $SHA"
# 覆盖为当前导入树（删除后重铺，以便捕获删除；排除 node_modules 卷）
find "$TMP" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
tar -C "$SRC" --exclude=node_modules -cf - . | tar -C "$TMP" -xf -
git add -A
OUT="/workspace/patches/${NAME}.patch"
if [ "$NAME" = "all" ] || [ "$#" -eq 0 ]; then
  git diff --cached --binary > "$OUT"
  git diff --cached --stat | tail -1
else
  git diff --cached --binary -- "$@" > "$OUT"
  git diff --cached --stat -- "$@" | tail -1
fi
echo "已写入 patches/${NAME}.patch（$(wc -l < "$OUT") 行）"
INNER

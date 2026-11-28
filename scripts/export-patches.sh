#!/usr/bin/env bash
# 导出本项目相对上游固定 commit 的改动（在 ckb 隔离容器内执行）。
# 用法：
#   scripts/export-patches.sh all                       -> patches/all.patch（全部改动）
#   scripts/export-patches.sh <名称> <路径> [<路径>...]  -> patches/<名称>.patch（只含指定路径，路径相对 upstream/anything-llm）
#   scripts/export-patches.sh --check all               -> 不写文件，只核对 patches/all.patch 与当前源码树是否一致（不一致退出 1）
# 做法：在临时 git 仓库里提交纯净上游树，再覆盖为当前 upstream/anything-llm（排除 node_modules），
# 由 git 生成补丁，因此自动遵守上游各级 .gitignore（运行期数据库、存储、构建产物不会进入补丁）。
# 补丁先写到 patches/ 下的临时文件，完整生成后才改名覆盖：中途中断时原补丁保持完整。
# patches/frozen.sha256 中列出的补丁已冻结，拒绝覆盖。
set -euo pipefail
CHECK=0
if [ "${1:-}" = "--check" ]; then
  CHECK=1
  shift
fi
NAME="${1:?用法: scripts/export-patches.sh [--check] <名称|all> [路径...]}"
shift || true
case "$NAME" in *[!a-zA-Z0-9._-]*)
  echo "名称只能包含字母、数字、点、下划线、连字符" >&2
  exit 2
  ;;
esac
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mkdir -p "$REPO_DIR/patches"
if [ "$CHECK" = 0 ] && grep -q "  patches/${NAME}\.patch\$" "$REPO_DIR/patches/frozen.sha256" 2>/dev/null; then
  echo "patches/${NAME}.patch 已冻结（见 patches/frozen.sha256），不能覆盖；新的改动请导出到 all.patch 或新的补丁名" >&2
  exit 2
fi

"$REPO_DIR/env/bin/dx" bash -s -- "$CHECK" "$NAME" "$@" <<'INNER'
set -euo pipefail
CHECK="$1"; NAME="$2"; shift 2
SHA=b01447009150507ae0cfd1304e3492fcaf2a92d8
SRC=/workspace/upstream/anything-llm
OUT="/workspace/patches/${NAME}.patch"
TMP="$(mktemp -d)"
OUT_TMP="$(mktemp "/workspace/patches/.${NAME}.patch.XXXXXX")"
# 先删临时补丁，再删临时目录；trap 中仍开着 set -e，删除失败也不能中断清理
trap 'rm -f "$OUT_TMP" || true; rm -rf "$TMP" 2>/dev/null || true' EXIT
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
if [ "$NAME" = "all" ] || [ "$#" -eq 0 ]; then
  git diff --cached --binary > "$OUT_TMP"
  STAT="$(git diff --cached --stat | tail -1)"
else
  git diff --cached --binary -- "$@" > "$OUT_TMP"
  STAT="$(git diff --cached --stat -- "$@" | tail -1)"
fi
if [ "$CHECK" = 1 ]; then
  if [ -f "$OUT" ] && cmp -s "$OUT_TMP" "$OUT"; then
    echo "patches/${NAME}.patch 与当前源码树一致（${STAT# }）"
    exit 0
  fi
  echo "patches/${NAME}.patch 与当前源码树不一致，请重新执行 scripts/export-patches.sh ${NAME}" >&2
  # 把现有补丁应用到纯净上游的另一份索引上，与当前源码树逐文件比较，列出不一致的文件
  EXPECTED_INDEX="$TMP/.git/index.expected"
  if [ -f "$OUT" ] && GIT_INDEX_FILE="$EXPECTED_INDEX" git read-tree HEAD &&
    GIT_INDEX_FILE="$EXPECTED_INDEX" git apply --cached "$OUT" 2>/dev/null; then
    expected_tree="$(GIT_INDEX_FILE="$EXPECTED_INDEX" git write-tree)"
    current_tree="$(git write-tree)"
    echo "不一致的文件（左：现有补丁应用后，右：当前源码树）：" >&2
    git diff --stat "$expected_tree" "$current_tree" -- "$@" | tail -21 >&2
  else
    echo "现有的 patches/${NAME}.patch 不存在或无法干净应用到纯净上游" >&2
  fi
  exit 1
fi
mv "$OUT_TMP" "$OUT"
echo "${STAT# }"
echo "已写入 patches/${NAME}.patch（$(wc -l < "$OUT") 行）"
INNER

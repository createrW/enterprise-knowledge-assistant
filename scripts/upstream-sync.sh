#!/usr/bin/env bash
# 跟进上游（U24，KTD24）：检查指定的上游 commit 是否仍能三方合并应用本项目的补丁，
# 不改动当前工作树、不需要本地有该 commit 的历史。
#
# 用法：scripts/upstream-sync.sh <上游 commit> [补丁文件，默认 patches/all.patch]
#   SKIP_JEST=1 scripts/upstream-sync.sh ...   干净应用后不再跑 jest，只看能否应用
#
# 做法：在一次性的临时 git 仓库里，先提交冻结基线的树（取得补丁 index 行引用的旧版
# blob，供三方合并查找），再提交指定上游 commit 的树，对后者执行
# `git apply --index --3way`：能找到旧 blob 的冲突会被合并而不是直接判定失败，
# 真正无法调和的冲突会在该文件上留下冲突标记并被 `git diff --diff-filter=U` 列出。
# 干净应用时，复用 upstream/anything-llm 已安装的依赖跑一遍 jest（除非 SKIP_JEST=1）；
# jest 只作为补充信息打印，不影响退出码——本仓库的 jest 里有与上游漂移无关的既有
# flaky/依赖外网的用例（例如需要真连 example.com 的用例），每周的漂移检查不应该
# 因为这类与"补丁还能不能用"无关的噪音被判定为红，真正要看的是下面的应用结果。
#
# 退出码：0 干净应用（不代表 jest 一定通过，jest 结果只打印不参与判定）；
#         1 有冲突或补丁根本应用不上；2 用法错误，或取不到指定的上游 commit。
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_DIR"
# 本地（colima，默认）与 CI（CKB_RUNTIME=docker，由 upstream-drift.yml 的作业级 env 设置）
# 两用，不在这里固定运行时模式——和 export-patches.sh/verify-patches.sh 的做法一致

TARGET_SHA="${1:?用法：scripts/upstream-sync.sh <上游 commit> [补丁文件，默认 patches/all.patch]}"
PATCH_FILE="${2:-patches/all.patch}"
case "$PATCH_FILE" in
  /*) ;;
  *) [ -f "$PATCH_FILE" ] || {
    echo "补丁文件不存在：$PATCH_FILE" >&2
    exit 2
  } ;;
esac

export CKB_DX_PASSENV="SKIP_JEST"
exec env/bin/dx bash -s -- "$TARGET_SHA" "$PATCH_FILE" <<'INNER'
set -euo pipefail
TARGET_SHA="$1"
PATCH_FILE="/workspace/$2"
BASELINE_SHA=b01447009150507ae0cfd1304e3492fcaf2a92d8
UPSTREAM_URL=https://github.com/Mintplex-Labs/anything-llm.git

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
git init -q
git config user.email "upstream-sync@ckb.local"
git config user.name "ckb upstream-sync"
git remote add origin "$UPSTREAM_URL"

fetch_tree() {
  local sha="$1"
  if ! git -c http.version=HTTP/1.1 fetch -q --depth 1 origin "$sha" 2>/tmp/fetch-err.log; then
    echo "取不到上游 commit $sha：" >&2
    cat /tmp/fetch-err.log >&2
    exit 2
  fi
  find "$TMP" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
  git archive FETCH_HEAD | tar -x -C "$TMP"
}

echo "== 取冻结基线 $BASELINE_SHA（供三方合并查找旧版本内容）=="
fetch_tree "$BASELINE_SHA"
git add -A
git commit -q -m "baseline $BASELINE_SHA"

echo "== 取待检查的上游 commit $TARGET_SHA =="
if [ "$TARGET_SHA" != "$BASELINE_SHA" ]; then
  fetch_tree "$TARGET_SHA"
fi
git add -A
# --allow-empty：当 TARGET_SHA 与基线相同（或树内容恰好相同）时也要有一个独立提交，
# working tree 此时已经是目标提交的内容，apply 针对的正是这份内容
git commit -q --allow-empty -m "target $TARGET_SHA"

echo "== 三方合并应用 ${PATCH_FILE#/workspace/} =="
set +e
git apply --index --3way --whitespace=nowarn "$PATCH_FILE"
code=$?
set -e
if [ "$code" -ne 0 ]; then
  conflicted="$(git diff --name-only --diff-filter=U 2>/dev/null || true)"
  if [ -z "$conflicted" ]; then
    echo "补丁无法应用到 $TARGET_SHA（不是逐行冲突，见上面 git apply 的报错）" >&2
    exit 1
  fi
  echo "冲突文件（$(wc -l <<<"$conflicted" | tr -d ' ') 个，当前工作树未受影响，以上操作全在临时目录内）：" >&2
  sed 's/^/  /' <<<"$conflicted" >&2
  exit 1
fi
echo "干净应用：对 $TARGET_SHA 没有冲突"

if [ "${SKIP_JEST:-0}" = 1 ]; then
  echo "按 SKIP_JEST=1 跳过 jest"
  exit 0
fi
echo "== 应用后在合并树上跑 jest（复用已安装的依赖）=="
for dir in . server collector frontend; do
  ln -s "/workspace/upstream/anything-llm/$dir/node_modules" "$TMP/$dir/node_modules"
done
LOG="$(mktemp)"
set +e
npx jest --maxWorkers=2 >"$LOG" 2>&1
jest_code=$?
set -e
grep -E "^(Tests|Test Suites):|✕|FAIL" "$LOG" || true
if [ "$jest_code" -eq 0 ]; then
  echo "jest 通过"
else
  echo "jest 有失败（退出码 ${jest_code}，仅供参考，不影响本脚本的退出码）"
fi
INNER

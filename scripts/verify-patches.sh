#!/usr/bin/env bash
# 验证导出的补丁（在 ckb 隔离容器内执行）。
# 用法：
#   scripts/verify-patches.sh
#       默认四项检查：
#       1) patches/frozen.sha256 中冻结补丁（0001）的 sha256 没有变化；
#       2) 冻结补丁能干净应用到上游固定 commit 的纯净副本（只检查，内容已冻结，测试在冻结时已通过）；
#       3) patches/all.patch 与当前源码树一致（scripts/export-patches.sh --check all）；
#       4) all.patch 干净应用到另一份纯净副本后，在副本中运行全部 jest。
#   scripts/verify-patches.sh patches/0001-x.patch [...]
#       只把指定补丁按顺序应用到同一份纯净副本，然后运行 jest
#   JEST_ARGS="server/__tests__/models/apiKeys.test.js" scripts/verify-patches.sh   只运行指定测试
#   SKIP_JEST=1 scripts/verify-patches.sh                                           只检查应用，不运行 jest
# 副本复用 devbox 中已安装的依赖（以符号链接只读引用），不重新安装，也不改动 upstream/anything-llm。
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_DIR"
CHECK_ONLY=()
if [ "$#" -gt 0 ]; then
  PATCHES=("$@")
else
  echo "== 1) 冻结补丁的哈希"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -c patches/frozen.sha256
  else
    shasum -a 256 -c patches/frozen.sha256
  fi
  while read -r _ frozen; do
    [ -n "$frozen" ] && CHECK_ONLY+=("$frozen")
  done <patches/frozen.sha256
  echo "== 3) all.patch 与源码树一致"
  scripts/export-patches.sh --check all
  PATCHES=(patches/all.patch)
fi
for patch in ${CHECK_ONLY[@]+"${CHECK_ONLY[@]}"} "${PATCHES[@]}"; do
  [ -f "$patch" ] || {
    echo "补丁不存在：$patch" >&2
    exit 2
  }
done

export VERIFY_CHECK_ONLY="${CHECK_ONLY[*]:-}" JEST_ARGS="${JEST_ARGS:-}" SKIP_JEST="${SKIP_JEST:-0}"
export CKB_DX_PASSENV="VERIFY_CHECK_ONLY JEST_ARGS SKIP_JEST"
"$REPO_DIR/env/bin/dx" bash -s -- "${PATCHES[@]}" <<'INNER'
set -euo pipefail
SHA=b01447009150507ae0cfd1304e3492fcaf2a92d8
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
if [ -d /workspace/.research/anything-llm/.git ] && [ "$(git -C /workspace/.research/anything-llm rev-parse HEAD)" = "$SHA" ]; then
  git -C /workspace/.research/anything-llm archive "$SHA" | tar -x -C "$TMP"
else
  git -C "$TMP" init -q
  git -C "$TMP" -c http.version=HTTP/1.1 fetch -q --depth 1 https://github.com/Mintplex-Labs/anything-llm.git "$SHA"
  git -C "$TMP" archive FETCH_HEAD | tar -x -C "$TMP"
  rm -rf "$TMP/.git"
fi
cd "$TMP"
if [ -n "${VERIFY_CHECK_ONLY:-}" ]; then
  echo "== 2) 冻结补丁可以干净应用"
  for patch in $VERIFY_CHECK_ONLY; do
    git apply --check "/workspace/$patch"
    echo "可以干净应用（只检查）：$patch"
  done
  echo "== 4) all.patch 应用后运行 jest"
fi
for patch in "$@"; do
  git apply --check "/workspace/$patch"
  git apply "/workspace/$patch"
  echo "已干净应用：$patch"
done
if [ "${SKIP_JEST:-0}" = 1 ]; then
  echo "按 SKIP_JEST=1 跳过 jest"
  exit 0
fi
for dir in . server collector frontend; do
  ln -s "/workspace/upstream/anything-llm/$dir/node_modules" "$TMP/$dir/node_modules"
done
LOG="$(mktemp)"
set +e
# shellcheck disable=SC2086
npx jest --maxWorkers=2 $JEST_ARGS > "$LOG" 2>&1
code=$?
set -e
grep -E "^(Tests|Test Suites):|✕|FAIL" "$LOG" || true
if [ "$code" -eq 0 ]; then echo "jest 通过"; else echo "jest 失败（退出码 ${code}）"; fi
exit "$code"
INNER

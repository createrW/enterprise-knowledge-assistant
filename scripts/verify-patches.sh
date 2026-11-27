#!/usr/bin/env bash
# 验证导出的补丁：在固定 commit 的纯净上游副本上按顺序 git apply，然后在副本中运行 jest（在 ckb 隔离容器内执行）。
# 用法：
#   scripts/verify-patches.sh                         -> 应用 patches/0*.patch（按文件名顺序）并运行全部 jest
#   scripts/verify-patches.sh patches/0001-x.patch     -> 只应用指定补丁
#   JEST_ARGS="server/__tests__/models/apiKeys.test.js" scripts/verify-patches.sh   只运行指定测试
# 副本复用 devbox 中已安装的依赖（以符号链接只读引用），不重新安装，也不改动 upstream/anything-llm。
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_DIR"
if [ "$#" -gt 0 ]; then
  PATCHES=("$@")
else
  PATCHES=(patches/0*.patch)
fi
[ -e "${PATCHES[0]}" ] || { echo "没有可验证的补丁：${PATCHES[*]}" >&2; exit 2; }

"$REPO_DIR/env/bin/dx" bash -s -- "${JEST_ARGS:-}" "${PATCHES[@]}" <<'INNER'
set -euo pipefail
JEST_ARGS="$1"; shift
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
for patch in "$@"; do
  git apply --check "/workspace/$patch"
  git apply "/workspace/$patch"
  echo "已干净应用：$patch"
done
for dir in . server collector frontend; do
  ln -s "/workspace/upstream/anything-llm/$dir/node_modules" "$TMP/$dir/node_modules"
done
LOG="$(mktemp)"
set +e
# shellcheck disable=SC2086
npx jest $JEST_ARGS > "$LOG" 2>&1
code=$?
set -e
grep -E "^(Tests|Test Suites):|✕|FAIL" "$LOG" || true
[ "$code" -eq 0 ] && echo "jest 通过" || echo "jest 失败（退出码 $code）"
exit "$code"
INNER

#!/usr/bin/env bash
# 验证 devbox 镜像在不同宿主机 UID/GID（特别是 Linux/Azure Ubuntu 默认 1000:1000 与已有系统组 100）
# 下均能成功构建且容器内用户/主组名均为 dev（匹配 env/bin/dx 中的 chown dev:dev），
# 同时校验 deploy/cloud-demo/snapshot-and-reset.sh 固定的基础镜像摘要与仓库一致。
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_DIR"
export CKB_STACK="${CKB_STACK:-test}"
# shellcheck source=env/bin/_ckb_env.sh
source env/bin/_ckb_env.sh
ckb_require_vm

TEST_TAGS=(
  "ckb/devbox:test-uid-1000-1000"
  "ckb/devbox:test-uid-1000-100"
  "ckb/devbox:test-uid-501-501"
)
cleanup() {
  local tag
  for tag in "${TEST_TAGS[@]}"; do
    docker image rm -f "$tag" >/dev/null 2>&1 || true
  done
}
trap cleanup EXIT

failures=0
check() {
  local label="$1"
  shift
  if "$@"; then
    echo "  ✔ $label"
  else
    echo "  ✖ $label"
    failures=$((failures + 1))
  fi
}

verify_uid_gid() {
  local uid="$1" gid="$2" tag="$3" out=""
  echo "构建校验 DEV_UID=${uid} DEV_GID=${gid} (${tag})"
  if ! docker build --quiet \
    --build-arg "DEV_UID=${uid}" \
    --build-arg "DEV_GID=${gid}" \
    -t "$tag" env/devbox >/dev/null; then
    echo "  ✖ docker build 失败（DEV_UID=${uid} DEV_GID=${gid}）"
    failures=$((failures + 1))
    return
  fi
  out="$(docker run --rm --network none "$tag" sh -c 'printf "%s:%s:%s:%s" "$(id -u)" "$(id -g)" "$(id -nu)" "$(id -ng)"')"
  check "运行身份为 ${uid}:${gid}:dev:dev（实际 ${out}）" [ "$out" = "${uid}:${gid}:dev:dev" ]
  check "root 执行 chown dev:dev 成功" \
    docker run --rm --network none -u 0 "$tag" sh -c 'mkdir /tmp/ckb-chown-probe && chown dev:dev /tmp/ckb-chown-probe'
}

verify_uid_gid 1000 1000 "ckb/devbox:test-uid-1000-1000"
verify_uid_gid 1000 100 "ckb/devbox:test-uid-1000-100"
verify_uid_gid 501 501 "ckb/devbox:test-uid-501-501"

expected_slim_digest="$(sed -n 's|^FROM node:24-bookworm-slim@\([^[:space:]]*\)$|\1|p' services/mock-llm/Dockerfile)"
snapshot_slim_digest="$(sed -n 's|^HELPER_IMAGE="docker.io/library/node:24-bookworm-slim@\([^"]*\)"$|\1|p' deploy/cloud-demo/snapshot-and-reset.sh)"
digest_matches() {
  [ -n "$expected_slim_digest" ] && [ "$snapshot_slim_digest" = "$expected_slim_digest" ]
}
echo "校验云端沙箱快照脚本镜像摘要"
check "snapshot-and-reset.sh 摘要与 mock-llm 一致（${snapshot_slim_digest}）" digest_matches

if [ "$failures" -gt 0 ]; then
  echo "devbox UID/GID 与云端脚本校验：${failures} 项未通过" >&2
  exit 1
fi
echo "devbox UID/GID 与云端脚本校验：全部通过"

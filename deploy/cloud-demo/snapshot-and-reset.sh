#!/usr/bin/env bash
# 管理公网演示沙箱（live 栈）的“黄金数据卷快照”与“每日零 Token 成本自动重置”：
#   snapshot  停止 anythingllm 容器后对 ckb-live_app_storage 打包黄金快照并恢复运行
#   reset     将 ckb-live_app_storage 恢复到黄金快照状态，清除访客产生的对话、上传与工具日志
# 用法：
#   deploy/cloud-demo/snapshot-and-reset.sh snapshot
#   deploy/cloud-demo/snapshot-and-reset.sh reset
set -euo pipefail

ACTION="${1:-}"
case "$ACTION" in
  snapshot | reset) ;;
  *)
    echo "用法：$0 <snapshot|reset>" >&2
    exit 2
    ;;
esac

export CKB_RUNTIME="${CKB_RUNTIME:-docker}"
export CKB_STACK=live
export CKB_TRUST_PROXY="${CKB_TRUST_PROXY:-1}"
export CKB_PUBLIC_DEMO="${CKB_PUBLIC_DEMO:-1}"

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=env/bin/_ckb_env.sh
source "$REPO_DIR/env/bin/_ckb_env.sh"
ckb_require_vm
ckb_verify_container_stack

SNAPSHOT_DIR="${CKB_SANDBOX_SNAPSHOT_DIR:-/var/lib/ckb-sandbox}"
SNAPSHOT_FILE="${SNAPSHOT_DIR}/ckb-live-golden.tar.gz"
HELPER_IMAGE="docker.io/library/node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530"

if [ "$ACTION" = "snapshot" ]; then
  mkdir -p "$SNAPSHOT_DIR"
  echo "[snapshot] 暂停 ${CKB_APP_CONTAINER} 以确保 SQLite 与 LanceDB 快照一致性..."
  ckb_app_compose stop anythingllm

  tmp_archive="${SNAPSHOT_FILE}.tmp.$$"
  docker run --rm \
    -u "$(id -u):$(id -g)" \
    -v "${CKB_APP_VOLUME}:/vol:ro" \
    -v "${SNAPSHOT_DIR}:/out" \
    "$HELPER_IMAGE" \
    tar -czf "/out/$(basename "$tmp_archive")" -C /vol .
  mv -f "$tmp_archive" "$SNAPSHOT_FILE"
  chmod 600 "$SNAPSHOT_FILE" || true

  echo "[snapshot] 重新启动 ${CKB_APP_CONTAINER}..."
  ckb_app_compose start anythingllm
  ckb_wait_app_ready 120
  ls -lh "$SNAPSHOT_FILE"
  echo "[snapshot] 黄金快照已保存：${SNAPSHOT_FILE}"
  exit 0
fi

# ACTION = reset
if [ ! -f "$SNAPSHOT_FILE" ]; then
  echo "未找到黄金快照 ${SNAPSHOT_FILE}；请先完成初始化与播种后执行 '$0 snapshot'" >&2
  exit 1
fi

echo "[reset] 开始重置公网沙箱卷 ${CKB_APP_VOLUME}（恢复自 ${SNAPSHOT_FILE}）..."
ckb_app_compose stop anythingllm

docker run --rm \
  -u root \
  -v "${CKB_APP_VOLUME}:/vol" \
  -v "${SNAPSHOT_DIR}:/in:ro" \
  "$HELPER_IMAGE" \
  bash -c '
    set -euo pipefail
    find /vol -mindepth 1 -maxdepth 1 -exec rm -rf {} +
    tar -xzf "/in/'"$(basename "$SNAPSHOT_FILE")"'" -C /vol
  '

ckb_app_compose start anythingllm
if ! ckb_wait_app_ready 120; then
  echo "[reset] AnythingLLM 在 120 秒内未就绪，请检查 docker logs ${CKB_APP_CONTAINER}" >&2
  exit 1
fi
echo "[reset] 公网演示沙箱已完成每日重置并恢复健康：${CKB_APP_HOST_URL}/api/ready"

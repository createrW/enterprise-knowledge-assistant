#!/usr/bin/env bash
# 重启恢复（U7）：在嵌入进行中重启 anythingllm 容器；任务在重启后完成，并且没有重复或孤儿 chunk
# （每次尝试前按 targetDocId 清理，被打断的尝试不计入次数）。
# 用法：tests/e2e/restart-recovery.sh   （需要应用栈已启动并播种：env/bin/app-up 与 env/bin/seed）
# 任何一步失败（含重启后应用未就绪），都会按状态文件清理已创建的工作区、key 与 mock 故障。
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_DIR"
# shellcheck source=env/bin/_ckb_env.sh
source env/bin/_ckb_env.sh
ckb_require_vm
ckb_lock
ckb_check_ckb_env env/ckb.env
set -a
# shellcheck source=/dev/null
source env/ckb.env
set +a
export CKB_BASE_URL="${CKB_BASE_URL:-http://anythingllm:3001}"
export CKB_MOCK_A_URL="${CKB_MOCK_A_URL:-http://mock-llm-a:8080}"
export CKB_MOCK_B_URL="${CKB_MOCK_B_URL:-http://mock-llm-b:8080}"
export CKB_DX_PASSENV="CKB_BASE_URL CKB_MOCK_A_URL CKB_MOCK_B_URL CKB_MOCK_TEST_TOKEN CKB_ADMIN_USERNAME CKB_ADMIN_PASSWORD CKB_ALICE_PASSWORD CKB_BOB_PASSWORD"

mkdir -p .research/_work
STATE=".research/_work/restart-recovery-state.json"
rm -f "$STATE"
phase() { env/bin/dx node tests/e2e/lib/restart-phase.mjs "$1" "/workspace/$STATE" </dev/null; }

# verify 自己负责清理；在它之前的任何失败由这里补做清理（prepare 失败时已自行回滚，状态文件不存在则跳过）
verified=0
on_exit() {
  local code=$?
  if [ "$verified" = 0 ] && [ -f "$STATE" ]; then
    echo "重启恢复未完成，清理已创建的资源..." >&2
    phase cleanup || echo "清理失败：状态文件保留在 $STATE，可执行 env/bin/dx node tests/e2e/lib/restart-phase.mjs cleanup /workspace/$STATE" >&2
  fi
  exit "$code"
}
trap on_exit EXIT

phase prepare

echo "重启 anythingllm 容器..."
ckb_app_compose restart anythingllm >/dev/null
if ! ckb_wait_app_ready 180; then
  echo "重启后 AnythingLLM 在 180 秒内未就绪，最近日志：" >&2
  ckb_app_compose logs --tail 60 anythingllm >&2 || true
  exit 1
fi

verified=1
phase verify

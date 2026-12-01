#!/usr/bin/env bash
# 删除工作区或清空其向量库时索引尝试正在进行（spec-debug 回归）：嵌入请求被 mock 延迟期间，
#   delete（默认）、v1、admin：分别经网页接口、/v1 接口、管理接口删除工作区；尝试结束后 LanceDB 中不得出现
#                  该工作区的表（任何版本都不能再读出文档正文），也不得留下该文档的向量缓存；
#   reset：清空工作区的向量库（reset-vector-db）；尝试结束后工作区中不得重新出现这份文档、LanceDB 中不得有它的向量，
#          这次任务以取消结束。
# 用法：tests/e2e/workspace-delete-during-indexing.sh [delete|v1|admin|reset]   （需要应用栈已启动：env/bin/app-up）
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_DIR"
export CKB_STACK="${CKB_STACK:-test}"
# shellcheck source=env/bin/_ckb_env.sh
source env/bin/_ckb_env.sh
ckb_require_vm
ckb_require_destructive_stack
ckb_lock
ckb_check_ckb_env "$CKB_CKB_ENV_FILE"
set -a
# shellcheck source=/dev/null
source "$CKB_CKB_ENV_FILE"
set +a
export CKB_BASE_URL="${CKB_BASE_URL:-http://anythingllm:3001}"
export CKB_MOCK_A_URL="${CKB_MOCK_A_URL:-http://mock-llm-a:8080}"
export CKB_MOCK_B_URL="${CKB_MOCK_B_URL:-http://mock-llm-b:8080}"
export CKB_DX_PASSENV="CKB_STACK CKB_BASE_URL CKB_MOCK_A_URL CKB_MOCK_B_URL CKB_MOCK_TEST_TOKEN CKB_ADMIN_USERNAME CKB_ADMIN_PASSWORD CKB_ALICE_PASSWORD CKB_BOB_PASSWORD"

APP="$CKB_APP_CONTAINER"
MODE="${1:-delete}"
case "$MODE" in
  delete | v1 | admin | reset) ;;
  *)
    echo "用法：tests/e2e/workspace-delete-during-indexing.sh [delete|v1|admin|reset]" >&2
    exit 2
    ;;
esac
mkdir -p .research/_work
STATE=".research/_work/delete-during-indexing-state.json"
rm -f "$STATE"
phase() { env/bin/dx node tests/e2e/lib/delete-during-indexing.mjs "$1" "/workspace/$STATE" "$MODE" </dev/null; }
# 从 key=value 行中取值
kv() { grep -m1 "^$1=" <<<"$2" | cut -d= -f2-; }
on_exit() {
  local code=$?
  if [ -f "$STATE" ]; then phase cleanup || echo "清理失败：状态文件保留在 ${STATE}" >&2; fi
  exit "$code"
}
trap on_exit EXIT

if ! ckb_wait_app_ready 180; then
  echo "AnythingLLM 未就绪：先运行 env/bin/app-up" >&2
  exit 1
fi

since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
state="$(phase prepare)"
slug="$(kv slug "$state")"
marker="$(kv marker "$state")"
docpath="$(kv docpath "$state")"
job_id="$(kv jobId "$state")"
delay_ms="$(kv delayMs "$state")"
echo "工作区 ${slug} 的任务 ${job_id} 正在等待嵌入（mock 延迟 ${delay_ms}ms）"
phase remove

# 等这次尝试结束。delete：工作区删除后任务行随之删除，worker 以“取消”结束这次尝试并记一行日志；
# reset：工作区还在，经接口轮询任务状态，直到进入终态（worker 成功时不记日志）
deadline=$((SECONDS + delay_ms / 1000 + 45))
finished=0
while [ "$SECONDS" -lt "$deadline" ]; do
  if [ "$MODE" != reset ]; then
    logs="$(docker logs --since "$since" "$APP" 2>&1)"
    if grep -qE "Job ${job_id} (cancelled|attempt)" <<<"$logs"; then
      finished=1
      break
    fi
  else
    status="$(kv jobStatus "$(phase inspect)")"
    case "$status" in
      succeeded | failed | cancelled | none)
        finished=1
        break
        ;;
    esac
  fi
  sleep 2
done
if [ "$finished" != 1 ]; then
  echo "任务 ${job_id} 的尝试在等待时间内没有结束" >&2
  exit 1
fi
sleep 2

result="$(docker exec -i -w /app/server "$APP" node - "$slug" "$marker" "$docpath" <tests/e2e/lib/lance-inspect.cjs)"
echo "LanceDB 与向量缓存：$(head -1 <<<"$result")"
failures=0
if [ "$(kv exists "$result")" != false ]; then
  echo "✖ ${slug} 在 LanceDB 中仍有表（当前行数 $(kv liveRows "$result")，版本数 $(kv versions "$result")，任一版本含正文：$(kv markerInAnyVersion "$result")）" >&2
  failures=$((failures + 1))
else
  echo "✔ LanceDB 中没有 ${slug} 的表"
fi
if [ "$MODE" = reset ]; then
  after="$(phase inspect)"
  if [ "$(kv documents "$after")" != 0 ]; then
    echo "✖ 清空向量库之后，这份文档又出现在工作区中（活动文档 $(kv documents "$after") 份）" >&2
    failures=$((failures + 1))
  else
    echo "✔ 清空之后工作区中没有重新出现这份文档"
  fi
  if [ "$(kv jobStatus "$after")" != cancelled ]; then
    echo "✖ 进行中的任务没有被取消（状态 $(kv jobStatus "$after")）" >&2
    failures=$((failures + 1))
  else
    echo "✔ 进行中的任务以取消结束"
  fi
fi
if [ "$(kv vectorCache "$result")" != false ]; then
  echo "✖ 已删除工作区的文档仍有向量缓存（含正文）" >&2
  failures=$((failures + 1))
else
  echo "✔ 没有留下该文档的向量缓存"
fi
if [ "$failures" -gt 0 ]; then
  echo "删除竞态测试（${MODE}）：${failures} 项失败" >&2
  exit 1
fi
echo "删除竞态测试（${MODE}）：全部通过"

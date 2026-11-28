#!/usr/bin/env bash
# 入口脚本 env/app/entrypoint.sh 的监督逻辑（U11，KTD15）：用替身子进程验证停止信号的转发顺序、退出码，
# 以及“任一子进程退出就整体退出”。不需要应用栈；在 devbox 中运行（bash 5.2，与应用镜像的主版本相同）。
# 用法：tests/e2e/entrypoint-supervise.sh
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_DIR"
if [ "${CKB_IN_DEVBOX:-0}" != 1 ]; then
  exec "$REPO_DIR/env/bin/dx" env CKB_IN_DEVBOX=1 bash /workspace/tests/e2e/entrypoint-supervise.sh </dev/null
fi

# 打开作业控制：否则非交互 shell 的后台命令启动时就忽略 SIGINT，入口脚本无法捕获它
# （容器里入口脚本由 tini 启动，没有这个问题）。后台作业因此各自成一个进程组。
set -m

WORK="$(mktemp -d)"
cleanup() {
  [ -z "${entry_pid:-}" ] || kill -KILL "$entry_pid" 2>/dev/null || true
  pkill -KILL -f "entrypoint-stub.mjs" 2>/dev/null || true
  rm -rf "${WORK:?}"
}
trap cleanup EXIT
STUB="$REPO_DIR/tests/e2e/lib/entrypoint-stub.mjs"
EVENTS="$WORK/events"
failures=0

# 后台启动入口脚本的监督部分，子进程换成替身。第三个参数：启动子进程后、进入监督循环之前等待的秒数
start_entrypoint() {
  : >"$EVENTS"
  CKB_ENTRYPOINT_SOURCE_ONLY=1 STUB="$STUB" EVENTS="$EVENTS" SERVER_OPTS="$1" COLLECTOR_OPTS="$2" \
    PRE_SUPERVISE_SLEEP="${3:-0}" bash -c '
      source env/app/entrypoint.sh
      start_children() {
        node "$STUB" server "$EVENTS" "$SERVER_OPTS" &
        server_pid=$!
        node "$STUB" collector "$EVENTS" "$COLLECTOR_OPTS" &
        collector_pid=$!
        sleep "$PRE_SUPERVISE_SLEEP"
      }
      run_supervised
    ' 2>"$WORK/stderr" &
  entry_pid=$!
  started_at=$(date +%s%3N)
  for _ in $(seq 1 100); do
    [ "$(grep -c " start " "$EVENTS" 2>/dev/null || true)" -ge 2 ] && return 0
    sleep 0.05
  done
}

# 等入口脚本退出（最多 15 秒），退出码写入 entry_code，耗时写入 elapsed_ms
wait_entrypoint() {
  for _ in $(seq 1 300); do
    kill -0 "$entry_pid" 2>/dev/null || break
    sleep 0.05
  done
  if kill -0 "$entry_pid" 2>/dev/null; then
    kill -KILL "$entry_pid" 2>/dev/null || true
    entry_code=timeout
  else
    entry_code=0
    wait "$entry_pid" || entry_code=$?
  fi
  elapsed_ms=$(($(date +%s%3N) - started_at))
  entry_pid=""
}

pid_of() { awk -v n="$1" '$2 == n && $3 == "start" { print $4 }' "$EVENTS"; }
line_of() { grep -n " $1 $2" "$EVENTS" | head -1 | cut -d: -f1; }

check() {
  local label="$1"
  shift
  if "$@"; then
    echo "  ✔ $label"
  else
    echo "  ✖ $label"
    echo "    事件："; sed 's/^/      /' "$EVENTS"
    echo "    入口日志："; sed 's/^/      /' "$WORK/stderr"
    failures=$((failures + 1))
  fi
}
before() { [ -n "$(line_of "$1" "$2")" ] && [ -n "$(line_of "$3" "$4")" ] && [ "$(line_of "$1" "$2")" -lt "$(line_of "$3" "$4")" ]; }

echo "1. 请求停止（TERM）：先停服务端并等它退出，再停 collector，以服务端的退出码 0 退出"
start_entrypoint '{"termDelayMs":1500}' '{"termExitCode":143}'
kill -TERM "$entry_pid"
wait_entrypoint
check "退出码 0（实际 ${entry_code}）" [ "$entry_code" = 0 ]
check "服务端先收到 TERM，退出之后 collector 才收到" before "server" "exit 0" "collector" "got SIGTERM"
check "等待了服务端的优雅停止（${elapsed_ms}ms ≥ 1500）" [ "$elapsed_ms" -ge 1500 ]
check "collector 只收到一次 TERM" [ "$(grep -c "collector got" "$EVENTS")" = 1 ]

echo "2. 请求停止（INT）：同样的顺序，服务端收到的是 INT"
start_entrypoint '{"termDelayMs":200}' '{}'
kill -INT "$entry_pid"
wait_entrypoint
check "退出码 0（实际 ${entry_code}）" [ "$entry_code" = 0 ]
check "服务端收到 INT" grep -q "server got SIGINT 1" "$EVENTS"

echo "3. collector 崩溃（退出码 3）：服务端收到 TERM，以 collector 的退出码退出"
start_entrypoint '{"termDelayMs":300}' '{"exitAfterMs":500,"exitCode":3}'
wait_entrypoint
check "退出码 3（实际 ${entry_code}）" [ "$entry_code" = 3 ]
check "collector 退出之后服务端收到 TERM" before "collector" "exit 3" "server" "got SIGTERM"

echo "4. 服务端失去租约（退出码 75）：collector 收到 TERM，以 75 退出"
start_entrypoint '{"exitAfterMs":500,"exitCode":75}' '{}'
wait_entrypoint
check "退出码 75（实际 ${entry_code}）" [ "$entry_code" = 75 ]
check "collector 收到 TERM" grep -q "collector got SIGTERM" "$EVENTS"

echo "5. collector 被 SIGKILL：以 137 退出，服务端收到 TERM"
start_entrypoint '{"termDelayMs":100}' '{}'
kill -KILL "$(pid_of collector)"
wait_entrypoint
check "退出码 137（实际 ${entry_code}）" [ "$entry_code" = 137 ]
check "服务端收到 TERM" grep -q "server got SIGTERM" "$EVENTS"

echo "6. 子进程在进入监督循环之前就已退出并被回收：不会漏掉"
# 启动后等 1 秒再进入监督循环，collector 此时早已退出并被 bash 回收（wait -n 会跳过这样的子进程）
start_entrypoint '{}' '{"exitAfterMs":0,"exitCode":4}' 1
wait_entrypoint
check "退出码 4（实际 ${entry_code}）" [ "$entry_code" = 4 ]
check "没有卡住（${elapsed_ms}ms < 5000）" [ "$elapsed_ms" -lt 5000 ]

echo "7. 停止过程中再次收到 TERM：转发给服务端，服务端立即退出"
start_entrypoint '{"termDelayMs":5000,"secondSignalExitCode":1}' '{}'
kill -TERM "$entry_pid"
sleep 0.5
kill -TERM "$entry_pid"
wait_entrypoint
check "服务端收到第二次 TERM 并立即退出" grep -q "server exit-now" "$EVENTS"
check "以服务端的退出码 1 退出（实际 ${entry_code}）" [ "$entry_code" = 1 ]
check "没有等满 5 秒（${elapsed_ms}ms）" [ "$elapsed_ms" -lt 4000 ]

echo "8. collector 未处理信号（与真实 collector 一致）：请求停止时它的 143 不影响退出码"
start_entrypoint '{"termDelayMs":100}' '{"handleSignals":false}'
kill -TERM "$entry_pid"
wait_entrypoint
check "退出码 0（实际 ${entry_code}）" [ "$entry_code" = 0 ]
check "入口日志记下 collector 的 143" grep -q "collector 已退出（退出码 143）" "$WORK/stderr"

if [ "$failures" -gt 0 ]; then
  echo "入口脚本监督测试：$failures 项失败" >&2
  exit 1
fi
echo "入口脚本监督测试：全部通过"

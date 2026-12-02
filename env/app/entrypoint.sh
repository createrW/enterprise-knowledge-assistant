#!/usr/bin/env bash
# 本项目的应用入口（KTD15）。compose.app.yml 用 entrypoint 覆盖上游的 docker/docker-entrypoint.sh（上游文件不改），
# 迁移与进程启动的命令与上游一致，差别在信号与子进程的处理：
#   - 捕获 TERM 与 INT，先只转发给服务端：服务端优雅停止时可能还在等 collector 处理进行中的上传，
#     所以等服务端退出后再停 collector；请求停止时以服务端的退出码退出（优雅停止为 0）。
#   - 任一子进程自行退出（崩溃、失去租约等），就向另一个转发 TERM、等待其结束，并以先退出者的退出码退出，
#     由编排的重启策略拉起；collector 崩溃同样让容器退出，而不是在没有 collector 的状态下继续运行。
#   - 不用 wait -n 等待：bash 5.2 中已退出并被回收的子进程会被 wait -n 跳过（报 no such job），
#     子进程若在进入 wait -n 之前退出就会被漏掉。监督循环用 kill -0 判断存活、用 wait <pid> 取回退出码。
# 编排需要 init: true：tini 作为 1 号进程回收僵尸进程，并把停止信号转给本脚本。
# 测试（tests/e2e/entrypoint-supervise.sh）以 CKB_ENTRYPOINT_SOURCE_ONLY=1 引入本文件，替换 start_children 后调用 run_supervised。
set -euo pipefail

server_pid=""
collector_pid=""
stop_requested=""
reaped_code=0

log() { printf '[entrypoint] %s\n' "$*" >&2; }

alive() { [ -n "$1" ] && kill -0 "$1" 2>/dev/null; }

run_migrations() {
  if [ -z "${STORAGE_DIR:-}" ]; then
    log "STORAGE_DIR 未设置：数据不会持久化，拒绝启动（退出码 78）"
    exit 78
  fi
  cd /app/server
  # 关闭 Prisma CLI 遥测（与上游一致）
  export CHECKPOINT_DISABLE=1
  # 有待执行的迁移时先生成数据库快照，保留最近 5 份（KTD16）；快照失败就不迁移
  local snapshot_script
  snapshot_script="$(dirname "${BASH_SOURCE[0]}")/premigrate-snapshot.cjs"
  if [ ! -f "$snapshot_script" ]; then
    log "缺少 ${snapshot_script}：编排没有挂载 env/app 目录（容器按旧配置创建），先执行 env/bin/app-up 重新创建容器（退出码 78）"
    exit 78
  fi
  npx prisma generate --schema=./prisma/schema.prisma
  local snap_out=""
  if ! snap_out="$(node "$snapshot_script" ./prisma/migrations 2>&1)"; then
    printf '%s\n' "$snap_out" >&2
    return 1
  fi
  printf '%s\n' "$snap_out" >&2
  if grep -qF "没有待执行的迁移，不需要快照" <<<"$snap_out"; then
    log "无待执行迁移，跳过 prisma migrate deploy（避免 WAL 只读探测触发 SQLITE_BUSY）"
  else
    npx prisma migrate deploy --schema=./prisma/schema.prisma
  fi
}

# 工作目录与上游入口一致：服务端在 /app/server，collector 在 /app（镜像的工作目录）。
# collector 按当前目录加载 .env，若在 /app/server 下启动会读进服务端的配置与密钥。
# exec 让子 shell 直接变成 node，$! 就是 node 的进程号，信号直达。
start_children() {
  (cd /app/server && exec node /app/server/index.js) &
  server_pid=$!
  (cd /app && exec node /app/collector/index.js) &
  collector_pid=$!
}

# 等待子进程退出，退出码写入 reaped_code。被捕获的信号打断时继续等待。
# wait 返回大于 128 且子进程已退出时有两种可能：子进程确实被信号结束，或者只是 wait 被信号打断、
# 子进程恰好同时退出。再 wait 一次：返回 127（已不是本 shell 的子进程）说明上一次就是真实退出码。
reap() {
  local pid="$1" code again
  while :; do
    code=0
    wait "$pid" 2>/dev/null || code=$?
    if alive "$pid"; then continue; fi
    if [ "$code" -gt 128 ]; then
      again=0
      wait "$pid" 2>/dev/null || again=$?
      if [ "$again" -ne 127 ]; then code=$again; fi
    fi
    reaped_code=$code
    return 0
  done
}

on_signal() {
  local sig="$1"
  if [ -z "$stop_requested" ]; then
    stop_requested="$sig"
    log "收到 SIG${sig}：先停止服务端并等待它优雅退出，然后停止 collector"
  else
    log "再次收到 SIG${sig}：转发给仍在运行的进程"
  fi
  if alive "$server_pid"; then
    kill "-$sig" "$server_pid" 2>/dev/null || true
  elif alive "$collector_pid"; then
    kill -TERM "$collector_pid" 2>/dev/null || true
  fi
}

supervise() {
  # 每秒检查一次两个子进程是否都在；sleep 放到后台再 wait，停止信号可以立即打断等待
  while alive "$server_pid" && alive "$collector_pid"; do
    sleep 1 &
    wait "$!" 2>/dev/null || true
  done

  local first first_code other other_pid other_code
  if ! alive "$server_pid"; then
    first=server
    reap "$server_pid"
    other=collector
    other_pid=$collector_pid
  else
    first=collector
    reap "$collector_pid"
    other=server
    other_pid=$server_pid
  fi
  first_code=$reaped_code
  if [ -n "$stop_requested" ]; then
    log "$first 已退出（退出码 ${first_code}），停止 $other"
  else
    log "$first 意外退出（退出码 ${first_code}），停止 $other 后退出，由重启策略拉起"
  fi
  if alive "$other_pid"; then kill -TERM "$other_pid" 2>/dev/null || true; fi
  reap "$other_pid"
  other_code=$reaped_code
  log "$other 已退出（退出码 ${other_code}）"

  # 请求停止：以服务端的退出码退出（collector 被 TERM 结束的 143 是预期的）
  if [ -n "$stop_requested" ]; then
    if [ "$first" = server ]; then exit "$first_code"; fi
    exit "$other_code"
  fi
  exit "$first_code"
}

run_supervised() {
  trap 'on_signal TERM' TERM
  trap 'on_signal INT' INT
  start_children
  log "已启动服务端（pid ${server_pid}）与 collector（pid ${collector_pid}）"
  supervise
}

main() {
  run_migrations
  run_supervised
}

if [ "${CKB_ENTRYPOINT_SOURCE_ONLY:-0}" != 1 ]; then
  main "$@"
fi

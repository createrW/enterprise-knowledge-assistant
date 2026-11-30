#!/usr/bin/env bash
# 评测 mock 自测：在一次性的 compose 项目 ckb-eval-selftest 中起一套全新的应用栈，用主机上的 node 跑评测运行器，
# 然后无论成功失败都 down -v 并确认没有残留。不调用 env/bin 下的任何脚本，不触碰共享的 ckb 项目。
# 退出码：沿用运行器（0 通过 / 1 质量未达标 / 2 基础设施失败）；栈起不来或清理后仍有残留时为 2。
# 产物：eval/reports/mock-selftest-<UTC 时间>/（report.json、report.md、run.log、selftest.txt）。
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
PROJECT="ckb-eval-selftest"
PORT="${EVAL_SELFTEST_PORT:-13190}"
GEN="$HERE/.generated"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
REPORT_DIR="${EVAL_REPORT_DIR:-$REPO/eval/reports/mock-selftest-$STAMP}"
EVIDENCE="$REPORT_DIR/selftest.txt"
export DOCKER_CONTEXT="${EVAL_DOCKER_CONTEXT:-colima-ckb}"

FINAL=2
say() { printf '[selftest] %s\n' "$*" | tee -a "$EVIDENCE"; }
compose() { docker compose -p "$PROJECT" -f "$HERE/compose.yml" --env-file "$GEN/compose.env" "$@"; }
secret() { node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"; }
residue() {
  {
    docker ps -a --filter "name=$PROJECT" --format 'container {{.Names}}'
    docker network ls --filter "name=$PROJECT" --format 'network {{.Name}}'
    docker volume ls --filter "name=$PROJECT" --format 'volume {{.Name}}'
  } | sed '/^$/d'
}

mkdir -p "$REPORT_DIR"
: >"$EVIDENCE"
if [ -n "$(residue)" ]; then
  say "已存在 $PROJECT 的资源，拒绝在其上运行（先执行 docker compose -p $PROJECT -f eval/selftest/compose.yml down -v）："
  residue | tee -a "$EVIDENCE"
  exit 2
fi
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  say "主机端口 127.0.0.1:$PORT 已被占用，改用 EVAL_SELFTEST_PORT 指定其他端口"
  exit 2
fi

# 每次运行都现生成全部密钥与令牌，只写入 .generated/（已被 git 忽略），清理时删除
rm -rf "$GEN"
umask 077
mkdir -p "$GEN/payload/app/server"
MCP_RD="$(secret)"
MCP_FI="$(secret)"
ADMIN_PASSWORD="$(secret)"
cat >"$GEN/compose.env" <<EOF
EVAL_METRICS_TOKEN=$(secret)
EVAL_MOCK_TEST_TOKEN=$(secret)
EVAL_MCP_TOKEN_RD=$MCP_RD
EVAL_MCP_TOKEN_FI=$MCP_FI
EVAL_SELFTEST_PORT=$PORT
EOF
cat >"$GEN/payload/app/server/.env" <<EOF
SERVER_PORT=3001
STORAGE_DIR="/app/server/storage"
JWT_SECRET="$(secret)"
SIG_KEY="$(secret)"
SIG_SALT="$(secret)"
DISABLE_TELEMETRY="true"
LLM_PROVIDER="generic-openai"
GENERIC_OPEN_AI_BASE_PATH="http://mock-llm-a:8080/v1"
GENERIC_OPEN_AI_MODEL_PREF="ckb-alpha"
GENERIC_OPEN_AI_MODEL_TOKEN_LIMIT=8192
GENERIC_OPEN_AI_API_KEY="mock-key"
LITE_LLM_BASE_PATH="http://mock-llm-b:8080/v1"
LITE_LLM_MODEL_PREF="ckb-beta"
LITE_LLM_MODEL_TOKEN_LIMIT=8192
LITE_LLM_API_KEY="mock-key"
EMBEDDING_ENGINE="generic-openai"
EMBEDDING_BASE_PATH="http://mock-llm-a:8080/v1"
EMBEDDING_MODEL_PREF="ckb-embed"
EMBEDDING_MODEL_MAX_CHUNK_LENGTH=1000
GENERIC_OPEN_AI_EMBEDDING_API_KEY="mock-key"
VECTOR_DB="lancedb"
EOF
umask 022
mkdir -p "$GEN/payload/app/ckb"
cp "$REPO/env/app/entrypoint.sh" "$REPO/env/app/premigrate-snapshot.cjs" "$GEN/payload/app/ckb/"

on_exit() {
  set +e
  if [ "$FINAL" -ne 0 ] && [ -f "$GEN/compose.env" ]; then
    local applog="${TMPDIR:-/tmp}/ckb-eval-selftest-$STAMP-app.log"
    compose logs --no-color --tail 300 anythingllm >"$applog" 2>&1
    say "应用日志（最后 300 行，未入库）：$applog"
  fi
  say "清理：docker compose -p $PROJECT -f eval/selftest/compose.yml down -v --remove-orphans"
  compose down -v --remove-orphans >>"$EVIDENCE" 2>&1 || say "down 返回非零"
  rm -rf "$GEN"
  local left
  left="$(residue)"
  if [ -n "$left" ]; then
    say "清理后仍有残留："
    printf '%s\n' "$left" | tee -a "$EVIDENCE"
    FINAL=2
  else
    say "残留检查：docker ps -a / docker network ls / docker volume ls 中没有 $PROJECT* 资源"
  fi
  say "最终退出码：$FINAL"
  exit "$FINAL"
}
trap on_exit EXIT

say "Docker context：${DOCKER_CONTEXT}；compose 项目：${PROJECT}；git HEAD：$(git -C "$REPO" rev-parse --short HEAD)；主机 node：$(node -v)"
for image in ckb/anythingllm:local ckb/mock-llm:local ckb/mock-mcp:local; do
  say "镜像 ${image}：$(docker image inspect --format '{{.Id}}' "$image")"
done

say "创建容器（不启动）"
compose create >>"$EVIDENCE" 2>&1
APP_CID="$(compose ps -a -q anythingllm)"
# 只打包文件条目（不含目录条目），避免改动镜像中 /app 与 /app/server 的属主；--no-xattrs 去掉 macOS 扩展属性
tar -C "$GEN/payload" --no-xattrs --no-mac-metadata --uid 501 --gid 501 -cf - \
  app/ckb/entrypoint.sh app/ckb/premigrate-snapshot.cjs app/server/.env | docker cp -a - "$APP_CID:/"
say "已拷入入口脚本与新生成的 .env，启动并等待 /api/ready"
if ! compose up -d --no-recreate --wait --wait-timeout 300 >>"$EVIDENCE" 2>&1; then
  say "应用栈没有在 300 秒内就绪"
  exit 2
fi
say "就绪检查：GET http://127.0.0.1:$PORT/api/ready -> HTTP $(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/ready")"

say "运行评测：EVAL_MODE=mock node eval/lib/runner.mjs（报告目录 ${REPORT_DIR#"$REPO"/}）"
set +e
EVAL_MODE=mock \
  EVAL_BASE_URL="http://127.0.0.1:$PORT" \
  EVAL_ADMIN_PASSWORD="$ADMIN_PASSWORD" \
  EVAL_BOOTSTRAP_MULTI_USER=1 \
  EVAL_MCP_TOKEN_RD="$MCP_RD" \
  EVAL_MCP_TOKEN_FI="$MCP_FI" \
  EVAL_REPORT_DIR="$REPORT_DIR" \
  node "$REPO/eval/lib/runner.mjs" 2>&1 | tee "$REPORT_DIR/run.log"
FINAL="${PIPESTATUS[0]}"
set -e
say "运行器退出码：$FINAL"

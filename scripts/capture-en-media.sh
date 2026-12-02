#!/usr/bin/env bash
# 在隔离的全英文 test 栈上录制分角色慢节奏 MP4 实操视频（含过场切入动画）并更新英文配图。
# 用法：scripts/capture-en-media.sh [--no-reset]
set -euo pipefail

PW_IMAGE="mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579"
RESET=1
if [ "${1:-}" = "--no-reset" ]; then
  RESET=0
fi

export CKB_STACK=test
export CKB_MCP_LANG=en
export CKB_MOCK_STYLE=structured
export CKB_AUTO_APPROVE_TOOLS=1
CKB_MODEL_LABELS="$(printf '%s' '{"generic-openai":"Self-Hosted","litellm":"LiteLLM","anthropic":"Claude"}')"
export CKB_MODEL_LABELS

# shellcheck source=env/bin/_ckb_env.sh
source "$(dirname "${BASH_SOURCE[0]}")/../env/bin/_ckb_env.sh"
ckb_require_vm
ckb_require_destructive_stack

if [ "$RESET" = 1 ]; then
  "$CKB_ENV_DIR/bin/app-down"
  docker volume rm -f "$CKB_APP_VOLUME" >/dev/null 2>&1 || true
  "$CKB_ENV_DIR/bin/app-up"
  "$CKB_ENV_DIR/bin/seed" --lang=en
  "$CKB_ENV_DIR/bin/seed" --corpus=abc-v1-en --lang=en
else
  ckb_wait_app_ready 60
fi

ckb_check_ckb_env "$CKB_CKB_ENV_FILE"
set -a
# shellcheck source=/dev/null
source "$CKB_CKB_ENV_FILE"
set +a

if ! docker volume inspect ckb_pw_nm >/dev/null 2>&1; then
  docker volume create ckb_pw_nm >/dev/null
  docker run --rm -u root -v ckb_pw_nm:/pw_nm "$PW_IMAGE" \
    chown "${CKB_UID}:${CKB_GID}" /pw_nm >/dev/null
fi

mkdir -p "$CKB_REPO_DIR/.research/_work/en-video-raw" \
  "$CKB_REPO_DIR/docs/validation/ui/en"

docker run --rm --ipc=host \
  --user "${CKB_UID}:${CKB_GID}" \
  --network "$CKB_NET_NAME" \
  -v "$CKB_REPO_DIR:/workspace" \
  -v ckb_pw_nm:/workspace/tests/browser/node_modules \
  -w /workspace/tests/browser \
  -e HOME=/tmp \
  -e CKB_BASE_URL="http://anythingllm:3001" \
  -e CKB_MOCK_A_URL="http://mock-llm-a:8080" \
  -e CKB_MOCK_B_URL="http://mock-llm-b:8080" \
  -e CKB_MOCK_C_URL="http://mock-llm-c:8080" \
  -e CKB_ADMIN_USERNAME \
  -e CKB_ADMIN_PASSWORD \
  -e CKB_ALICE_PASSWORD \
  -e CKB_BOB_PASSWORD \
  -e CKB_MOCK_TEST_TOKEN \
  "$PW_IMAGE" \
  bash -lc '
    set -euo pipefail
    if [ ! -d node_modules/@playwright/test ]; then
      npm ci --no-audit --no-fund
    fi
    node capture-en-media.mjs
  '

# shellcheck disable=SC2016
"$CKB_ENV_DIR/bin/dx" bash -lc '
  set -euo pipefail
  if ! PYTHONPATH=/home/dev/.local/py /opt/ckb-py/bin/python -c "import imageio_ffmpeg" >/dev/null 2>&1; then
    /opt/ckb-py/bin/pip install --target /home/dev/.local/py -q imageio-ffmpeg
  fi
  FFMPEG="$(PYTHONPATH=/home/dev/.local/py /opt/ckb-py/bin/python -c "import imageio_ffmpeg as f; print(f.get_ffmpeg_exe())")"
  for name in demo-user-rd demo-role-finance demo-admin-ops; do
    "$FFMPEG" -y -i ".research/_work/en-video-raw/${name}.webm" \
      -c:v libx264 -preset medium -crf 20 -pix_fmt yuv420p \
      -movflags +faststart \
      "docs/validation/ui/en/${name}.mp4"
    "$FFMPEG" -i "docs/validation/ui/en/${name}.mp4" 2>&1 | grep -E "Duration:|Stream #0:0" || true
  done
' </dev/null

ls -lh "$CKB_REPO_DIR/docs/validation/ui/en/"*.mp4 \
  "$CKB_REPO_DIR/docs/validation/ui/en/"*.png

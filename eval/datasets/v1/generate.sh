#!/usr/bin/env bash
# 在一次性容器中运行 generate.py（镜像 ckb/devbox:node24 自带 reportlab 4.2.5 与文泉驿微米黑字体）。
# 不使用 bind mount（Colima VM 不一定挂载了本 worktree）：用 docker cp 把脚本拷进容器、把产物拷回来。
# 容器名带 ckb-eval- 前缀，与共享的 ckb 项目无关；无论成功失败都会删除容器。
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
IMAGE="${EVAL_DEVBOX_IMAGE:-ckb/devbox:node24}"
NAME="ckb-eval-dataset-gen-$$"

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker create --name "$NAME" -e PYTHONDONTWRITEBYTECODE=1 -w / --entrypoint /opt/ckb-py/bin/python \
  "$IMAGE" /eval/datasets/v1/generate.py >/dev/null
# --no-xattrs / --no-mac-metadata：macOS 的扩展属性（如 com.apple.provenance）无法写入容器的文件系统
tar -C "$REPO" --no-xattrs --no-mac-metadata -cf - --exclude 'eval/datasets/v1/docs' --exclude '__pycache__' \
  eval/datasets/v1 | docker cp - "$NAME:/"
docker start -a "$NAME"
mkdir -p "$HERE/docs"
docker cp "$NAME:/eval/datasets/v1/docs/." "$HERE/docs/"
docker cp "$NAME:/eval/datasets/v1/manifest.json" "$HERE/manifest.json"
docker cp "$NAME:/eval/datasets/v1/questions.json" "$HERE/questions.json"

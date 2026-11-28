#!/usr/bin/env bash
# 查询 Docker Hub 镜像标签当前的摘要（多架构标签返回索引摘要），用于更新按摘要固定的基础镜像（KTD15）。
# 在 devbox 中经镜像仓库 API 查询，只取清单，不下载镜像层，主机不发起请求。只支持 Docker Hub 上的镜像。
# 用法：scripts/image-digest.sh node:24-bookworm-slim [jaegertracing/jaeger:2.23.0 ...]
# 输出：<镜像:标签>@sha256:...，可直接替换 Dockerfile 的 FROM 或编排里的 image。
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [ "$#" -eq 0 ]; then
  echo "用法：scripts/image-digest.sh <镜像:标签>..." >&2
  exit 2
fi
cd "$REPO_DIR"
exec "$REPO_DIR/env/bin/dx" bash -s "$@" <<'INNER'
set -euo pipefail
accept="application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json"
accept="$accept, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json"
for ref in "$@"; do
  name="${ref%:*}"
  tag="${ref##*:}"
  if [ "$name" = "$ref" ] || [ -z "$tag" ]; then
    echo "${ref}：缺少标签" >&2
    exit 2
  fi
  case "$name" in
    */*) repo="$name" ;;
    *) repo="library/$name" ;;
  esac
  token="$(curl -fsS --max-time 20 "https://auth.docker.io/token?service=registry.docker.io&scope=repository:$repo:pull" | jq -r .token)"
  digest="$(curl -fsSI --max-time 20 -H "Authorization: Bearer $token" -H "Accept: $accept" \
    "https://registry-1.docker.io/v2/$repo/manifests/$tag" | tr -d '\r' |
    awk -F': ' 'tolower($1) == "docker-content-digest" { print $2 }')"
  if [ -z "$digest" ]; then
    echo "${ref}：没有取得摘要" >&2
    exit 1
  fi
  echo "$ref@$digest"
done
INNER

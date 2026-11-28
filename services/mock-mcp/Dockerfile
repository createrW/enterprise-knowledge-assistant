# Mock MCP 工单服务（streamable HTTP，依赖版本与上游 server 锁定的 @modelcontextprotocol/sdk 一致）
# 基础镜像按摘要固定（KTD15）：node:24-bookworm-slim 在 2026-11-28 的索引摘要（Node v24.22.3）。
# 更新方法：scripts/image-digest.sh node:24-bookworm-slim
FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
WORKDIR /srv/mock-mcp
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server.mjs ./
USER node
EXPOSE 8090
CMD ["node", "server.mjs"]

# Mock MCP 工单服务（streamable HTTP，依赖版本与上游 server 锁定的 @modelcontextprotocol/sdk 一致）
FROM node:24-bookworm-slim
WORKDIR /srv/mock-mcp
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server.mjs ./
USER node
EXPOSE 8090
CMD ["node", "server.mjs"]

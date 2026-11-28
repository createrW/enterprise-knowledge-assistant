# OpenAI 兼容 mock 模型服务（无第三方依赖）
# 基础镜像按摘要固定（KTD15）：node:24-bookworm-slim 在 2026-11-28 的索引摘要（Node v24.22.3）。
# 更新方法：scripts/image-digest.sh node:24-bookworm-slim
FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
WORKDIR /srv/mock-llm
COPY package.json server.mjs chat.mjs embeddings.mjs ./
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]

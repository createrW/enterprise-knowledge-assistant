# OpenAI 兼容 mock 模型服务（无第三方依赖）
FROM node:24-bookworm-slim
WORKDIR /srv/mock-llm
COPY package.json server.mjs chat.mjs embeddings.mjs ./
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]

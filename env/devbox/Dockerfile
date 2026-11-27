# ckb 隔离开发环境（devbox）
# 约定：所有上游 clone、依赖安装、构建、测试都在此容器内执行，主机不做任何全局安装。
# 上游 AnythingLLM 的 .nvmrc 为 v24.22.2，CI 也使用 Node 24
ARG NODE_MAJOR=24
FROM node:${NODE_MAJOR}-bookworm

ARG DEV_UID=501
ARG DEV_GID=501

# node:*-bookworm 基于 buildpack-deps，已含 git/curl/python3/gcc/make；这里只补充检索与文档工具
RUN apt-get update \
 && apt-get install -y --no-install-recommends ripgrep jq poppler-utils sqlite3 less python3-venv fonts-wqy-microhei \
 && rm -rf /var/lib/apt/lists/*
# 生成演示 PDF 的 Python 环境（demo/make-docs.py）；中文字体用上面的文泉驿微米黑并嵌入 PDF
ARG REPORTLAB_VERSION=4.2.5
RUN python3 -m venv /opt/ckb-py \
 && /opt/ckb-py/bin/pip install --no-cache-dir "reportlab==${REPORTLAB_VERSION}"

# 使用与主机一致的 uid，避免 bind mount 中产生权限错位的文件
RUN groupadd -g ${DEV_GID} dev 2>/dev/null || true \
 && useradd -m -u ${DEV_UID} -g ${DEV_GID} -s /bin/bash dev \
 && mkdir -p /workspace /research \
 && chown -R ${DEV_UID}:${DEV_GID} /workspace /research

# 所有包管理器缓存与"全局"前缀都落在容器内用户目录（由命名卷持久化），不会写到主机
ENV npm_config_cache=/home/dev/.npm \
    npm_config_prefix=/home/dev/.npm-global \
    YARN_CACHE_FOLDER=/home/dev/.cache/yarn \
    PIP_CACHE_DIR=/home/dev/.cache/pip \
    PATH=/home/dev/.npm-global/bin:/home/dev/.local/bin:$PATH

USER dev
WORKDIR /workspace
CMD ["sleep", "infinity"]

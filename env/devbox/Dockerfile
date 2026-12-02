# ckb 隔离开发环境（devbox）
# 约定：所有上游 clone、依赖安装、构建、测试都在此容器内执行，主机不做任何全局安装。
# 上游 AnythingLLM 的 .nvmrc 为 v24.22.2，CI 也使用 Node 24
# 基础镜像按摘要固定（KTD15）：node:24-bookworm 在 2026-11-28 的索引摘要（Node v24.22.3）。
# 有摘要时标签不起作用，版本完全由摘要决定；升级 Node 时用 scripts/image-digest.sh 查询新摘要后整体替换。
ARG NODE_IMAGE=node:24-bookworm@sha256:49f7adaf9f1574bc45c20ea317139b39a59d7e758d0e93745e112fd85cb42623
FROM ${NODE_IMAGE}

ARG DEV_UID=501
ARG DEV_GID=501

# node:*-bookworm 基于 buildpack-deps，已含 git/curl/python3/gcc/make；这里只补充检索、文档与脚本检查工具
# （shellcheck 供 scripts/lint-shell.sh 使用）
RUN apt-get update \
 && apt-get install -y --no-install-recommends ripgrep jq poppler-utils sqlite3 less python3-venv fonts-wqy-microhei shellcheck \
 && rm -rf /var/lib/apt/lists/*
# 生成演示 PDF 的 Python 环境（demo/make-docs.py）；中文字体用上面的文泉驿微米黑并嵌入 PDF
ARG REPORTLAB_VERSION=4.2.5
RUN python3 -m venv /opt/ckb-py \
 && /opt/ckb-py/bin/pip install --no-cache-dir "reportlab==${REPORTLAB_VERSION}"

# 使用与主机一致的 uid/gid，避免 bind mount 中产生权限错位的文件。
# node:*-bookworm 内置 node 用户/组（1000:1000），Ubuntu 云主机首个普通用户同样为 1000:1000：
# 先清理占用目标 DEV_UID 的内置普通账号，并将已存在的目标 DEV_GID 组改名为 dev（或新建 dev 组），
# 确保容器内用户与主组名始终为 dev:dev（env/bin/dx 挂载卷初始化依赖 chown dev:dev）。
RUN if [ "${DEV_UID}" != "0" ] && getent passwd "${DEV_UID}" >/dev/null; then \
      userdel -rf "$(getent passwd "${DEV_UID}" | cut -d: -f1)" || true; \
    fi \
 && if getent group "${DEV_GID}" >/dev/null; then \
      existing_grp="$(getent group "${DEV_GID}" | cut -d: -f1)"; \
      [ "${existing_grp}" = "dev" ] || groupmod -n dev "${existing_grp}"; \
    else \
      groupadd -g "${DEV_GID}" dev; \
    fi \
 && useradd -l -m -u "${DEV_UID}" -g "${DEV_GID}" -s /bin/bash dev \
 && mkdir -p /workspace /research \
 && chown -R "${DEV_UID}:${DEV_GID}" /workspace /research

# 仓库经 virtiofs 挂载为 /workspace，文件属主随发起查询的进程变化：经 docker exec 进入容器后的
# 大约 1 秒内，/workspace 显示为 root 属主，此时运行 git 会报 dubious ownership。
# 这个容器只挂载本仓库，所以在系统级配置里声明信任它，容器内的 git 不再依赖调用方另带配置。
# 经过见 docs/solutions/integration-issues/spec-first-closeout-helpers-in-ckb-devbox.md。
RUN git config --system --add safe.directory /workspace

# 所有包管理器缓存与"全局"前缀都落在容器内用户目录（由命名卷持久化），不会写到主机
ENV npm_config_cache=/home/dev/.npm \
    npm_config_prefix=/home/dev/.npm-global \
    YARN_CACHE_FOLDER=/home/dev/.cache/yarn \
    PIP_CACHE_DIR=/home/dev/.cache/pip \
    PATH=/home/dev/.npm-global/bin:/home/dev/.local/bin:$PATH

USER dev
WORKDIR /workspace
CMD ["sleep", "infinity"]

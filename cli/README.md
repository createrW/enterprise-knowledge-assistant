# CLI：复用官方 anything-llm-cli

本项目不另写 CLI，直接使用官方的 [Mintplex-Labs/anything-llm-cli](https://github.com/Mintplex-Labs/anything-llm-cli)，固定在 commit `00fcd8592c47e6ee56c71c8afdfb92aad56f7a11`（v0.0.13），不改源码。选型理由见 `docs/architecture/adr-0001-base-selection.md`。

## 构建

```bash
cli/build.sh
```

整个构建都在 ckb devbox 容器里完成：

- bun 固定为 1.3.10（该 commit 前一天发布的版本），用 `npm ci` 按 `cli/tools/package-lock.json` 安装到构建目录：bun 包与各平台的二进制包都按锁文件里的 sha512 校验，不再全局安装。
- CLI 源码从本地调研副本（`.research/anything-llm-cli`）按 commit 导出，没有副本时从 GitHub 按 commit 拉取；依赖按上游锁文件安装（`bun install --frozen-lockfile`）。
- 依赖安装与构建在容器的 `/home/dev/build` 下进行。
- 产物的 sha256 与 `cli/index.js.sha256` 核对：同一 commit、同一 bun、同一锁文件得到的产物逐字节相同，不一致即失败，`cli/dist` 保持不变。确认上游或工具链的变化是预期的之后，用 `CKB_CLI_ACCEPT_NEW_CHECKSUM=1 cli/build.sh` 重新记录。
- 主机工作树只收到产物 `cli/dist/index.js`（node 目标，已 gitignore），以及记录来源 commit 的 `cli/dist/SOURCE_COMMIT`。
- `cli/any` 与 e2e 的 CLI 用例在运行前都核对产物的 sha256，产物被替换或损坏时拒绝运行。

## 使用

```bash
ANYTHING_LLM_API_KEY=<你的个人 key> cli/any prompt -w rd "值班交接口令是什么？"
ANYTHING_LLM_API_KEY=<你的个人 key> ANYTHING_LLM_DEFAULT_WORKSPACE_SLUG=rd cli/any prompt -S "接口规范的编号是多少？"
```

`cli/any` 在 devbox 中运行 CLI，并只透传以下三个环境变量：

| 变量 | 说明 |
|---|---|
| `ANYTHING_LLM_API_KEY` | 调用者自己的 API key，CLI 的身份完全由它决定 |
| `ANYTHING_LLM_BASE_URL` | 默认 `http://anythingllm:3001`（ckb 内网服务名） |
| `ANYTHING_LLM_DEFAULT_WORKSPACE_SLUG` | 省略 `-w` 时使用的工作区 |

官方 CLI 在 stdin 不是终端时，会先把 stdin 读完，作为问题前面的上下文。例如：

```bash
cat 报告.txt | cli/any prompt -w rd "总结一下"
```

因此在脚本或自动化环境里调用、又不需要管道输入时，请加上 `< /dev/null`。否则 stdin 一直没有结束信号，CLI 会一直等待。

官方 CLI 目前只有 `prompt`（别名 `p`）和 `setup` 两个子命令：

- `prompt` 支持 `-w` 选择工作区、`-t`/`--nt` 选择或新建线程、`-S` 关闭流式输出、`-a` 附加图片。
- 不传 `-w` 且没有设置默认工作区时，CLI 会尝试创建名为 `anythingllm-cli-default-workspace` 的工作区。启用 /v1 访问分级后（计划 U5），普通员工没有创建工作区的权限，所以员工使用时应当总是指定工作区。

## 身份与权限

CLI 和 Web 端走同一套服务端校验：CLI 调用 `/api/v1/*`，用 API key 认证；Web 端调用 `/api/*`，用会话 JWT 认证。

上游的 API key 不绑定任何用户，持有任意一个 key 就能读取所有工作区（复现见 `docs/validation/reproduction.md`）。本项目的增量做了以下改动：

- key 绑定到具体用户（计划 U4）。
- `/v1` 按该用户的部门成员关系校验（计划 U5）。

改动之后，同一个员工无论经 Web 还是 CLI 访问，能看到的部门与内容都相同。CLI 本身不需要任何修改。

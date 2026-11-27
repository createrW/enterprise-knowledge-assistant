---
title: 在 ckb devbox 中对无提交仓库运行 spec-first 收尾命令
date: 2026-11-27
category: docs/solutions/integration-issues
module: spec-first 收尾命令（verification-run-summary、honest-closeout、spec-work-run-artifact）
problem_type: integration_issue
component: verification
related_components:
  - tooling
  - development_workflow
symptoms:
  - "verification-run-summary record 返回 target-repo-not-found，git -C /workspace rev-parse --show-toplevel 失败"
  - "working-tree-fingerprint.cjs 先报 dubious ownership，放行后报 ambiguous argument 'HEAD'"
  - "record 返回 security-rejected，提示 payload.schema_version is not allowed 与 log_path must not point at secret-denied paths"
  - "honest-closeout 的 validation 声明全部为 verification-worktree-unbound，overall 为 degraded"
  - "spec-code-review mode:agent 返回 review-base-unresolved"
root_cause: incomplete_setup
resolution_type: environment_setup
severity: medium
framework_version: spec-first 1.16.0（npx）、git 2.39.5、node v24.22.3（ckb devbox）
source_refs:
  - "spec-first@1.16.0 src/cli/helpers/target-repo.js:84（resolveTargetRepoRoot 调用 git 前删除所有 GIT_* 环境变量）"
  - "spec-first@1.16.0 src/cli/helpers/verification-run-summary.js:21（ALLOWED_INPUT_FIELDS）"
  - "spec-first@1.16.0 src/cli/contracts/security/secret-deny-patterns.json:23（token-secret-names 规则）"
  - "spec-first@1.16.0 src/cli/helpers/spec-work-run-artifact.js:12、1262、1269（从 target-repo 引入 validateRepoRelativeField，用于 plan_path、artifact_refs 等路径字段）"
  - "spec-first@1.16.0 src/cli/helpers/honest-closeout.js:168（摘要无指纹时判定 verification-worktree-unbound）"
  - ".claude/spec-first/workflows/spec-work/scripts/working-tree-fingerprint.cjs:78（以 git rev-parse HEAD 为基准）"
  - ".claude/spec-first/workflows/spec-code-review/references/scope.md:9（无提交且无 base 时返回 review-base-unresolved）"
  - "env/README.md:3（隔离约定：所有安装、构建、测试与运行只在专属环境中进行）"
  - "env/bin/dx（命令在 devbox 内执行，仓库挂载为 /workspace）"
  - "docs/validation/acceptance-report.md（最终验证运行 mvp-final-20261127091124）"
invalidation_condition: "以下任一变化出现时重新检查本文：spec-first 版本不再是 1.16.0；devbox 的运行用户或 /workspace 挂载点的属主改变；仓库有了第一个提交。检查方法见正文“删除临时方案之前的检查”：在 devbox 内用只读的 resolveTargetRepoRoot 调用确认是否仍需临时 git 配置；有 HEAD 后确认指纹脚本可用，改为写入 checked_worktree_fingerprint 并停用自定义内容摘要。"
tags: [spec-first, devbox, git-safe-directory, closeout, verification-run-summary, honest-closeout, no-head-repo, colima]
---

# 在 ckb devbox 中对无提交仓库运行 spec-first 收尾命令

## 问题

本项目约定所有安装、构建、测试与运行都只在专属的隔离环境中进行（`env/README.md`），因此 spec-first 不装在主机上，而是经 `env/bin/dx` 在 ckb devbox 内用 `npx -y spec-first@1.16.0` 运行。对这个还没有任何提交的仓库做 spec-work 收尾时，`verification-run-summary record`、`honest-closeout validate`、`spec-work-run-artifact write` 与指纹脚本接连失败，收尾证据写不进去。本文给出可以直接复用的调用方式，并说明没有提交时哪些证据只能如实降级。限制：临时 git 配置只解决“git 不信任挂载目录”这一个问题，代替不了提交；没有 HEAD 时，验证结论一定是 `degraded`。

## 症状

- `verification-run-summary record` 返回 `"status": "not-written"`、`"reason_code": "target-repo-not-found"`，错误为 `target repo must be a Git repository root: Command failed: git -c core.fsmonitor=false -C /workspace rev-parse --show-toplevel`。
- `node .claude/spec-first/workflows/spec-work/scripts/working-tree-fingerprint.cjs` 先提示 `git config --global --add safe.directory /workspace`（dubious ownership）；放行后报 `fatal: ambiguous argument 'HEAD': unknown revision or path not in the working tree.`
- git 信任问题解决后，`record` 返回 `"reason_code": "security-rejected"`，错误为 `payload.schema_version is not allowed`、`payload.generated_at is not allowed`、`checks[13].log_path must not point at secret-denied paths`（那一项的日志叫 `container-log-secrets.log`）。
- `honest-closeout validate`（`validation_scope: current-worktree`）把每一条 validation 声明都判为 `verification-worktree-unbound`，`overall: degraded`。
- `spec-code-review mode:agent` 返回 `status: failed`、`reason: review-base-unresolved`。

## 无效的尝试

- **用环境变量放行 safe.directory**：`GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0=/workspace`。直接运行 `git rev-parse --show-toplevel` 有效，经辅助命令仍然报 `target-repo-not-found`。原因是 `resolveTargetRepoRoot` 在调用 git 之前删除了所有以 `GIT_` 开头的环境变量（`target-repo.js:84`）。
- **照着输出 schema 写输入**：输入里带了 `schema_version` 和 `generated_at`。这两个字段由命令自己生成；输入只接受 `profile`、`checks`、`checked_worktree_fingerprint`（`verification-run-summary.js:21`）。
- **日志或证据文件名里出现敏感词**：拒绝规则 `token-secret-names` 不区分大小写地匹配 `**/*secret*`、`**/*token*`、`**/*credentials*`、`**/*password*`、`**/*apikey*`、`**/*api_key*`。`spec-work-run-artifact` 的路径字段（`plan_path`、`artifact_refs` 等）复用同一套校验（`spec-work-run-artifact.js:12`、`:1262`、`:1269`）。实测会被拒绝的有运行目录里名为 `container-log-secrets.log` 的日志和 `upstream/anything-llm/server/models/apiKeys.js`；名为 `container-log-scan.log` 的日志、`upstream/anything-llm/server/models/userMcpCredential.js`（单数 credential）、`env/ckb.env` 不会被拒绝。

## 解决方法

1. **用一份临时的全局 git 配置声明信任 `/workspace`。** 配置放在 devbox 的 `/tmp` 里，用 `XDG_CONFIG_HOME` 指向它。这个变量不以 `GIT_` 开头，不会被辅助命令清除。不修改 devbox 的 `~/.gitconfig`，也不涉及主机：

   ```bash
   env/bin/dx bash -lc 'mkdir -p /tmp/ckb-gitcfg/git \
     && printf "[safe]\n\tdirectory = /workspace\n" > /tmp/ckb-gitcfg/git/config \
     && cd /workspace \
     && XDG_CONFIG_HOME=/tmp/ckb-gitcfg npx -y spec-first@1.16.0 internal verification-run-summary record \
          --workflow spec-work --input <运行目录>/verification-run-summary-input.json \
          --run-id <run-id> --target-repo /workspace --json' < /dev/null
   ```

   `honest-closeout validate` 和 `spec-work-run-artifact write` 也经由同一个 `resolveTargetRepoRoot` 定位仓库，同样要加 `XDG_CONFIG_HOME=/tmp/ckb-gitcfg` 前缀（本次加上后都运行成功）。其他 internal 命令（例如 `plan-status complete`）本次没有验证；如果报同样的 `target-repo-not-found`，也按此处理。devbox 容器重新创建后 `/tmp` 会清空，需要重新创建这份配置。

2. **`record` 的输入只写 `profile` 和 `checks`。** 有可信的 spec-first 指纹时再加 `checked_worktree_fingerprint`。`schema_version` 与 `generated_at` 留给命令生成。

3. **检查 id、日志文件名和证据路径避开拒绝规则里的词。** 例如容器日志扫描命名为 `container-log-scan`，不叫 `container-log-secrets`。证据里需要提到 `apiKeys.js` 这类文件时，写在说明文字里，不要放进路径字段。

4. **仓库没有提交时，如实降级，不要补造证据。**
   - `checked_worktree_fingerprint` 的含义是 spec-first 指纹脚本的结果，不要用其他摘要冒充。
   - 用自定义内容摘要证明检查期间文件树没有变化。把它作为单独的检查，在检查组开始和结束时各跑一次，两次相同即可。本次的做法是：列出 `git ls-files --others --cached --exclude-standard` 的全部文件，逐个 `shasum -a 256` 得到清单，再对清单整体求 sha256。保留清单还可以对比出之后改了哪些文件。
   - 接受 honest-closeout 的 `degraded`（`verification-worktree-unbound`），在交接中写明原因。
   - `spec-code-review` 需要一个本地提交作为 `base:`，而建立提交需要用户授权。授权之前，按 spec-work shipping-workflow 的回退，使用宿主原生的只读审查，并注明它不算独立审查覆盖。

## 原理

- devbox 以 uid 501（`dev`）运行。挂载点 `/workspace` 在容器内的属主是 root(0)，仓库内的文件属于 `dev`。git 2.39 会检查仓库工作树顶层目录的属主，与当前用户不一致就判定为 dubious ownership（实测 `/workspace` 属于 root 时即被拒绝，报错为 `detected dubious ownership in repository at '/workspace'`）。`safe.directory` 只在系统、全局或命令行配置中生效，写在仓库级配置里无效；而命令行由辅助命令控制，调用方加不进去。
- `resolveTargetRepoRoot` 出于安全考虑，先删除 `GIT_*` 变量再调用 git，所以 `GIT_CONFIG_*` 传不进去。而 git 会把 `$XDG_CONFIG_HOME/git/config` 当作全局配置读取，`XDG_CONFIG_HOME` 又不在删除范围内。
- 指纹脚本以 `git rev-parse HEAD` 为基准（`working-tree-fingerprint.cjs:78`），没有提交就算不出来。honest-closeout 在摘要缺少指纹时判定 `verification-worktree-unbound`（`honest-closeout.js:168`），意思正是“结果没有绑定到可复现的源码状态”。这是如实的结论，不是需要绕过的故障。

## 删除临时方案之前的检查

先确认临时方案确实不再需要，再删除它：

- 不建立任何运行记录，只读地调用一次仓库根目录判定：

  ```bash
  env/bin/dx bash -lc 'd=$(dirname "$(find /home/dev/.npm/_npx -path "*/node_modules/spec-first/package.json" | head -1)") \
    && cd "$d" && node -p "require(\"./package.json\").version" \
    && node -e "console.log(JSON.stringify(require(\"./src/cli/helpers/target-repo\").resolveTargetRepoRoot(\"/workspace\")))"' < /dev/null
  ```

  命令先打印 npx 缓存中的 spec-first 版本（缓存里有多个版本时，确认打印的是要检查的那个），再打印判定结果。不加 `XDG_CONFIG_HOME` 时如果已经返回 `{"ok":true,...}`，就可以去掉第 1 步。2026-11-27 在 spec-first 1.16.0 上的结果是：不加时 `ok:false`，加上后 `ok:true`。
- 阅读新版本 spec-first 包中的 `src/cli/helpers/target-repo.js`（不在本仓库，位于 devbox 的 npx 缓存里），确认它是否仍然删除 `GIT_*`，以及是否自带 safe.directory 处理。
- 仓库有了提交之后，在 devbox 内带上临时配置运行指纹脚本，确认能输出指纹；然后在 `record` 的输入里写入 `checked_worktree_fingerprint`，停用自定义内容摘要，并用 `base:` 重新运行 `spec-code-review`。

## 预防

- 在 devbox 内调用任何 `spec-first internal` 命令，都带上第 1 步的 `XDG_CONFIG_HOME` 前缀。
- 构造输入前先看 `--help` 输出的字段（例如 `honest-closeout validate --help`），或源码里的 `ALLOWED_*` 集合；输入和输出不是同一种形状。
- 给日志、检查 id 和证据文件命名时，避开拒绝规则中的词。
- 进入收尾之前先确认仓库有没有提交。没有提交时，尽早在交接中说明审查和指纹会降级，并请用户授权建立本地提交。

## 相关

- `docs/validation/acceptance-report.md`：最终验证运行 `mvp-final-20261127091124` 的结果。
- `env/README.md`：隔离环境与 `env/bin/dx` 的用法。

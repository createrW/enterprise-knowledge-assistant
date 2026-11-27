# 上游基线：依赖安装与测试（U1）

- 日期：2026-11-27
- 对象：`upstream/anything-llm/`，固定 commit `b01447009150507ae0cfd1304e3492fcaf2a92d8`，尚无任何本项目修改（导出补丁为 0 行）
- 环境：ckb 隔离 VM（Colima VZ，arm64，4 vCPU，约 4.8 GiB 内存，无 swap）中的 devbox 容器；Node `v24.22.3`，yarn `1.22.22`
- 依赖安装在命名卷中（`ckb_upstream_nm_*`），主机工作树不含 `node_modules`

## 依赖安装

与上游 CI（`.github/workflows/run-tests.yaml`）一致：根目录、server、collector 使用 `yarn install --frozen-lockfile`，collector 设置 `PUPPETEER_SKIP_DOWNLOAD=true` 与 `SHARP_IGNORE_GLOBAL_LIBVIPS=true`；另外安装 frontend 以运行 lint 与翻译校验。

| 包 | 结果 | 耗时 |
|---|---|---|
| 根目录 | 成功 | 4.7s |
| server | 成功（仅 peer dependency 警告） | 72.8s |
| collector | 成功（仅 peer dependency 警告） | 20.6s |
| frontend | 成功（仅 peer dependency 警告） | 25.2s |

原生依赖 `@lancedb/lancedb`、`onnxruntime-node`、`sharp` 在 Node 24 + linux/arm64 下安装无报错。

## 测试与检查

| 命令 | 结果 |
|---|---|
| `yarn setup:envs && yarn prisma:setup` | 迁移与 seed 成功；未生成新的迁移文件（与 commit 中的迁移目录逐文件一致） |
| `yarn test`（jest 29） | Test Suites：99 passed，1 skipped；Tests：2567 passed，5 skipped，0 failed；12.6s |
| `yarn lint:ci` | exit 0 |
| `yarn translations:verify` | 通过（所有语言文件与英文结构一致） |

`setup:envs` 生成的 `.env` 文件与 `server/storage/anythingllm.db` 均被上游 `.gitignore` 忽略，不会进入补丁。

## 结论与用途

上游在 ckb 环境中可以安装并通过全部自带测试。之后每个单元的"上游测试不回退"都以本表为基线：任何新出现的失败都由本项目引入。

## 原始记录

安装与测试日志保存在本地 `.research/_work/u1-install.log`、`.research/_work/u1-baseline.log`（不入库）。

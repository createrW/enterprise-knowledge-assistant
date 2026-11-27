# API Key 绑定用户：存量数据升级演练（U4）

- 日期：2026-11-27
- 目的：在真实的上游数据上验证迁移 `20261127120000_api_key_user_binding` 与启动升级 `upgradeLegacyApiKeys` 的行为。演练对象是上游旧代码创建的存量 key，而不只是单元测试里的模拟数据。

## 演练数据（由未修改的上游代码创建）

在 U3 的应用栈上，仍运行上游原代码时，通过上游接口造出两种存量 key：

| id | 名称 | 创建方式 | 迁移前状态 |
|---|---|---|---|
| 4 | `legacy-ops-key` | 管理员 `admin` 经 `/api/admin/generate-api-key` 生成 | 明文 secret；`createdBy=1`（admin） |
| 5 | `legacy-orphan-key` | 临时管理员 `tmpadmin` 生成，之后删除该用户 | 明文 secret；`createdBy=4`（已不存在的用户） |

明文 secret 只保存在本地 `.research/_work/u4-legacy-keys.json`（不入库），用于升级后的验证请求。

## 步骤一：在 U3 数据库副本上迁移

```bash
# 在 devbox 中：用指向副本的临时 schema 执行上游的迁移流程
npx prisma migrate deploy --schema /tmp/u3mig/schema.prisma
```

结果：迁移成功，共 41 条已应用。

| id | userId | legacyDisabled | 明文 |
|---|---|---|---|
| 4 | 1 | 1 | 仍在（由启动升级处理） |
| 5 | 空 | 0 | 仍在 |

外键 `api_keys.userId → users.id` 的删除与更新规则都是 `CASCADE`。

## 步骤二：在真实数据卷上重建镜像并启动

执行 `env/bin/app-up`，重建 U4 镜像。容器入口先执行 `prisma migrate deploy`，然后启动服务；启动钩子 `upgradeLegacyApiKeys` 在其他启动步骤之前运行。

容器日志：

```text
Applying migration `20261127120000_api_key_user_binding`
All migrations have been successfully applied.
[API KEY UPGRADE] Hashed 2 legacy developer API key secret(s). Plaintext secrets are no longer stored.
```

数据库状态（从容器中复制出数据库，用 sqlite3 查看）：

| id | userId | legacyDisabled | 明文已清空 | 哈希长度 | 前缀 |
|---|---|---|---|---|---|
| 4 | 1 | 1 | 是 | 64 | `5B24F08-` |
| 5 | 空 | 0 | 是 | 64 | `SHGPF6E-` |

key 4 存储的哈希与用保存的明文计算出的 SHA-256 一致（前 16 位均为 `5acbc44461a6fa23`），两把 key 的前缀也都与明文前 8 位一致。

## 步骤三：升级后的接口行为

| 请求 | 结果 | 说明 |
|---|---|---|
| `legacy-ops-key` → `GET /api/v1/auth` | 401 | 已绑定到 admin，但处于 legacy 停用，需管理员确认归属 |
| `legacy-orphan-key` → `GET /api/v1/auth` | 401 | 创建者已不存在，保持未绑定 |
| 管理员列表 `GET /api/admin/api-keys` | 两把 key 都没有 `secret` 字段；key 4 显示归属人 admin，并标为 legacy 停用 | 列表只显示前缀 |

## 步骤四：重复启动

再次重启容器，日志中不再出现 `[API KEY UPGRADE]`，在两次启动中只出现一次，数据库不再变化。

## 结论

- 已绑定的存量 key 不会在无人确认的情况下继承创建者（管理员）的身份。
- 无主 key 在多用户模式下失效。
- 数据库中不再保存任何明文 secret；升级可以重复执行。
- 管理员确认归属并重新启用 key 的流程由 `ApiKey.assignOwner` 实现，已有单元测试覆盖；管理界面与对应接口在 U6 中完成。

## 步骤五：管理员确认归属（U6 完成后）

在 U6 的管理界面（设置 → Developer API）中：

1. 列表显示 `legacy-ops-key`：前缀为 `5B24F08-••••••••`，归属人 admin，状态"待确认归属"；`legacy-orphan-key` 的状态为"无归属人"。
2. 对 `legacy-ops-key` 点击"确认归属"，选择 alice，再点"确认并启用"。列表中归属人变为 alice，状态变为"可用"。

改绑后，用演练时保存的旧明文 secret 发起请求：

| 请求 | 结果 |
|---|---|
| `legacy-ops-key` → `GET /api/v1/auth` | 200 |
| `legacy-ops-key` → `GET /api/v1/workspaces` | 只返回 `rd`：以 alice 的身份工作，不再携带管理员权限 |
| `legacy-orphan-key` → `GET /api/v1/auth` | 仍为 401 |

事件日志中新增 `api_key_owner_assigned`：

```json
{ "keyId": 4, "name": "legacy-ops-key", "previousOwner": "admin", "owner": "alice", "wasLegacyDisabled": true, "assignedBy": "admin" }
```

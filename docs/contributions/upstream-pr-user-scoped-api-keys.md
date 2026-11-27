# 上游贡献：开发者 API Key 绑定用户，`/v1` 按用户权限执行

> 本文是准备提交给 Mintplex-Labs/anything-llm 的 PR 说明草稿与贡献记录。正式提交时需要英文版本，可以按本文翻译。
> 补丁文件：`patches/0001-user-scoped-api-keys.patch`，基于上游 `b01447009150507ae0cfd1304e3492fcaf2a92d8`。
> 关联 issue：[#6661 User-scoped API keys](https://github.com/Mintplex-Labs/anything-llm/issues/6661)。

## 问题

多用户模式下，开发者 API（`/api/v1/*`）完全不知道请求来自哪个用户：

- `validApiKey` 只检查明文 secret 是否存在于 `api_keys` 表，不解析 key 属于谁。
- 70 个 `/v1` 路由中，除公开的 `env-dump` 外全部只挂 `validApiKey`。工作区路由直接按 slug 调用 `Workspace.get`，不做成员校验；管理类路由在 handler 内只检查"是否多用户模式"，不检查调用者角色。
- key 以明文存储，管理页面会把完整 secret 再次显示出来。

后果：持有任意一个 key 就能读取所有工作区、管理用户、修改系统设置。只有管理员能创建 key，而 key 一旦交给员工（例如给官方 CLI 用），就等于交出了管理员权限。复现记录见 `docs/validation/reproduction.md`：管理员发给 alice 的 key，经 `/v1` 和官方 CLI 都读到了财务部的暗号。

## 设计

### 1. key 代表一个用户（数据层与鉴权中间件）

- `api_keys` 新增字段：`userId`（外键，用户删除时级联删除）、`secretHash`（SHA-256，唯一）、`secretPrefix`、`lastUsedAt`、`legacyDisabled`。
- secret 只在创建响应中返回一次。之后只比对哈希；列表只显示前缀。
- `validApiKey` 在多用户模式下解析出 key 的归属用户，写入 `response.locals.user`：
  - 未绑定、用户已停用、legacy 未确认：401；
  - 未知或已吊销的 key：仍是 403，与原语义一致；
  - 单用户模式行为不变。
- `lastUsedAt` 每把 key 每分钟最多写一次。

### 2. 每个 `/v1` 路由声明访问级别

新增 `utils/middleware/apiAccess.js`。路由注册时用 `apiAccess.<级别>` 代替单独的 `validApiKey`，每条中间件链都是"`validApiKey` 后跟恰好一个级别"：

| 级别 | 含义 | 路由 |
|---|---|---|
| `authenticated` | key 有效且绑定了可用用户 | `/v1/auth` |
| `member` | 结果限定在调用者所属的工作区内；按 slug 寻址时，非成员与不存在一样返回 404 | 工作区读取、聊天、stream-chat、vector-search、聊天记录，OpenAI 兼容的 models、chat、vector_stores |
| `self` | 调用者自己的 thread（管理员可访问任意 thread） | thread 的更新、删除、聊天记录、聊天 |
| `admin` | 只限管理员，否则 403 | admin、documents、system、users、embed、MCP 服务、工作区的增删改与嵌入、OpenAI 兼容的 embeddings 与 images |

其他行为：

- 请求体中的 `userId` 只对管理员生效，其他人的这个参数会被忽略（防止冒名）。
- `/v1` 聊天记录归属到 key 的用户，与该用户在 Web 上的身份一致。
- 列表接口改用成员关系过滤；读取 MCP 服务配置时遮蔽 env 和 headers 的值。
- `Workspace.getWithUser` / `whereWithUser` 在 user 为空时拒绝，不再报错。
- 路由清单测试（`routeAccessInventory.test.js`）列出全部 70 个路由各自应有的级别：新增路由如果没有声明级别，测试就会失败；只有 `env-dump` 作为显式公开豁免放行。
- swagger 的全局说明补充了权限规则；需要 key 的接口补上 401 文档，按成员关系解析的接口补上 404 文档。

### 3. 员工自助与管理员管理

- 员工自助（多用户模式，任何角色可用）：`GET /api/user/api-keys`、`POST /api/user/api-keys/new`、`DELETE /api/user/api-keys/:id`，只能操作自己的 key；在别人的 key 上返回 404。
- 管理员：
  - `POST /api/admin/generate-api-key` 可以通过 `userId` 为指定用户代发 key；
  - 新增 `POST /api/admin/api-keys/:id/assign-owner`，确认或改绑 legacy key 的归属并启用它，事件日志记录 `api_key_owner_assigned`，内容包括原归属人、新归属人和操作人；
  - 列表显示归属人、签发人、最近使用时间和状态。
- 前端：
  - 管理页显示前缀与状态，可以确认归属，可以选择归属人代发；
  - 个人设置新增"我的 API Key"分区；
  - 新 key 用"只显示一次"的弹窗展示：未复制就关闭要二次确认；复制失败时 secret 保持选中，方便手动复制；
  - 吊销前确认，提示使用该 key 的 CLI 会立即失效。

## 兼容性与迁移

- 迁移 `20261127120000_api_key_user_binding`：
  - 重建 `api_keys` 表并保留全部数据；
  - `createdBy` 指向现存用户的旧 key 绑定到该用户，并置 `legacyDisabled`；
  - 其他旧 key 保持未绑定。
- 启动升级 `upgradeLegacyApiKeys`：在一个事务内把所有明文 secret 写成哈希与前缀，并清空明文。可以重复执行。
- 多用户模式下的行为变化（有意为之）：
  - 已有 key 在管理员确认归属之前返回 401；
  - 员工的 key 只能访问其所属工作区；
  - 管理类 `/v1` 路由需要管理员 key。
- 单用户模式：任何有效 key 仍有完整权限。
- 官方 CLI 不需要任何修改，`/v1/auth` 对绑定了用户的 key 返回 200。

存量数据演练（`docs/validation/api-key-upgrade-rehearsal.md`）：用上游原代码创建两把 key，一把由管理员签发，一把的签发人已被删除；再用本补丁的镜像启动。

- 迁移与升级成功，明文全部清空；
- 两把 key 在确认归属前都返回 401；
- 重复启动不再改动数据。

## 测试

### 单元与接口测试（jest）

先在固定 SHA 的纯净副本上执行 `git apply patches/0001-user-scoped-api-keys.patch`，再在副本中运行全量 jest：

- 105 个套件通过，1 个跳过（上游原有）；
- 2704 项通过，5 项跳过；
- 应用补丁前上游基线为 2567 项通过，新增 137 项，没有任何回退。

验证命令：`scripts/verify-patches.sh`。

| 测试文件 | 用例数 | 覆盖内容 |
|---|---|---|
| `__tests__/utils/middleware/validApiKey.test.js` | 10 | 绑定、未绑定、停用、legacy、未知 key 的状态码；单用户模式不变；缺失或格式错误的请求头 |
| `__tests__/models/apiKeys.test.js` | 19 | 只存哈希、明文只返回一次、按哈希查找、按用户列出、吊销权限、确认归属、使用时间节流、列表不泄露 secret |
| `__tests__/utils/boot/upgradeLegacyApiKeys.test.js` | 3 | 一次事务内完成哈希化；可重复执行；事务失败时不改动任何数据 |
| `__tests__/endpoints/api/routeAccessInventory.test.js` | 73 | 70 个 `/v1` 路由各自恰好声明一个级别，且紧跟在 `validApiKey` 之后；没有漏登的路由；`env-dump` 是显式公开豁免 |
| `__tests__/endpoints/api/workspaceAccess.test.js` | 23 | 四个级别的真实 HTTP 行为：非成员与不存在一样返回 404、他人 thread 返回 404、请求体 `userId` 防冒名、未绑定 key 返回 401、单用户模式不变 |
| `__tests__/endpoints/userApiKeys.test.js` | 9 | 员工自助创建、列表、吊销；管理员代发；改绑并写入事件日志；非管理员被拒 |

`__tests__/endpoints/api/mcpServers.test.js` 只调整了 key 查找方式的 mock，用例本身没有改动。

### 端到端测试（真实应用栈）

在 ckb 环境中运行，经真实 HTTP、官方 CLI 和 mock 模型请求日志断言，共 31 项全部通过：

- 冒烟；
- 上游缺口的回归用例：U3 时为红，现已转绿；
- key 绑定与状态码；
- 员工自助；
- `/v1` 访问分级（AE1）；
- Web 与 CLI 一致（AE3）。

### 界面验证（浏览器自动化）

- 员工在个人设置中创建 key：
  - secret 只在一次性弹窗中显示；
  - 未复制就点"完成"，弹出二次确认，取消后弹窗保持打开；
  - 按 Escape 不会绕过确认；
  - 复制成功后有状态提示；
  - 列表只显示 `前缀••••••••`。
- 用这把 key 运行官方 CLI：研发部成功，财务部返回 404；列表显示"最近使用"。
- 吊销前的确认框说明 CLI 会立即失效；吊销后，CLI 立即收到 403。
- 管理员：
  - 列表显示归属人、签发人、最近使用时间和状态（可用、待确认归属、无归属人）；
  - 确认 legacy key 归属并改绑给 alice 后，该 key 只能访问研发部，事件日志有记录；
  - 为 bob 代发的 key 以 bob 的身份工作。

截图见 `docs/contributions/screenshots/`。

## 已知取舍

- Web 管理接口沿用上游 `strictMultiUserRoleValid` 的约定：角色不符返回 401，而不是 403。
- OpenAI 兼容的 `embeddings` 与 `images/generations` 不涉及工作区数据，但会消耗实例资源，这里保守地归为管理员级别。
- 多语言：英文与简体中文为人工翻译；其余语言按上游 `translations:normalize` 的约定置为 `null`，运行时回退到英文，留待社区翻译。

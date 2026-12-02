> 文档编号：ABCRND-1002（模拟数据，由 reviewer 评审后纳入）

---
title: PostgreSQL 15 与 Redis 存储设计与变更规范
category: 工程
audience: 订单域、库存域、结算域、数据组研发工程师、平台组 DBA/SRE
owner: 平台组
version: 1
status: draft
---

本文件规定 abc co,ltd 业务核心存储引擎 PostgreSQL 15 的库表命名、多租户与软删除审计约束、生产大表免锁 DDL 变更操作规程，以及 Redis 7 键名规范、TTL 强制校验、大 Key 治理与数据库读写分离使用标准。本文档不包含数据组离线数仓的建模细节，不包含各微服务 ORM 框架的语法风格指南。订单域、库存域、结算域、数据组研发工程师及平台组 DBA/SRE 必须严格遵守本规范。

---

### 一、PostgreSQL 15 表结构设计与审计规范

公司所有公有云 SaaS 与私有化交付版本均采用 PostgreSQL 15 作为核心关系型存储主库，所有建表语句必须在设计阶段满足以下刚性约束。

#### 1. 命名与数据类型硬性规范

| 规范类别 | 硬性标准与限制 | 典型正例 | 常见反例 (禁止) |
| :--- | :--- | :--- | :--- |
| **标识符命名** | 统一采用全小写 `snake_case`；长度**严格 $\le 63$ 字节**（PG 默认上限）；禁止使用 PG 保留字（如 `user`, `order`, `group`）。 | `purchase_order_item`<br>`settlement_bill_log` | `OrderItem` (驼峰)<br>`order` (系统保留字) |
| **索引命名** | • 主键：`pk_<table_name>`<br>• 唯一索引：`uk_<table_name>_<col>`<br>• 普通索引：`idx_<table_name>_<col>` | `idx_order_tenant_created`<br>`uk_sku_tenant_code` | `index_1`, `a_b_idx` |
| **金额与数值** | 涉及交易金额、单价、税率、对账总额字段**强制使用 `NUMERIC(18, 4)`**（或 `DECIMAL`）。 | `total_amount NUMERIC(18, 4) NOT NULL` | `FLOAT` / `DOUBLE PRECISION` (存在精度丢失) |
| **时间与时区** | 面向国内及日韩跨国客户，所有时间戳字段**强制使用 `TIMESTAMPTZ`**（带时区时间戳），默认存储 UTC 时间。 | `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()` | `TIMESTAMP` (无时区信息) 或 `VARCHAR` 存时间 |

#### 2. 业务表强制审计与多租户字段
除纯静态只读字典表外，所有供应链业务表（订单/库存/结算）必须包含以下 7 个基线字段：
```sql
id          BIGINT NOT NULL,               -- 分布式雪花 ID，主键
tenant_id   VARCHAR(32) NOT NULL,          -- 多租户隔离标识（SaaS 核心必选）
created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
created_by  VARCHAR(64) NOT NULL,
updated_by  VARCHAR(64) NOT NULL,
deleted_at  TIMESTAMPTZ DEFAULT NULL       -- 软删除时间戳，NULL 表示未删除
```

#### 3. 软删除与唯一索引防踩坑标准
- 【硬性要求】当采用 `deleted_at` 实现软删除且业务要求某字段唯一（如同一租户下物料编码不可重复）时，**必须使用 PostgreSQL 部分唯一索引（Partial Unique Index）**，严禁建立全局普通唯一索引（否则删除后将无法新建同编码记录）：
  ```sql
  -- 正例：仅对未删除数据生效唯一性约束
  CREATE UNIQUE INDEX uk_material_tenant_code
      ON inv_material (tenant_id, material_code)
      WHERE deleted_at IS NULL;
  ```

---

### 二、生产 DDL 与大表免锁变更操作规程（SOP）

在生产环境执行数据库结构变更时，若引发 `AccessExclusiveLock` 排他锁排队，将导致全站连接池打满阻塞。

```
[开发提交 Flyway 迁移脚本 MR] ──> [域 Tech Lead 初审兼容规范]
                                           │
                                           ▼
[平台组 DBA 审查执行计划与表体量] ──> 是否属于大表（≥ 100万行 或 ≥ 1GB）？
        │                                  │
        ├── 常规小表 ──────────────────────┼──> [随常规发布窗口 10:00-16:00 执行]
        │                                  │
        └── 生产大表 ──> [DBA 评估免锁脚本 + 强制设置 lock_timeout] ──> [低峰时段 (10:30-11:30 / 14:00-15:00) 人工看护执行]
```

#### 1. 生产大表定义与审批门槛
- **大表界定标准**：单表数据行数 **$\ge 100$ 万行**，或物理磁盘体积（含索引）**$\ge 1\text{ GB}$**。
- **变更审批流**：所有生产 DDL 脚本（Flyway/SQL）合入前，必须指派平台组 DBA 进行专项审核。

#### 2. PostgreSQL 15 免锁变更铁律对照表

| 变更类型 | 危险阻塞做法 (绝对禁止) | PostgreSQL 15 免锁替代做法 (强制执行) |
| :--- | :--- | :--- |
| **新增/删除索引** | `CREATE INDEX idx_xxx ON big_table(col);`<br>（持有 ShareLock，全程阻塞表写入） | **强制使用并发建索引**：<br>`CREATE INDEX CONCURRENTLY idx_xxx ON big_table(col);`<br>※ 必须置入独立 SQL 文件，严禁包裹在 `BEGIN...COMMIT` 事务块内。 |
| **新增字段** | 新增带易变默认值（如 `DEFAULT random()`）或强制执行 `ALTER COLUMN TYPE`。 | 新增可空字段或带非易变常量默认值（PG 11+ 在 PG 15 中 `ADD COLUMN ... NOT NULL DEFAULT 0` 仅修改元数据，秒级无表重写）。 |
| **修改字段类型** | 直接 `ALTER TABLE t ALTER COLUMN c TYPE BIGINT;`（全表重写并全程锁死表读写）。 | **影子列双写迁移法**：新增目标列 ➔ 代码双写新旧列 ➔ 后台批处理分批回填历史数据 ➔ 切换读写并清理旧列。 |
| **新增检查/外键约束** | 直接 `ALTER TABLE ... ADD CONSTRAINT ... CHECK (...)`（全表扫描加排他锁）。 | **两阶段验证法**：<br>1. `ALTER TABLE t ADD CONSTRAINT chk_x CHECK (...) NOT VALID;`（瞬间完成）<br>2. `ALTER TABLE t VALIDATE CONSTRAINT chk_x;`（仅持有 `ShareUpdateExclusiveLock`，不阻塞读写）。 |

#### 3. 锁超时自我保护硬性条款
- 【硬性要求】所有在生产环境执行的 DDL 脚本顶部，**必须强制注入防雪崩超时熔断语句**：
  ```sql
  SET lock_timeout = '3000ms';       -- 获取锁等待超过 3 秒立即主动报错放弃，防止阻塞后续业务查询排队
  SET statement_timeout = '30000ms'; -- 非并发类单条脚本执行超时保护（CREATE INDEX CONCURRENTLY 除外）
  ```

---

### 三、Redis 7 键名空间、TTL 与大 Key 预防规范

Redis 7 承担全站分布式锁、实时库存热点缓存及会话状态管理，必须严防内存打爆与阻塞单线程模型。

#### 1. 键名命名空间硬性规范
- **统一格式**：`<domain>:<module>:<entity>:<id>`（全小写英文、数字及下划线，英文冒号分隔）；
- **长度上限**：键名总长度**严格 $\le 128$ 字节**；
- **示例**：
  - **正例**：`ord:cart:item:tenant88_u1024`、`inv:stock:sku_avail:SKU9901`
  - **反例**：`user_token_1024`（缺乏域隔离前缀）、`settlement:bill:detail:json:company_name_very_long_string_...`（键名冗长浪费内存）

#### 2. TTL 强制校验与防缓存雪崩/穿透规则
- 【硬性要求】**TTL 强制校验**：严禁业务代码向通用缓存实例写入不带过期时间（`TTL = -1` / 永不过期）的 Key。单次写入缓存的默认最长 TTL **不得超过 7 天（604,800 秒）**。确需永久保存的配置类数据必须放入 PostgreSQL 或独立申请「持久化状态专用实例」。
- 【硬性要求】**防雪崩随机抖动**：批量预热缓存时，必须在基础 TTL 上叠加随机偏移量：`TTL = base_ttl + Random(0, 300s)`，严禁数万个 Key 在同一秒同时失效击穿 DB。
- 【硬性要求】**防穿透空对象**：查询数据库不存在的数据时，应在 Redis 写入空标识占位（如 `NULL_FLAG`），并设置短过期时间（**60 秒**）。

#### 3. 大 Key（Big Key）阈值与生产禁令清单

| 指标类别 | 大 Key 认定红线阈值 | 禁止操作与替代方案 |
| :--- | :--- | :--- |
| **String 类型** | 单个 Value 体积 **$> 10\text{ KB}$** | **禁止**将整张大型采购单全量 JSON 直接塞入单一 String；应拆分字段或压缩存储。 |
| **集合类型 (Hash/List/Set/ZSet)**| 单个 Key 内元素数量 **$> 5000$ 个** 或总体内存占用 **$> 1\text{ MB}$** | **禁止**使用单一 Hash 存放整个租户所有百万级 SKU；**必须按分片后缀打散**（如 `inv:sku:shard_<id%100>`）。 |
| **高危阻塞命令黑名单** | 生产环境彻底禁用 `KEYS *`、`FLUSHALL`、`FLUSHDB` | • 检索 Key 必须用游标命令 **`SCAN`（每次 COUNT $\le 100$）**；<br>• 读取大集合严禁 `HGETALL`/`SMEMBERS`，必须用 **`HSCAN`/`SSCAN`**；<br>• 删除大 Key 严禁直接 `DEL`，**强制使用非阻塞异步释放命令 `UNLINK`**。 |

---

### 四、读写分离口径与只读从库使用规范

生产 PostgreSQL 15 采用「一主多从（Primary + Read Replicas）」高可用架构。

#### 1. 流量路由分配矩阵

| 业务操作与场景类型 | 强制路由节点 | 业务合理性与主从延迟考量 |
| :--- | :--- | :--- |
| **核心写操作与事务** | **主库 (Primary)** | 全部 `INSERT` / `UPDATE` / `DELETE` 及带锁查询 `SELECT ... FOR UPDATE`。 |
| **强一致性实时读** | **主库 (Primary)** | 刚下单后的订单详情立刻回查、库存实时扣减前的可用量校验、结算资金账户余额检查（规避主从异步复制延迟引发脏读）。 |
| **只读分析与报表导出** | **只读从库 (Replica)** | 财务月度对账报表分页汇总、运营管理大屏展示、历史归档订单多条件模糊查询、数据组定时 ETL 抽取任务。 |

#### 2. 主从复制延迟兜底规范
- 正常情况下，阿里云上海/张家口地域内部 PG 主从复制延迟 $< 100\text{ ms}$。
- **延迟容忍红线**：若在大促或批量对账入库期间从库延迟 $> 2000\text{ ms}$，平台组自动化探针将自动告警，对于「写后立即读」场景，代码层必须显式标注强制路由主库注解（如 `@MasterDataSource`）。

---

### 五、异常处理与支持通道

- **生产慢 SQL / 锁表阻断急救**：当线上发生严重锁等待且超时机制未覆盖时，由平台组当班 DBA/SRE 立即介入使用 `pg_terminate_backend(pid)` 强杀阻塞会话，保全主库可用性。
- **DDL 评审与数据库应急支持**：平台组 DBA 值班账号（飞书联系：`@平台组-DBA值班`）。
- **Redis 容量预警与实例扩容申请**：飞书提交工单并联系平台组 SRE（飞书群：`[平台]存储与中间件支持`）。

---

### 六、本篇未覆盖

邻近代码门禁、环境隔离与发布 SOP 详见：
- 生产环境 DDL 变更对应的两阶段兼容要求与回滚机制，见《生产发布与变更管理操作规程（SOP）》。
- 开发/测试/预发环境数据防回灌与脱敏造数规则，见《研发运行环境管理与数据防回灌规范》。
- 代码合入前人工评审中的 SQL 索引与缓存规范检查项，见《代码评审（Code Review）与合并门禁规范》。
- 微服务间 Kafka 消息与 RESTful 接口幂等设计，见《内部 API 接口设计与安全治理指南》。

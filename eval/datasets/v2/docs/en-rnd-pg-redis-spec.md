> Document ID: ABCRND-1002 (Simulated data, incorporated after reviewer sign-off)

---
title: PostgreSQL 15 and Redis Storage Design and Change Standard
category: Engineering
audience: Order/Inventory/Settlement/Data Domain R&D Engineers, Platform Team DBA/SRE
owner: Platform Team
version: 1
status: draft
---

This document defines database and table naming conventions, multi-tenancy and soft-delete audit constraints, lock-free production large-table DDL migration procedures for `abc co,ltd`'s core relational storage engine PostgreSQL 15, as well as Redis 7 keyspace naming conventions, mandatory TTL enforcement, Big Key governance, and database read/write splitting usage standards. This document does not cover offline data warehouse modeling details for the Data Team, nor does it cover ORM framework syntax style guides for individual microservices. R&D engineers in the Order, Inventory, Settlement, and Data domains as well as Platform Team DBAs/SREs must strictly follow this standard.

---

### 1. PostgreSQL 15 Schema Design and Audit Standards

Both the company's public cloud SaaS and on-premises deployments use PostgreSQL 15 as the primary relational database. All `CREATE TABLE` statements must satisfy the following mandatory constraints at design time.

#### 1. Naming and Data Type Mandatory Rules

| Rule Category | Mandatory Standard & Constraints | Compliant Examples | Prohibited Anti-Patterns |
| :--- | :--- | :--- | :--- |
| **Identifier Naming** | Strictly lowercase `snake_case`; length **strictly $\le 63$ bytes** (PG default limit); PostgreSQL reserved keywords (e.g., `user`, `order`, `group`) are prohibited. | `purchase_order_item`<br>`settlement_bill_log` | `OrderItem` (camelCase)<br>`order` (reserved keyword) |
| **Index Naming** | • Primary key: `pk_<table_name>`<br>• Unique index: `uk_<table_name>_<col>`<br>• Standard index: `idx_<table_name>_<col>` | `idx_order_tenant_created`<br>`uk_sku_tenant_code` | `index_1`, `a_b_idx` |
| **Currency & Numeric** | Fields representing transaction amounts, unit prices, tax rates, or settlement totals **must use `NUMERIC(18, 4)`** (or `DECIMAL`). | `total_amount NUMERIC(18, 4) NOT NULL` | `FLOAT` / `DOUBLE PRECISION` (precision loss) |
| **Time & Timezones** | Serving domestic as well as overseas Japan/South Korea customers, all timestamp columns **must use `TIMESTAMPTZ`** (timestamp with time zone), storing UTC by default. | `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()` | `TIMESTAMP` (without time zone) or `VARCHAR` for dates |

#### 2. Mandatory Audit and Multi-Tenancy Columns for Business Tables
Except for purely static read-only lookup tables, all supply chain business tables (Order/Inventory/Settlement) must include the following 7 baseline columns:
```sql
id          BIGINT NOT NULL,               -- Distributed Snowflake ID, primary key
tenant_id   VARCHAR(32) NOT NULL,          -- Multi-tenant isolation identifier (mandatory for SaaS)
created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
created_by  VARCHAR(64) NOT NULL,
updated_by  VARCHAR(64) NOT NULL,
deleted_at  TIMESTAMPTZ DEFAULT NULL       -- Soft-delete timestamp; NULL indicates active record
```

#### 3. Soft Delete and Unique Index Pitfall Prevention
- **[Mandatory]** When implementing soft deletes via `deleted_at` on a column that requires uniqueness (such as material codes within the same tenant), **a PostgreSQL Partial Unique Index must be used**. Creating a global standard unique index is strictly prohibited (otherwise, recreating a record with the same code after soft deletion will fail):
  ```sql
  -- Compliant: Enforce uniqueness only on non-deleted records
  CREATE UNIQUE INDEX uk_material_tenant_code
      ON inv_material (tenant_id, material_code)
      WHERE deleted_at IS NULL;
  ```

---

### 2. Production DDL and Lock-Free Large-Table Migration SOP

Executing schema changes in production that trigger `AccessExclusiveLock` queuing will saturate connection pools site-wide and cause outages.

```
[Engineer Submits Flyway Migration MR] ──> [Domain Tech Lead Initial Compatibility Review]
                                                      │
                                                      ▼
[Platform DBA Reviews Execution Plan & Table Size] ──> Is it a Large Table (≥ 1M rows or ≥ 1GB)?
        │                                             │
        ├── Standard Small Table ─────────────────────┼──> [Execute during normal 10:00–16:00 release window]
        │                                             │
        └── Production Large Table ──> [DBA Reviews Lock-Free Script + Enforces lock_timeout] ──> [Supervised Execution in Off-Peak Window (10:30–11:30 / 14:00–15:00)]
```

#### 1. Production Large Table Definition and Approval Gate
- **Large Table Criteria**: Any single table with **$\ge 1,000,000$ rows** or physical disk footprint (including indexes) **$\ge 1\text{ GB}$**.
- **Change Approval Workflow**: All production DDL scripts (Flyway/SQL) must be assigned to a Platform Team DBA for dedicated review prior to merging.

#### 2. PostgreSQL 15 Lock-Free Migration Mandatory Rules

| Change Type | Dangerous Blocking Approach (Strictly Prohibited) | PostgreSQL 15 Lock-Free Alternative (Mandatory) |
| :--- | :--- | :--- |
| **Add / Drop Index** | `CREATE INDEX idx_xxx ON big_table(col);`<br>(Acquires `ShareLock`, blocking all table writes for the entire duration) | **Concurrent index creation is mandatory**:<br>`CREATE INDEX CONCURRENTLY idx_xxx ON big_table(col);`<br>*Must be placed in a standalone SQL file; wrapping inside a `BEGIN...COMMIT` transaction block is strictly prohibited.* |
| **Add Column** | Adding a column with a volatile default (e.g., `DEFAULT random()`) or forcing `ALTER COLUMN TYPE`. | Add a nullable column or use a non-volatile constant default (PG 11+ / PG 15 executes `ADD COLUMN ... NOT NULL DEFAULT 0` as metadata-only in sub-seconds without table rewrite). |
| **Modify Column Type** | Running `ALTER TABLE t ALTER COLUMN c TYPE BIGINT;` directly (rewrites entire table and locks reads/writes). | **Shadow-Column Dual-Write Migration**: Add target column ➔ code dual-writes old and new columns ➔ batch job backfills historical rows ➔ switch reads/writes and drop old column. |
| **Add Check / FK Constraint** | Running `ALTER TABLE ... ADD CONSTRAINT ... CHECK (...)` directly (full table scan under exclusive lock). | **Two-Phase Validation**:<br>1. `ALTER TABLE t ADD CONSTRAINT chk_x CHECK (...) NOT VALID;` (instant)<br>2. `ALTER TABLE t VALIDATE CONSTRAINT chk_x;` (acquires only `ShareUpdateExclusiveLock`, does not block reads/writes). |

#### 3. Mandatory Lock-Timeout Circuit Breaker Clause
- **[Mandatory]** Every DDL script executed in production **must inject anti-cascade timeout protection statements at the top**:
  ```sql
  SET lock_timeout = '3000ms';       -- Abort immediately if lock wait exceeds 3 seconds to avoid queuing downstream queries
  SET statement_timeout = '30000ms'; -- Execution timeout guard for non-concurrent statements (excludes CREATE INDEX CONCURRENTLY)
  ```

---

### 3. Redis 7 Keyspace, TTL, and Big Key Prevention Standards

Redis 7 powers site-wide distributed locks, real-time inventory hot caches, and session state management; memory exhaustion and blocking the single-threaded event loop must be strictly prevented.

#### 1. Keyspace Naming Mandatory Rules
- **Unified Format**: `<domain>:<module>:<entity>:<id>` (strictly lowercase English letters, digits, and underscores, separated by colons `:`);
- **Length Limit**: Total key length **strictly $\le 128$ bytes**;
- **Examples**:
  - **Compliant**: `ord:cart:item:tenant88_u1024`, `inv:stock:sku_avail:SKU9901`
  - **Non-Compliant**: `user_token_1024` (lacks domain isolation prefix), `settlement:bill:detail:json:company_name_very_long_string_...` (overly verbose key wasting memory)

#### 2. Mandatory TTL Enforcement and Cache Avalanche/Penetration Prevention
- **[Mandatory] Mandatory TTL**: Writing keys without an expiration (`TTL = -1` / no expiry) to shared cache instances is strictly prohibited. The maximum default TTL for a single cache write **must not exceed 7 days (604,800 seconds)**. Configuration data requiring permanent persistence must reside in PostgreSQL or in a separately approved "Dedicated Persistent State Instance."
- **[Mandatory] Random Jitter Against Cache Avalanche**: When warming caches in bulk, add random jitter to the base TTL: `TTL = base_ttl + Random(0, 300s)` so tens of thousands of keys never expire in the exact same second and stampede the DB.
- **[Mandatory] Null-Object Caching Against Penetration**: When a database query returns no matching record, write a null sentinel value to Redis (e.g., `NULL_FLAG`) with a short TTL (**60 seconds**).

#### 3. Big Key Thresholds and Prohibited Production Commands

| Metric Category | Big Key Red-Line Threshold | Prohibited Operations & Required Alternatives |
| :--- | :--- | :--- |
| **String Type** | Single value size **$> 10\text{ KB}$** | **Prohibited**: Stuffing an entire large purchase order JSON into one String key; split by field or compress payload instead. |
| **Collection Types (Hash/List/Set/ZSet)** | Element count **$> 5000$** or total memory footprint **$> 1\text{ MB}$** | **Prohibited**: Storing millions of SKUs for an entire tenant in a single Hash; **must shard by suffix** (e.g., `inv:sku:shard_<id%100>`). |
| **High-Risk Blocking Commands** | `KEYS *`, `FLUSHALL`, `FLUSHDB` are completely disabled in production | • Key scanning must use cursor-based **`SCAN` (with `COUNT <= 100` per batch)**;<br>• Reading large collections with `HGETALL`/`SMEMBERS` is prohibited; use **`HSCAN`/`SSCAN`**;<br>• Deleting large keys with `DEL` is prohibited; **must use non-blocking async `UNLINK`**. |

---

### 4. Read/Write Splitting and Read-Replica Usage Standards

Production PostgreSQL 15 operates in a "Primary + Read Replicas" high-availability architecture.

#### 1. Traffic Routing Matrix

| Business Operation / Scenario | Mandatory Target Node | Rationale & Replication Lag Considerations |
| :--- | :--- | :--- |
| **Core Writes & Transactions** | **Primary** | All `INSERT` / `UPDATE` / `DELETE` statements and locking reads (`SELECT ... FOR UPDATE`). |
| **Strongly Consistent Real-Time Reads** | **Primary** | Immediate read-back of order details right after placement, available stock check before real-time deduction, settlement account balance checks (prevents dirty reads from async replication lag). |
| **Read-Only Analytics & Report Exports** | **Read Replica** | Monthly finance reconciliation paginated summaries, operational dashboards, multi-filter historical archived order searches, scheduled Data Team ETL jobs. |

#### 2. Replication Lag Fallback Standard
- Under normal conditions, intra-region PG primary-to-replica replication lag in Alibaba Cloud Shanghai / Zhangjiakou is $< 100\text{ ms}$.
- **Lag Tolerance Red Line**: If replica lag exceeds $> 2000\text{ ms}$ during promotions or bulk reconciliation ingestion, Platform Team probes alert automatically; for "read-your-own-writes" workflows, code must explicitly annotate primary routing (e.g., `@MasterDataSource`).

---

### 5. Exception Handling and Support Channels

- **Production Slow SQL / Lock Contention Emergency**: When severe lock waits occur in production outside timeout guards, Platform Team On-Call DBA/SRE intervenes immediately with `pg_terminate_backend(pid)` to kill blocking sessions and protect primary DB availability.
- **DDL Review & Emergency Database Support**: Platform Team On-Call DBA (Feishu contact: `@platform-dba-oncall`).
- **Redis Capacity Alerts & Scaling Requests**: Submit a Feishu ticket and contact Platform Team SRE (`[Platform] Storage & Middleware Support` Feishu group).

---

### 6. Out of Scope for This Document

For adjacent code gates, environment isolation, and release SOPs, see:
- Two-phase compatibility requirements and rollback mechanisms for production DDL changes: *Production Release and Change Management Standard Operating Procedure (SOP)*.
- Dev/Test/Staging data backflow prevention and synthetic data rules: *R&D Runtime Environment Management and Data Backflow Prevention Standard*.
- SQL indexing and caching checklist items during pre-merge human code review: *Code Review and Merge Gate Standard*.
- Kafka messaging and RESTful API idempotency across microservices: *Internal API Design and Security Governance Guide*.

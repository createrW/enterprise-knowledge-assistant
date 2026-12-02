> Document ID: ABCRND-1014 (Simulated data, incorporated after reviewer sign-off)

---
title: R&D Runtime Environment Management and Data Backflow Prevention Standard
category: Engineering
audience: R&D Center, Platform Team, Quality Engineering Team
owner: Platform Team
version: 1
status: draft
---

This document specifies the isolation boundaries, network access channel restrictions, strict prohibition on reverse backflow of production data, and test environment synthetic data generation and masking procedures across `abc co,ltd`'s four runtime environments: Development (`Dev`), Testing (`Test`), Staging (`Staging`), and Production (`Prod`). This document does not cover business test case implementations for individual microservices, nor does it cover cloud cost allocation across environments. All 164 R&D engineers in the R&D Center, Platform Team SREs and network engineers, and Quality Engineering Team testers must strictly enforce this standard.

---

### 1. Definitions and Network Topology Boundaries of the Four Runtime Environments

Per Section 5 of the company baseline canon, the R&D Center centrally deploys and maintains four runtime environments—**Development (`Dev`), Testing (`Test`), Staging (`Staging`), and Production (`Prod`)**—each serving a distinct mission with strict physical and logical isolation.

```
[Local Developer Workstation]
      │ (Internal VPN)
      ▼
┌────────────────┐     ┌────────────────┐     ┌────────────────┐     ┌────────────────┐
│ Dev Env (Dev)  │     │ Test Env (Test)│     │Staging (Stage) │     │ Prod Env (Prod)│
│(Single/Lt ACK) │ ──x─│ (ACK Test Cl.) │ ──x─│(Dedicated VPC) │ ──x─│(SH/Zhangjiakou)│
│Mock / Local DB │     │ Synthetic Data │     │1:1 Masked Stage│     │Real Core Prod  │
└────────────────┘     └────────────────┘     └────────────────┘     └────────────────┘
       ▲                     ▲                     ▲                     ▲
       │                     │                     │                     │
       └─────────────────────┴──────────x──────────┴─────────────────────┘
        [Lateral Cross-Env Traversal / Direct Connection to Prod PG, Redis, Kafka Strictly Prohibited]
```

#### Environment Attributes and Isolation Baseline Matrix

| Environment | Purpose | Infrastructure Form | Storage Configuration (PG / Redis / Kafka) | Network Isolation Policy | Allowed Code Branch |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Development (`Dev`)** | Daily feature coding and initial cross-microservice integration debugging | Alibaba Cloud ACK Dev namespace (`dev-*`) | Shared Dev PG 15, local single-node Redis, shared Dev Kafka cluster | Corporate intranet or VPN only; direct public internet access prohibited | `develop` or feature branches |
| **Testing (`Test`)** | Quality Engineering integration testing, automated regression, and baseline load testing | Alibaba Cloud ACK Test namespace (`test-*`) | Dedicated Test PG 15 cluster, Redis 7 Sentinel, dedicated Test Kafka cluster | Isolated network segment; outbound direct links to Staging or Prod prohibited | `test` branch |
| **Staging (`Staging`)** | 1:1 architectural mirror rehearsals and final sign-off acceptance prior to production release | Dedicated VPC and Staging ACK cluster | Dedicated Staging PG 15, Redis 7, and Kafka aligned 1:1 with Prod specs | Completely isolated from Test; configuration physically mirrors Prod | `staging` / `release/*` |
| **Production (`Prod`)** | Production runtime serving live delivery for 240 customers | Alibaba Cloud Shanghai and Zhangjiakou dual-region ACK clusters | Production HA PG 15 cluster, Redis 7 cluster, enterprise Kafka | Highest-security Prod VPC; controlled access strictly via MFA bastion host allowlist | `main` protected trunk |

---

### 2. Absolute Prohibition on Production Data Backflow

Per Section 5 of the canon: **Data must never flow backward (no production data backflow).** Copying, syncing, or loading any production manufacturing customer commercial data into non-production environments by any means is strictly prohibited.

#### 1. Zero-Tolerance Red Lines
- **[Mandatory] Database Dump Backflow Prohibited**: Using `pg_dump`, Navicat, DBeaver, or similar tools to export production PostgreSQL 15 schemas and real data and restore them into Dev, Test, or Staging databases is strictly prohibited.
- **[Mandatory] Cache and Message Mirroring Prohibited**: Mirroring production Redis RDB snapshots or production Kafka message offsets for replay/consumption in non-production environments is strictly prohibited.
- **[Mandatory] Plaintext Object Storage Download Prohibited**: Bulk downloading real customer CAD drawings, commercial contracts, or settlement vouchers from production OSS buckets to load into non-production environments is strictly prohibited.

#### 2. Typical Violations vs. Compliant Alternatives

| Violation Scenario (Bad Practice) | Root Risk & Security Harm | Compliant Alternative (Best Practice) |
| :--- | :--- | :--- |
| **Defect Troubleshooting**: An order status deadlock cannot be reproduced in Test, so a developer asks an SRE to export the full `order_info` production table into Test. | Violates the no-backflow red line; real customer unit prices and contact details are exposed unmasked in Test. | Domain Tech Lead extracts minimal redacted error logs from the production/staging console, or uses the synthetic data factory to synthesize anomalous cases matching prod schema in Test. |
| **Performance Testing**: To simulate 1M-scale inventory concurrency, a production `inventory_stock` backup dump is loaded directly into Test for stress testing. | Confidential production inventory data enters a lower-security test network, risking lateral exposure. | Use the load-test data generation scripts provided by Quality Engineering to algorithmically generate 1M synthetic SKU codes and virtual bin locations. |
| **Local Debugging**: A newly hired engineer configures a production read-only replica connection string directly in local `application.yml` for debugging. | Severely breaches network isolation; bugs in local dev code can exhaust production database connection pools. | Local development must connect only to local Docker containers or the shared Dev DB; using any production credentials is strictly prohibited. |

#### 3. Exceptional Production Sample Extraction Approval Process
When an extremely rare, system-level blocking production outage makes inspecting real production samples unavoidable for reproduction:
1. **Application Channel**: The Domain Tech Lead submits a Feishu special-exception ticket detailing why synthetic data cannot reproduce the issue;
2. **Dual Security Control**: Requires pre-approval and co-sign-off by the **Data Protection Officer (DPO) in the Security & Compliance Department**;
3. **Masked Transfer**: Inside the production bastion host, Platform Team SREs jointly execute a masking SQL script (per the *Enterprise Four-Tier Data Classification and Handling Matrix*), extracting **no more than 50** masked characteristic samples;
4. **Retention Limit**: Masked samples may be retained in the Test environment for a **maximum of 14 calendar days**, after which an automated Platform Team cron job purges them forcibly.

---

### 3. Test Environment Masking Generation and Synthetic Data Rules

The Quality Engineering Team (Chengdu) maintains the centralized "Automated Test Data Factory" to supply engineering and QA with sufficient, compliant, high-fidelity synthetic business data.

```
[Automated Data Factory (Data Factory)]
            │
  ┌─────────┼─────────┐
  ▼         ▼         ▼
[Order]    [Inventory] [Settlement]
• Mock Cust • Mock SKU  • Mock Account
• Rand Order• Sim Bin   • Perturbed Amt
  │         │         │
  └─────────┬─────────┘
            ▼
  [Load into Dev / Test Databases]
```

#### Core Business Domain Synthetic Data Baseline

| Business Domain | Core Entity | Standard Synthetic Generation Rule & Baseline | Real Data Replacement Requirement |
| :--- | :--- | :--- | :--- |
| **Order Collaboration** | Buyer / Supplier Enterprise | Uniformly use mock prefix: `MOCK_MFG_CORP_XXXX`; tax IDs use fixed-length dummy IDs filled with `9`s. | Real names and Unified Social Credit Codes of the 240 active customers are strictly prohibited. |
| **Order Collaboration** | Business Contact / Phone | Names use generic test aliases (e.g., `Tester01`, `EngLi_DEV`); phone numbers strictly use the `1380000XXXX` test range. | Entering real business contact phone numbers or emails is strictly prohibited. |
| **Inventory Visibility** | Physical Warehouse / Bin | Warehouse codes must be named `WH-TEST-01`, `WH-STAGE-02`; bin codes uniformly `ZONE-T-001`. | Using real customer factory zone codes or physical workshop locations is strictly prohibited. |
| **Inventory Visibility** | Material Code (SKU) / Batch | Material numbers use `MAT-MOCK-XXXX`; production batch numbers are salted-hashed into virtual serials. | Using real drawing numbers or material specs of customer-proprietary precision parts is strictly prohibited. |
| **Reconciliation & Settlement** | Settlement Bank Account | Bank accounts uniformly use virtual card numbers `622200000000XXXX`; routing/clearing codes use virtual test stubs. | Any real bank clearing numbers or real customer corporate accounts are strictly prohibited in Test. |
| **Reconciliation & Settlement** | Transaction Amount / Rate | Amounts are randomly generated within standard test ranges (e.g., `100.00 ~ 9999.00`); discount rate fixed at `1.00`. | Retaining real tiered customer rebate floor prices or actual commercial discount values is strictly prohibited. |

---

### 4. Cross-Environment Call Restrictions and Firewall Policies

At the network layer, the Platform Team enforces a "Default Deny" posture, implementing multi-layered network lockouts via Alibaba Cloud Security Groups, VPC route tables, and Kubernetes NetworkPolicies.

#### 1. Cross-Environment Network Access Control Matrix

| Source | Destination | Access Control Policy | Technical Enforcement Mechanism |
| :--- | :--- | :--- | :--- |
| **Development (`Dev`)** | **Prod PG / Redis / Kafka** | **Hard Block (`DROP`)** | No VPC peering routes; ACK NetworkPolicy egress block |
| **Testing (`Test`)** | **Prod PG / Redis / Kafka** | **Hard Block (`DROP`)** | Alibaba Cloud Security Group allowlist isolation; port-level hard block |
| **Staging (`Staging`)** | **Prod Databases / Storage** | **Hard Block (`DROP`)** | Dedicated VPC isolation; internal DNS resolution isolation for prod domains |
| **Production (`Prod`)** | **Any Non-Prod Storage / API** | **Hard Block (`DROP`)** | Production egress security group restrictions; reverse dependency on lower-trust services prohibited |
| **Employee Laptop / VPN** | **Prod DB Port 5432** | **Hard Block (`DROP`)** | Direct DB port exposure to public/office networks prohibited; controlled access solely via Ops bastion host |

#### 2. Technical Defense Configuration Standards
- **Database Connection Allowlisting**: Production PostgreSQL 15 and Redis 7 permit connections solely from the private subnet CIDR of production Kubernetes Pods; connections from any other subnet are dropped (`DROP`) by the firewall and logged.
- **DNS Domain Environment Isolation**: Production and non-production use distinct internal domain suffixes (e.g., `*.prod.abc-internal.com` vs. `*.test.abc-internal.com`) to prevent misconfiguration cross-environment routing at the DNS layer.

---

### 5. Exception Handling and Violation Accountability Channels

1. **Cross-Environment Misconfiguration Emergency Block**:
   - If automated detection probes deployed by the Platform Team detect a non-production container attempting to establish a TCP connection to a production storage cluster, the probe triggers an alert within **60 seconds** and automatically isolates that container Pod.
   - The on-call SRE team phones the owning Domain Tech Lead to immediately take down the misconfigured workload.
2. **Unauthorized Production Data Backflow Incident Response**:
   - As soon as unmasked production data is discovered in a test database, SRE immediately executes a database snapshot rollback and wipes the contaminated volume.
   - The Security & Compliance Department 7×24 Incident Response Team investigates the blast radius and issues a preliminary forensic report within 4 hours.

- **Infrastructure & Network Support**: Platform Team Network Team (`[Platform] Network & Environment Infrastructure Support` Feishu group)
- **Test Data Factory Support**: Quality Engineering Team (Chengdu) Test Platform Team (Feishu contact: `@qe-data-factory-oncall`)
- **Security Incidents & Compliance Reporting**: Security & Compliance Department (Feishu contact: `@sec-incident-response`)

---

### 6. Out of Scope for This Document

For adjacent data security, branching/release, and storage standards, see:
- Four-tier data classification, production export masking details, and confidential media special approvals: *Enterprise Four-Tier Data Classification and Handling Matrix*.
- GitLab branch merging and protection policies corresponding to each R&D environment: *Self-Hosted GitLab Branching Management and Daily Development Standard*.
- Production release windows (10:00–16:00), dual-sign-off approvals, and Kubernetes rolling upgrades: *Production Release and Change Management Standard Operating Procedure (SOP)*.
- PostgreSQL 15 storage design standards and large-table DDL migrations: *PostgreSQL 15 and Redis Storage Design and Change Standard*.
- Red lines for R&D code and public AI tools: *Compliance Red Lines for R&D Code and Public AI Tools*.

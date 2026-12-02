> Document ID: ABCRND-1006 (Simulated data, incorporated after reviewer sign-off)

---
title: Manufacturing Supply Chain SaaS On-Premises and Public Cloud Dual-Delivery Release Management Standard
category: Business Delivery
audience: Platform Team, Business Domain Teams, Sales & Customer Success Department
owner: Platform Team
version: 1
status: draft
---

This document defines the code evolution baseline, offline artifact packaging standards, customer version compatibility maintenance matrix, and pre-upgrade data backup and rollback verification procedures for `abc co,ltd`'s dual-delivery model serving approximately 240 manufacturing customers across mainland China and a small number in Japan and South Korea via both public cloud (multi-region Alibaba Cloud) multi-tenancy and on-premises private deployments. This document does not cover electrical/hardware specifications of customer on-premises data centers, nor does it interpret liquidated damages or legal liability clauses in commercial sales contracts. The Platform Team release engineering and delivery team, Tech Leads across Order/Inventory/Settlement domains, Project Managers in the Sales & Customer Success Department (151 staff), and on-site customer support engineers must strictly comply with this standard.

---

### 1. Dual-Delivery Architecture and Code Branch Evolution Model

The company's core business is supply chain collaboration SaaS for mid-to-large manufacturing enterprises. To prevent customer-specific on-premises customizations from severely forking the codebase and trapping the team in "uncontrolled custom versions where every upgrade breaks the database," the R&D Center enforces the principle of **"Unified Trunk, Plugin-Based Configuration Isolation, and Strict Prohibition of Hard Code Forks."**

```
[GitLab Unified Trunk main]
           │
           ├──(Bi-weekly Agile Release)──> [Public Cloud SaaS Multi-Tenant] (Alibaba Cloud Shanghai/Zhangjiakou ACK Auto Rolling Upgrade)
           │
           └──(Quarterly Baseline Release)──> [Standard Release Tag: vX.Y.Z]
                                     │
           ┌─────────────────────────┴─────────────────────────┐
           ▼                                                   ▼
[Standard Offline Artifact Bundle (Harbor + Nexus)]    [Customer On-Premises Custom SPI Extension Pack]
(Full Container Images / Standard Helm Chart)          (Independent Config Pack / External ERP Adapter Plugin)
           │                                                   │
           └─────────────────────────┬─────────────────────────┘
                                     ▼
                     [Controlled On-Site Upgrades Across 240 Customers]
```

#### 1. Branch Derivation and Customization Convergence Rules
- **Single-Trunk Principle**: Core business logic across all domains (Order Collaboration, Inventory Visibility, Reconciliation & Settlement) must reside in the GitLab `main` trunk branch. **Creating permanent, standalone GitLab branches for specific on-premises customers for independent development is strictly prohibited.**
- **Extension Mechanism (SPI / Plugin Architecture)**: Unique external integration requirements from manufacturing customers (such as adapters for specific ERP/WMS protocols) must be implemented via Service Provider Interfaces (SPI) or standalone pluggable plugin repositories and dynamically mounted at deployment time, keeping the core application 100% unified.
- **Compliant vs. Non-Compliant Examples**:
  - **Compliant**: Manufacturing Customer A uses non-standard legacy SAP settlement documents; the engineering team implements the Settlement domain SPI interface in a standalone `adapter-sap-custom` repository and packages it as an independent JAR mounted into the container at runtime.
  - **Non-Compliant**: Writing `if (tenantId == "CLIENT_A") { ... }` directly in the Order domain trunk code and hardcoding customer-specific fields into the public cloud main project.
    *Consequence of Violation: Severely pollutes the public cloud multi-tenant baseline and prevents other customers' versions from evolving together.*

---

### 2. On-Premises Deployment Artifact Packaging Standards

All on-premises distribution media delivered to customer sites must be built uniformly by the self-hosted GitLab CI automated pipeline and exported via Harbor/Nexus. **Field engineers are strictly prohibited from running `docker save` on development laptops to manually assemble deployment packages.**

```
[GitLab CI Automated Pipeline]
            │
  ┌─────────┼─────────┬─────────────┐
  ▼         ▼         ▼             ▼
[Images]  [Deps]    [Templates]   [DB Migrations]
• Harbor  • Nexus   • Helm        • PG 15 SQL
  Offline   JAR       Chart         Upgrade/Rollback
  Tar       Deps                    Scripts
  │         │         │             │
  └─────────┴────┬────┴─────────────┘
                 ▼
    [Package Delivery BOM & SHA256 Signature]
```

#### 1. Offline Artifact Bill of Materials (BOM) Standard

| Artifact Component Category | Source & Format | Naming Convention | Integrity & Security Requirements |
| :--- | :--- | :--- | :--- |
| **Application Container Image Bundle** | Automated Harbor export<br>`tar.gz` offline image archive | `abc-saas-images-v<X.Y.Z>.tar.gz` | Contains complete images for Order, Inventory, Settlement, and other microservices, accompanied by a SHA-256 checksum file; must pass Harbor static vulnerability scanning (0 high/critical vulnerabilities). |
| **Private Dependencies & Plugin Pack** | Exported from Nexus private repo<br>ZIP archive | `abc-saas-plugins-v<X.Y.Z>.zip` | Contains third-party JAR dependencies and certified integration drivers tailored to customer environments. |
| **Kubernetes Orchestration Template** | Standardized by Platform Team<br>Helm Chart tarball | `abc-chart-v<X.Y.Z>.tgz` | Enforces externalizing customer internal domains, IPs, and resource quotas into a separate `values-customer.yaml`, with image names and tags fully parameterized. |
| **Database Migration Script Pack** | Exported from GitLab source repo<br>SQL incremental upgrade bundle | `db-migrate-v<X.Y.Z>.tar.gz` | Contains PostgreSQL 15 initialization schemas as well as incremental upgrade (`V<version>__upgrade.sql`) and rollback (`U<version>__rollback.sql`) scripts between versions. |

#### 2. Packaging and Tamper-Verification Workflow
1. After delivery media is exported, the pipeline automatically generates a full-BOM `checksum.sha256` manifest;
2. Before extracting on site, the field deployment engineer must run verification:
   ```bash
   sha256sum -c checksum.sha256
   ```
   If any hash mismatch occurs, deployment is strictly prohibited and the engineer must contact the Platform Team to re-pull the artifacts.

---

### 3. Version Compatibility Matrix and Baseline Maintenance Policy Across 240 Customers

To balance rapid public cloud iteration (bi-weekly) with the stability preferences of on-premises manufacturing customers (quarterly or semi-annual upgrades), the company enforces a controlled version lifecycle baseline.

#### 1. "N-2" Major Version Maintenance Rule
- The R&D Center **provides security patches and technical support only for the current latest version (N) and the two preceding minor versions (N-1, N-2)**;
- For legacy on-premises customer versions older than N-2, the Customer Success Department must drive customer upgrade projects; without special executive approval, the R&D Center will no longer provide standalone code-level hotfixes.

#### 2. Version Maintenance Matrix Baseline

| Version Code | Deployment Model | Installed Customer Coverage | Support Status | Database Schema Compatibility Requirement |
| :--- | :--- | :--- | :--- | :--- |
| **v2.14 (Latest)** | Public cloud multi-tenant primary<br>& recently delivered flagship on-prem customers | ~90 customers | **Active Support** | Baseline definition; includes latest order scheduling and settlement reconciliation capabilities. |
| **v2.13 (N-1)** | Existing stable on-premises production customers | ~110 customers | **Maintenance Support** | Supports direct upgrade to v2.14; PG 15 incremental migration scripts must guarantee forward compatibility. |
| **v2.12 (End of Maintenance)** | Earlier deployed legacy on-premises customers | ~30 customers | **Security Only** | P0 critical defect fixes only; database upgrades must follow stepped migration scripts (v2.12 ➔ v2.13 ➔ v2.14). |
| **v2.11 and earlier** | Legacy overdue isolated on-prem deployments | ~10 customers | **End of Life (EOL)** | Blind on-site direct upgrades are strictly prohibited; requires joint Platform Team assessment, data refactoring, and fresh migration initialization. |

#### 3. Hard Backward-Compatibility Requirements for APIs
- Publicly exposed APIs (such as integrations with customer ERP/WMS) must follow the **"Additive-Only Fields (Never Remove)"** principle.
- Deprecated APIs must be marked `Deprecated` in documentation in advance and maintain invocation compatibility for at least **2 minor release cycles (no less than 180 days)**.

---

### 4. On-Premises Upgrade SOP and Data Backup / Rollback Verification

On-site upgrades are typically performed during manufacturing customer maintenance shutdowns or weekend non-production windows. Field engineers must strictly execute the four-step procedure to guarantee zero data loss.

```
[Step 1: Pre-Upgrade Prep] ──> PG 15 Full Physical/Logical Cold Backup ──> Backup Integrity Verification
                                      │ (Backup Verified)
                                      ▼
[Step 2: Downtime & Verify] ──> Drain/Suspend External Traffic ──> sha256 Media Check (Limit: ≤ 15 min)
                                      │
                                      ▼
[Step 3: Execute Upgrade]   ──> Run DB Incremental SQL ──> Helm Rolling Container Replacement (Limit: ≤ 45 min)
                                      │
                                      ▼
[Step 4: Smoke Acceptance]  ──> Core Order/Inventory/Settlement Test Verification (Limit: ≤ 30 min)
                                      │
               ┌──────────────────────┴──────────────────────┐
               ▼ (Pass)                                      ▼ (Fail)
    [Upgrade Succeeded; Open Traffic]             [Trigger Mandatory Rollback SOP (≤ 30 min)]
```

#### 1. Detailed Execution Steps and Time Limits

| Phase / Step | Executing Owner | Key Actions & Mandatory Checkpoints | Max Phase Duration |
| :--- | :--- | :--- | :--- |
| **Step 1: Dual Physical & Logical Cold Backup** | Field Engineer / Customer DBA | Execute full logical backup: `pg_dump -Fc -f backup_pre_v214.dump <dbname>`;<br>Take storage volume snapshots and verify the dump archive can be decompressed. | 60 minutes |
| **Step 2: Maintenance Window & Media Verification** | Field Engineer | Suspend external requests at the edge gateway and display a maintenance page to the customer;<br>Run `sha256sum -c` to verify Harbor image bundle integrity. | 15 minutes |
| **Step 3: DB Migration & Container Replacement** | Field Engineer | Execute `V*__upgrade.sql` scripts in order;<br>Run `helm upgrade -f values-customer.yaml` for rolling application replacement. | 45 minutes |
| **Step 4: Business Smoke Regression** | Customer Success Delivery Manager | Execute standard Quality Engineering smoke test cases:<br>1. Create and submit a collaborative purchase order;<br>2. Verify real-time material stock reservation and deduction;<br>3. Generate a test reconciliation bill. | 30 minutes |

#### 2. Mandatory On-Site Rollback Triggers
If any of the following occur during Step 4 smoke verification, **the On-Site Commander must issue an immediate abort-and-rollback order**:
1. Database upgrade script execution fails, leaving critical tables locked;
2. Core microservice Pods fail to pass health checks (`Readiness` probe stays red) for more than 15 minutes;
3. Core business blocker: inability to submit purchase orders or negative inventory reservation balances.

#### 3. Rollback Execution SOP (30-Minute Hard Target)
1. **Stop Application**: Run `helm rollback <release-name>` or take down new-version Pods;
2. **Restore Database**: Completely restore the database using the pre-upgrade backup file:
   ```bash
   dropdb <dbname> && createdb <dbname>
   pg_restore -d <dbname> backup_pre_v214.dump
   ```
3. **Bring Up Previous Version**: Confirm legacy microservice Pods return to `Running` state;
4. **Verify Rollback**: Re-run smoke test cases to confirm data and system state have returned to the pre-upgrade baseline;
5. **Restore External Traffic** and notify the customer that the rollback is complete.

---

### 5. Compliance and Customer Fulfillment Boundary Statement

If an on-premises upgrade causes customer manufacturing line downtime, order workflow delays, or commercial data corruption due to system defects or operational errors, any resulting commercial contract breach liability, damage caps, and legal indemnification clauses fall outside the scope of R&D engineering SOPs. Specific interpretations are governed by the latest contract legal opinions issued by the Security & Compliance Department, Sales & Customer Success Department, and external legal counsel. [Pending HR / Legal Confirmation]

---

### 6. Out of Scope for This Document

For adjacent release, storage change, and API design procedures, see:
- Public cloud production release windows (10:00–16:00) and dual-sign-off approvals: *Production Release and Change Management Standard Operating Procedure (SOP)*.
- GitLab branching standards and code protection policies: *Self-Hosted GitLab Branching Management and Daily Development Standard*.
- PostgreSQL 15 storage design standards and lock-free large-table DDL migrations: *PostgreSQL 15 and Redis Storage Design and Change Standard*.
- Escalating customer on-site defects to R&D and Hotfix fast-track channels: *Production Business Defect and Customer Ticket Escalation Mechanism*.
- RESTful and Kafka API decoupling governance across microservices: *Internal API Design and Security Governance Guide*.

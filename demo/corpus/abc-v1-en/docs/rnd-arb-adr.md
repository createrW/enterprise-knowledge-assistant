> Document ID: ABCRND-1007 (Simulated data, incorporated after reviewer sign-off)

---
title: Architecture Review Board (ARB) Operations and Architecture Decision Record (ADR) Standard
category: Engineering
audience: CTO, Domain Tech Leads, Platform Team Lead, Principal Architects, Senior Engineers
owner: R&D Center (Architecture Review Board)
version: 1
status: draft
---

This document defines the mandatory intake criteria for `abc co,ltd`'s Architecture Review Board (ARB), the submission workflow for the Wednesday afternoon regular review meeting, participant roles and responsibilities, architectural review standards for multi-domain/storage/cross-region designs, and the standardized authoring and GitLab archiving process for Architecture Decision Records (ADRs). This document does not cover routine single-microservice internal table schema adjustments or weekly sprint scheduling communications. The CTO, Tech Leads of the Order/Inventory/Settlement/Data/Quality Engineering domains, the Platform Team Lead, and senior engineers responsible for technical design must strictly enforce this standard.

---

### 1. Mandatory Intake Checklist for the Architecture Review Board (ARB)

To prevent "domains reinventing the wheel independently, middleware sprawl, and cross-domain call deadlocks," any change touching the following 6 categories of high-impact architectural changes **is strictly prohibited from project kick-off or merging to protected branches without formal ARB approval**.

| Trigger Category | Specific Architectural Scenarios Requiring ARB Review | Typical Consequences of Bypassing ARB |
| :--- | :--- | :--- |
| **1. Multi-Domain Interaction Refactoring** | Adding new synchronous strong-dependency call chains across the Order, Inventory, and Settlement core domains, or modifying shared core state machine contracts. | Causes microservice circular dependencies, transaction cascades, and tight coupling decay. |
| **2. Introduction of New Storage or Middleware** | Requesting to introduce storage engines or middleware outside the company's baseline tech stack (PostgreSQL 15 / Redis 7 / Kafka / OSS), such as Elasticsearch or MongoDB. | Uncontrolled tech stack fragmentation; Platform Team lacks capability to operate and maintain reliably. |
| **3. Cross-Region & Active-Active Design** | Changes involving cross-region real-time data synchronization, active-active routing, or cross-region disaster recovery failover between Alibaba Cloud Shanghai and Zhangjiakou regions. | High cross-region network latency degrades core order placement and stock deduction performance. |
| **4. Dual-Delivery Architecture Exceptions** | New architectural components that may break the "single-trunk" baseline shared by public cloud multi-tenancy and ~240 on-premises customers (e.g., hard dependencies on cloud-only proprietary SaaS services). | On-premises customers cannot upgrade or receive releases, forcing code repository forks. |
| **5. New Services & Large Table Sharding** | Splitting out a new standalone microservice code repository, sharding/partitioning core tables with 10M+ rows, or major version upgrades of foundational core frameworks. | Over-fragmentation of microservices, increasing cross-network call overhead and distributed tracing operational burden. |
| **6. High Cloud Resource & Compute Budgets** | New business architecture projected to increase annualized Alibaba Cloud spend by $\ge 100,000$ RMB for a single project, or significantly expand self-hosted Qwen2.5 GPU inference nodes. | Uncontrolled infrastructure costs and wasted token/GPU compute resources. |

- **[Recommended]** Routine internal API extensions within a single domain or minor table column additions following existing standards may be reviewed internally by the respective Domain Tech Lead and **do not require ARB submission**.

---

### 2. Wednesday Regular Meeting Cadence and Submission SOP

The Architecture Review Board operates on a fixed cadence to ensure every proposal undergoes thorough asynchronous pre-reading and rigorous challenge before the meeting.

```
[Before Tuesday 12:00] Proposal Owner submits Technical Design Doc + Draft ADR MR
       │
       ▼ (ARB Secretariat validates completeness; proposals missing cost/degradation plans are rejected)
[Before Tuesday 18:00] Official Wednesday agenda published; all members async pre-read and leave comments
       │
       ▼
[Wednesday 14:00 - 16:00] Formal ARB Meeting Convened (30 minutes max per topic)
       │
       ├── Approved ──> [Before Thursday 18:00] Revise and merge ADR into GitLab archive ──> Unblock coding
       │
       └── Returned for Revision ──> Conduct additional validation or rewrite alternatives; defer to next Wednesday
```

#### Four Mandatory Submission Elements (All Required)
Submitters must complete the intake form in the Feishu ARB portal and attach a link to a technical design document containing:
1. **Problem Context and Scale Estimates** (daily average QPS, peak TPS, 3-year data growth projection);
2. **Comparison Table of at Least 2 Alternative Architectures** (comparing pros/cons, migration cost, and operational complexity);
3. **Disaster Recovery, Degradation, and Observability Design** (how to circuit-break when downstream hangs, and Prometheus/Loki/OTel instrumentation);
4. **Public Cloud & On-Premises Dual-Delivery Compatibility Analysis** and monthly infrastructure cost estimates.

---

### 3. Participant Responsibilities and Decision-Making Mechanism

Per Section 4 of the canon, permanent ARB seats consist of the **CTO, Domain Tech Leads, and the Platform Team Lead**, connected simultaneously across Shanghai and Chengdu via Feishu video conferencing.

| Participant | Role & Positioning | Core Review Focus Areas | Voting & Decision Authority |
| :--- | :--- | :--- | :--- |
| **CTO** | ARB Chair / Final Arbitrator | Evaluates alignment with long-term company technical roadmap, strategic tech debt, and ROI. | Holds veto power and final tie-breaking decision authority. |
| **Platform Team Lead** | Infrastructure & Secretariat Lead | Reviews Alibaba Cloud ACK deployment topology, storage capacity, middleware operational readiness, release windows, and cloud cost. | Holds veto power over introducing new middleware and infrastructure budgets. |
| **Domain Tech Leads**<br>(Order / Inventory / Settlement) | Guardians of Domain Boundaries | Reviews whether cross-domain interactions follow ACL decoupling, domain model purity, and absence of circular calls. | Responsible for reviewing their domain's external contracts and core data isolation. |
| **Data Team / Quality Engineering Leads**<br>(Chengdu Representatives) | Data & Quality Gate Assessors | Evaluates data warehouse ETL compatibility, AI compute integration standards, testability, and load-testing readiness. | Reviews load-testing plans and enforceability of quality gates. |
| **Security & Compliance Representative**<br>(Mandatory for Confidential / Cross-Border Topics) | Security & Privacy Compliance Reviewer | Verifies L3/L4 data encryption-at-rest strategies, external API authentication, and compliance boundaries for overseas clients (e.g., Japan/South Korea). | Holds veto power over proposals violating security baselines or data compliance red lines. |

---

### 4. Core Review Standards for Multi-Domain, Storage, and Cross-Region Designs

All technical proposals submitted for review must explicitly address the following architectural red lines (with compliant and non-compliant benchmarks):

| Review Dimension | Mandatory Architectural Criterion | Compliant Example (Approved) | Non-Compliant Example (Rejected) |
| :--- | :--- | :--- | :--- |
| **Multi-Domain Boundaries** | • **Cross-Database Direct Queries Prohibited**: Order, Inventory, and Settlement domains must never directly query each other's PostgreSQL tables across databases;<br>• Non-core eventual-consistency steps should prefer Kafka async event decoupling. | Settlement domain subscribes to `OrderConfirmed` Kafka events published by Order domain to trigger reconciliation statement generation, adapting data via an ACL. | Settlement domain configures a direct database account in reporting SQL to cross-database `JOIN` Order master tables and Inventory ledger tables. |
| **Storage Component Convergence** | • Prefer existing PostgreSQL 15 + Redis 7;<br>• Prohibited from introducing heavyweight new components for a single simple requirement. | Using PostgreSQL 15 native JSONB columns with GIN indexes to support unstructured extended attribute queries. | Requesting a standalone 3-node Elasticsearch cluster solely to search tens of thousands of order remark strings. |
| **Cross-Region Calls** | • Physical cross-city RTT latency between Alibaba Cloud Shanghai and Zhangjiakou is ~25–35ms; **initiating synchronous strong-consistency RPCs or distributed locks across both regions within a single core write request is strictly prohibited**. | Core business units complete writes end-to-end within the same region, using async messaging for cross-region DR sync and read replicas. | Deploying the Order service in Shanghai ACK while pointing its associated Redis lock cluster to nodes in the Zhangjiakou region. |
| **Dual-Delivery Compatibility** | • On-premises deployments must remain lightweight and deployable; hard-binding core workflows to proprietary public-cloud-only SaaS services is strictly prohibited. | Abstracting a unified object storage interface (adapting both Alibaba Cloud OSS and S3-compatible MinIO for on-premises sites). | Hardcoding business logic deeply bound to a proprietary queue service available only on Alibaba Cloud public cloud, with no local fallback. |

---

### 5. Architecture Decision Record (ADR) Template and Archiving Requirements

All major technical decisions approved by the ARB must be captured as standardized **ADR (Architecture Decision Record)** documents, completely eliminating "verbal decisions with no written record afterward."

#### 1. Canonical GitLab Archive Path and Numbering Rules
- **Hosting Repository**: Self-hosted GitLab `platform/architecture-decision-records` repository;
- **File Path**: `/docs/adr/YYYY/ADR-XXXX-<topic-slug>.md` (e.g., `docs/adr/2026/ADR-0042-kafka-idempotent-outbox.md`);
- **Immutability Principle**: Once an ADR is marked `Accepted`, modifying or overwriting its historical text directly is prohibited. If future architectural evolution overturns an earlier decision, a new number must be created (e.g., `ADR-0088`) and the old ADR's status updated to `Superseded by ADR-0088`.

#### 2. Standard ADR Markdown Authoring Template
```markdown
# ADR-XXXX: <Concise Decision Title, e.g., Adopt Local Outbox Pattern for Eventual Consistency Between Order and Settlement>

- **Date**: YYYY-MM-DD
- **Status**: Proposed | Accepted | Deprecated | Superseded by ADR-YYYY
- **Author**: <Name / Domain>
- **Deciders**: CTO, Platform Team Lead, Order Domain Tech Lead, Settlement Domain Tech Lead
- **Related Jira**: [ARCH-XXX]

## 1. Context
Describe the business pain points triggering this decision, current system bottlenecks, and core technical constraints (including projected traffic and dual-delivery requirements).

## 2. Options Considered
- **Option A**: ... (Pros / Cons / Cost)
- **Option B**: ... (Pros / Cons / Cost)

## 3. Decision
Clearly state the selected final option and list core boundary agreements (such as timeout thresholds, degradation strategies, and storage/security compliance).

## 4. Consequences
- **Positive Outcomes**: ...
- **New Complexity & Known Tech Debt Introduced**: ...
- **Follow-up Action Items & Owners**: ...
```

---

### 6. Expedited Review Channel and Communication Contacts

1. **Expedited ARB Special Review Channel**:
   If an urgent bid for a flagship manufacturing customer or a production P0 architectural refactoring cannot wait until the next Wednesday regular meeting:
   - The responsible Domain Tech Lead may submit an "ARB Expedited Review Request" in Feishu and directly message the CTO and Platform Team Lead;
   - Upon CTO approval, core seat holders convene online within **4 business hours** for a 30-minute expedited ruling, which must still be archived as an ADR afterward.
2. **ARB General Contact Window**:
   - Topic scheduling and template inquiries: Platform Team Lead / ARB Secretariat (Feishu group: `[Architecture] ARB Architecture Review Board`).

---

### 7. Out of Scope for This Document

For adjacent coding standards, API governance, and storage design standards, see:
- Microservice API contract standards and Kafka event decoupling across Order, Inventory, and Settlement: *Internal API Design and Security Governance Guide*.
- PostgreSQL 15 schema design, lock-free large-table DDL changes, and Redis 7 standards: *PostgreSQL 15 and Redis Storage Design and Change Standard*.
- Single-trunk code constraints for public cloud multi-tenant and customer on-premises dual delivery: *Manufacturing Supply Chain SaaS On-Premises and Public Cloud Dual-Delivery Release Management Standard*.
- Engineer code merge and CI gate intake standards: *Code Review and Merge Gate Standard*.
- Cross-site joint R&D synchronization between Shanghai HQ and the Chengdu R&D Center: *Shanghai–Chengdu Cross-Site R&D Collaboration Agreement*.

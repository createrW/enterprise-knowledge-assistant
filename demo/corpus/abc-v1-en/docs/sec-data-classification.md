> Document ID: ABCSEC-1002 (Simulated data, incorporated after reviewer review)

---
title: Enterprise Four-Tier Data Classification and Handling Matrix
category: Security & Compliance
audience: All Employees, R&D Center, Product Department, Security & Compliance Department
owner: Security & Compliance Department
version: 1
status: draft
---

This document establishes the classification criteria for `abc co,ltd`'s four internal data tiers, storage and transit encryption standards, production export masking rules, and special approval workflows for accessing confidential media. This document does not cover account provisioning workflows for specific business systems or interpret national statutory details. All employees (with particular emphasis on the R&D Center, Product Department, and Security & Compliance Department) must strictly comply with this policy.

---

### 1. Four-Tier Data Classification Standards and Determination Examples

Company data is classified into four tiers: Public, Internal, Restricted, and Confidential. Classification follows the **"High-Water Mark" principle**: when multiple data classes are stored or transmitted together, the entire dataset is governed by the highest classification present.

| Tier Code | Tier Name | Core Definition | Typical Business Scenarios & Examples | Positive Example | Negative Example (Common Misclassification) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **L1** | **Public** | Information approved by the company for external release whose disclosure causes no direct adverse impact to the company or customers. | Official website marketing materials, published product whitepapers, public standard OpenAPI documentation, official job postings. | Classifying the "Supply Chain Collaboration Platform Core Capability Architecture Diagram" displayed on the official website as L1. | **Incorrect**: Classifying an unpublished customer on-premises deployment architecture blueprint as L1. (On-premises topology exposes customer intranet assets and is at least L3.) |
| **L2** | **Internal** | Routine internal company information visible only to active employees; leakage may cause minor disruption to internal operations without endangering customer commercial security. | Routine internal Feishu docs, standard business logic code in GitLab, Jira story and defect titles, internal office network setup guides. | Classifying Order Domain business model code in the self-hosted GitLab repository as L2. | **Incorrect**: Classifying code files containing database connection credentials or production domain configuration files as L2. (Credential-bearing assets are at least L4.) |
| **L3** | **Restricted** | Sensitive information scoped to specific business domains or designated project teams, accessible strictly on a **"Need-to-Know"** basis. Leakage would cause major harm to customer supply chain operations or commercial reputation. | Unsanitized manufacturing customer order fulfillment records, real-time material inventory and forecast dashboards, supplier delivery schedules, production APM traces and topology details. | Classifying "Key Raw Material Safety Stock Thresholds and In-Transit Quantities" in the inventory visibility module for Manufacturing Customer A as L3. | **Incorrect**: Treating customer order details exported from production as ordinary test samples in an internal shared drive. (Unsanitized production data must never be downgraded to L2.) |
| **L4** | **Confidential** | Core company trade secrets or ultra-sensitive customer commercial assets whose leakage would trigger major lawsuits, regulatory penalties, or business disruption. | Settlement Domain customer reconciliation/clearing details and bank accounts, tiered supplier rebate floor-price contracts, PostgreSQL 15 production superuser credentials/private keys, KMS root keys, ACK cluster Kubeconfigs. | Classifying Settlement Domain "Monthly Supplier Settlement Bank Statements and Preferential Rebate Rates" as L4. | **Incorrect**: Having an SRE send an unsanitized production PG primary backup directly to R&D during an urgent outage investigation. (Sending unsanitized L4 media is strictly prohibited.) |

---

### 2. Full-Lifecycle Data Handling Matrix

All employees must strictly enforce the following technical baselines and operational constraints when handling data:

| Tier Code | Storage Standard (PostgreSQL 15 / OSS) | Network Transit & Channels | Local Retention & Media Standard | External Public AI Tool Permission | Internal `abc-gateway` Permission |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **L1 (Public)** | No mandatory encryption; OSS may allow standard read access. | Must use HTTPS (TLS 1.2+). | Local download and retention permitted; clean up periodically. | **Permitted** | **Permitted** |
| **L2 (Internal)** | PG standard disk-level encryption enabled; OSS buckets private read/write. | TLS 1.2+ mandatory; plaintext HTTP prohibited. | Corporate-issued workstations only; wiped upon offboarding per procedure. | **Permitted** (text/non-code only)<br>※ *Note: Pasting repository code is prohibited* | **Permitted** (including IDE coding assistance and Q&A) |
| **L3 (Restricted)** | PG Transparent Data Encryption (TDE) mandatory; OSS Server-Side Encryption (SSE-KMS) mandatory. | TLS 1.3 / mTLS dedicated channels mandatory; cross-domain requests require signatures. | **Downloading to personal/local endpoints strictly prohibited**; online inspection via dedicated prod/staging consoles only. | **Strictly Prohibited** (never input L3 data into external public AI under any circumstances) | **Restricted** (requires data masking and compliance with gateway audit policies) |
| **L4 (Confidential)** | Critical sensitive fields (amounts, accounts, private keys) must be encrypted at the application layer with AES-256-GCM before storage; dedicated physical isolation / independent KMS keys. | Restricted to designated ops bastion hosts over private internal networks with E2E encryption and session recording. | **Unapproved local disk storage strictly prohibited**; ephemeral in-memory loading only; writing to offline media strictly forbidden. | **Strictly Prohibited** (violators face immediate redline disciplinary action) | **Strictly Prohibited** (raw confidential fields must never be passed to any LLM) |

#### Behavioral Standards and Requirements
- **[Mandatory]** Employees are prohibited from uploading L3 (Restricted) or L4 (Confidential) data in plaintext to public cloud drives, personal instant-messaging groups, or external collaboration tools without authorization.
- **[Mandatory]** Per Section 5 of the canon, **external public AI tools are permitted to process only "Public" and "Internal" data**. Entering any Restricted/Confidential data containing customer order details, production inventory, or settlement reconciliation information into external commercial LLMs is strictly prohibited.
- **[Mandatory]** Per Section 5 of the canon, **copying or pasting code from self-hosted GitLab repositories directly into external public AI tools is prohibited**. Code completion and technical Q&A must uniformly route through the internal `abc-gateway`.
- **[Recommended]** Domain engineering teams should apply logical isolation and least-exposure principles when designing schemas and data flows; external-facing APIs must never expose fields beyond what frontend business logic requires.

---

### 3. Production Database Export and Manufacturing Data Masking Matrix

When production environment (PostgreSQL 15 / OSS) data must be exported for complex production defect debugging or integration troubleshooting, static or dynamic masking must be completed prior to export or within the export pipeline. **Directly backfilling unsanitized production data into development, test, or staging environments is strictly prohibited.**

#### 1. Core Business Field Masking Rules

| Business Domain | Field Category | Common Field Examples | Mandated Masking Method | Positive Output Example | Negative Output Example |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Order Domain** | Buyer / Supplier Full Legal Name | `customer_name`, `vendor_name` | Mask keeping first 2 and last 2 characters, replacing middle with 4 `*` | `SH****Tech Corp` | `Shanghai SmartMfg Tech Co., Ltd.` (full plaintext) |
| **Order Domain** | Legal Representative / Business Contact | `contact_name`, `legal_person` | Pseudonymized replacement (deterministic mapping to synthetic name) or masking | `J*** Z.` or `SyntheticUser_A` | `Jianguo Zhang` (real name exposed in plaintext) |
| **Order Domain** | Contact Phone / Mobile | `mobile`, `contact_phone` | Keep first 3 and last 4 digits; mask middle 4 characters | `138****1234` | `13812345678` (real contact info leaked) |
| **Inventory Domain** | Warehouse Physical Address / Workshop ID | `warehouse_addr`, `workshop_id` | Generalize to prefecture-level city; null out street and unit numbers | `Suzhou, Jiangsu ***` | `Workshop 3, 88 Keji Rd, Suzhou Hi-Tech Zone, Jiangsu` |
| **Inventory Domain** | Production Material Batch & Serial Numbers | `batch_no`, `serial_number` | One-way salted HMAC-SHA-256 hash, truncated to first 12 characters to preserve uniqueness | `b4c9e81a7d2f` | `BAT-20261130-A01` (exposes real production schedule) |
| **Settlement Domain** | Supplier / Corporate Settlement Bank Account | `bank_account`, `settlement_iban` | Retain only the last 4 digits; mask all preceding digits | `**** **** **** 8892` | `6222 0212 1234 5678 892` (full account exposed) |
| **Settlement Domain** | Material Unit Price / Settlement Floor Price / Rebate Rate | `unit_price`, `rebate_rate` | Multiply by a random perturbation factor (±30%–50%) or replace with fixed default test value | Original `1280.00` perturbed to `999.00` | Original `1280.00` exported verbatim to testers |

#### 2. Standard Masking Execution Workflow
1. **Trigger Condition**: Reproducing a complex customer defect that cannot be simulated in existing test environments, necessitating real production data samples.
2. **Extraction & Processing Owners**: The respective domain Tech Lead (Order/Inventory/Settlement/Data) determines the minimum necessary export field set, and the on-duty Platform SRE executes the masking SQL script jointly.
3. **Retention Limit**: Exported masked samples may be retained in test/staging environments for no longer than 14 calendar days, after which an automated Platform Team job purges the data.

---

### 4. Special Approval Procedure for Accessing Confidential Data and Classified Media

Routine access to Confidential (L4) data and media is locked down at the highest technical security level. When exceptional circumstances such as external audits, legal forensics, or extreme system recovery necessitate inspecting or mounting confidential media, strict dual-control online/offline special approval is mandatory.

```
[Business Initiator]
    │ (Submit "Confidential Media Special Access Request" in Feishu)
    ▼
[Direct Department Head (Tech Lead / Director)]
    │ (Business necessity & need-to-know verification; within 4 hours)
    ▼
[Resource Domain Owner]
    │ (Resource architecture & breach blast-radius assessment; within 4 hours)
    ▼
[Security & Compliance Dept - Data Protection Officer]
    │ (Independent compliance review & encrypted channel assignment; standard 24h / urgent 4h)
    ▼
[IT Support Dept / On-Duty Platform SRE]
    │ (Provision access on controlled ops bastion host, enable audit recording & set expiry)
    ▼
[Special Access Execution (Max 8 hours per session, full audit trail)]
```

#### 1. Approval SLA and Accountability Matrix
- **Standard Requests**: Must be initiated at least 1 business day in advance; total end-to-end SLA across all nodes must not exceed 24 hours.
- **Production P0 Emergency Outage Response**: After spinning up an emergency channel in Feishu, the on-duty SRE marks the request "Emergency Channel," and the Data Protection Officer completes joint sign-off within 4 hours (24/7 response).
- **Primary Approving Authority**: Security & Compliance Department **Data Protection Officer** (holds absolute veto power).

#### 2. Technical Constraints During Access Execution
- **[Mandatory]** Granted special access windows **must not exceed 8 hours per session**. Upon expiration, the system automatically severs the connection and revokes credentials.
- **[Mandatory]** Access must take place inside a dedicated controlled bastion host or designated managed terminal, with local clipboard redirection and screen capture forcibly disabled.
- **[Mandatory]** Bastion command auditing and full video recording must remain enabled throughout, with audit logs automatically synced to secure cold storage and retained for at least 180 days.

#### 3. Exception Handling and Contact Channels
- If any unauthorized data export attempt or anomalous outbound network connection occurs during a special access session, the 24/7 Incident Response Team automatically triggers a circuit breaker to terminate the session.
- Emergency contacts:
  - Feishu emergency on-call handle: `@sec-incident-response (Sec-Ops)`
  - Data compliance special approval inquiries: `@dpo-office (DPO)`

---

### 5. Compliance Boundaries and Exceptions

1. **Public AI Tool Redline**: If an employee violates policy by pasting L3 customer production data or L4 trade secrets into an external public LLM, upon detection by network probes or the gateway, all relevant system privileges are immediately suspended and the case is handed over to the Security & Compliance Department for investigation.
2. **Overseas Customers & Personal Information Compliance**:
   When delivering cross-border collaboration to Japan, South Korea, and other overseas manufacturing customers among the company's ~240 customers, any cross-border data interaction or technical debugging must use dedicated isolated channels. Project teams are strictly prohibited from independently determining or promising the legal basis for processing personal information, cross-border transfer filing pathways, or statutory regulatory requirements. Specific determinations are governed by the latest official guidance from the Security & Compliance Department. [Pending HR/Legal confirmation]

---

### 6. Out of Scope / Related Policies

For adjacent business and operational security specifications, refer to other dedicated policies in the knowledge base:
- Account taxonomy and access request, routing, and approval details across systems: *Enterprise Unified Account Lifecycle and Access Request Guide*.
- Technical invocation rules, token quotas, and API key rotation for the internal LLM gateway: *Internal Enterprise LLM Gateway (abc-gateway) Usage Guide*.
- LLM compliance redlines and IDE plugin requirements in daily R&D coding: *R&D Code and Public AI Tool Compliance Redlines*.
- Physical network isolation across R&D environments and database backflow prevention: *R&D Runtime Environment Management and Data Backflow Prevention Policy*.
- Corporate intellectual property, trade secret protection, and legal enforceability of NDAs: *Trade Secret Protection and Confidentiality Code of Conduct*.

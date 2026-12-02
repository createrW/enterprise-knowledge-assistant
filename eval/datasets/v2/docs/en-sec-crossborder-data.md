> Document ID: ABCSEC-1004 (Simulated data, incorporated after reviewer review)

---
title: Cross-Border Business and Overseas Customer Data Compliance Interaction Guide
category: Security & Compliance
audience: Sales & Customer Success, Order/Inventory/Settlement/Data Domain Teams, Security & Compliance Department
owner: Security & Compliance Department
version: 1
status: draft
---

This document defines the domestic (Alibaba Cloud) custody and isolation requirements for customer order, material, and settlement data when `abc co,ltd` delivers public cloud or on-premises solutions to manufacturing customers in Japan, South Korea, and other overseas regions, as well as dedicated channel specifications for cross-border technical support and remote debugging, and the mandatory Data Protection Officer (DPO) preliminary compliance review workflow for cross-border business. This document does not cover legal interpretations of domestic or foreign cross-border data statutes, regulatory filing headcount thresholds, or legal contract clause determinations. All personnel in Sales & Customer Success (151 staff), Order/Inventory/Settlement domain teams, Data Team engineers, and Security & Compliance Department reviewers must strictly follow this guide.

---

### 1. Domestic (Alibaba Cloud) Custody Baseline for Japan, Korea, and Overseas Customer Data

The company currently serves approximately 240 customers, including a small number of manufacturing customers in Japan and South Korea. For cross-border data assets under public cloud and hybrid integration models, the company enforces the principle of **"Physical Domestic Centralized Control, Logical Strict Multi-Tenant Isolation"**.

```
[Japan/Korea Manufacturing Customer Public Cloud Traffic]
             │
             ▼ (TLS 1.3 encrypted transit ➔ Perimeter WAF Gateway)
[Alibaba Cloud Mainland China Dual-Region ACK Clusters (Shanghai / Zhangjiakou)]
             │
             ├──> Dedicated cross-border isolated namespace (prod-intl-*)
             ├──> PostgreSQL 15 dedicated Schema / strict tenant_id isolation (TDE encrypted)
             └──> Domestic dedicated OSS bucket (independent SSE-KMS key; cross-border auto-replication strictly prohibited)
```

#### 1. Storage and Domain Isolation Technical Requirements

| Management Dimension | Domestic Alibaba Cloud Custody Mandatory Standard | Prohibited Redlines |
| :--- | :--- | :--- |
| **Cloud Region & Storage Location** | Public cloud SaaS business data for Japan and Korea customers is uniformly hosted in **Alibaba Cloud Shanghai and Zhangjiakou domestic regions**, and by default does not replicate across unapproved overseas cloud nodes for multi-region disaster recovery. | R&D or SREs are strictly prohibited from creating overseas cloud mirrors or enabling cross-border OSS auto-sync without compliance approval. |
| **Data Encryption & Classification** | Overseas customers' purchase order details, bills of materials (BOM), quotes, and settlement bank accounts are encrypted and stored as **L3/L4** data per the *Enterprise Four-Tier Data Classification and Handling Matrix* (PG TDE + AES-256-GCM for sensitive fields). | Exporting unsanitized Japan/Korea customer business tables for domestic general algorithm model (Data Team) training or testing is strictly prohibited. |
| **On-Premises Customer Physical Isolation** | For on-premises deployments hosted in overseas customers' own data centers in Japan or South Korea, all raw production data remains locally on the customer's local servers. | **Domestic R&D or after-sales engineers are strictly prohibited from pulling an overseas customer's production database dump back to domestic development or test environments to reproduce defects**. |

#### 2. Positive vs. Negative Examples
- **Positive Example**: When a Japanese customer encounters a minor display discrepancy in reconciliation amounts in the public cloud environment, a domestic R&D engineer inspects the sanitized execution path online via the Alibaba Cloud Shanghai controlled ops bastion host, and uses the Quality Engineering Team's synthetic manufacturing data scripts to reproduce and fix the issue in the domestic test environment.
- **Negative Example**: To help the Chengdu Data Team build multilingual Japan/Korea analytics reports, a Customer Success Manager logs directly into the Shanghai production environment, exports 3 months of raw orders and contact details for a Japanese customer to Excel, and sends it directly to a Data Team engineer via Feishu or email.
  *Consequence of Violation: Severely breaches data classification and cross-border data minimization principles, and creates unapproved data proliferation risk.*

---

### 2. "DPO Preliminary Compliance Review" SOP for Cross-Border Integration Requests

For any of the following business scenarios involving Japan, South Korea, or newly onboarded overseas customers, project teams **must not self-assess and approve**—they must file with the Security & Compliance Department's Data Protection Officer (DPO) for preliminary compliance review prior to technical project kickoff or contract sign-off.

```
[Initiator: Sales / Customer Success or Domain R&D Project Lead]
        │ (Submit "Cross-Border Business Data Compliance Filing" in Feishu, detailing data fields & flows)
        ▼
[Domain Tech Lead Initial Check] ──(Verify technical architecture & minimum necessary data collection; SLA: 4 business hours)
        │
        ▼
[Security & Compliance Dept - Data Protection Officer (DPO) Preliminary Review] ──(Assess outbound/inbound data risk; SLA: 2 business days)
        │
        ├── Standard technical isolation viable ──> [Issue "Compliance Access Approval"], specifying masking & channel controls
        │
        └── Triggers statutory cross-border assessment ──> [Refer to external legal counsel for dedicated compliance pathway]
```

#### Four Mandatory Triggers for DPO Preliminary Compliance Review
1. **Cross-Border System Integration**: An overseas customer requests automated bidirectional order or settlement data sync between our domestic public cloud SaaS and their local ERP/WMS systems in Japan or South Korea;
2. **Cross-Border Ops & Log Transfer**: Log samples, failure stack traces, or configuration files must be exported from an overseas customer site and transmitted back to China for analysis;
3. **Cross-Border Algorithm & BI Mining**: The Data Team plans to extract business features from overseas tenants for statistical model training or cross-border executive analytics dashboards;
4. **New Overseas Third-Party Partners**: Introducing overseas third-party logistics tracking, e-signature, or translation API services.

---

### 3. Dedicated Isolated Channel Standards for Cross-Border Tech Support and Remote Debugging

When an overseas on-premises customer experiences an urgent on-site system issue, or a cross-border public cloud tenant requires deep remote troubleshooting by the R&D Center, teams must strictly use controlled isolated channels.

#### 1. Mandatory Remote Debugging Operational Standards

| Control Element | Mandatory Standard | Consequence of Violation |
| :--- | :--- | :--- |
| **Dedicated Access Channel** | Access is permitted solely via the **enterprise cross-border audited Bastion Host** maintained by the Platform Team or an isolated dedicated VPN formally authorized by the customer; **installing or using personal TeamViewer, Sunlogin, AnyDesk, or other public remote-control software to directly connect to customer production hosts is strictly prohibited**. | Upon detection of unapproved remote-control connections by security probes, the employee's corporate accounts are immediately locked and a formal investigation is opened. |
| **Audit Trail & Screen Recording** | All cross-border remote operations, read-only database queries, and configuration troubleshooting performed via the dedicated bastion host must enforce **100% terminal command auditing and full-session screen recording**, with audit logs retained in domestic cold storage for at least 180 days. | Disabling or obstructing recording probes is prohibited; doing so triggers automatic forced disconnection. |
| **No Local Disk Persistence** | During debugging sessions, the bastion host **forcibly disables bidirectional clipboard copy and local file drag-out**. Downloading raw overseas production logs or table data to domestic employees' personal laptops is strictly prohibited. | Prevents overseas customer core commercial or personal privacy data from being retained on domestic endpoints without compliance review. |
| **On-Site Witness & Authorization** | Before executing mutating operations in an on-premises customer environment (such as running patch scripts or restarting services), written ticket authorization from the customer's system administrator must be obtained, and the Customer Success Manager or customer IT must witness online via video. | Unauthorized changes to overseas on-premises production configurations are strictly prohibited. |

#### 2. Special Approval Flow for Sanitized Cross-Border Debug Log Return
If local customer system error logs truly must be sent back to domestic R&D for analysis:
1. Within the customer's isolated environment, the on-site/remote support engineer runs the standard sanitization script to completely strip all customer company names, contact names, mobile numbers, emails, bank accounts, and material unit prices;
2. Retain only the pure application exception stack trace (Java/Go Exception Stacktrace) and `trace_id`;
3. Transfer through the Platform Team / Security & Compliance audited staging zone for verification that no sensitive fields remain before sharing in the domestic R&D collaboration channel.

---

### 4. Legal Boundary Statement on Personal Information and Cross-Border Transfers

Cross-border business delivery closely intersects with domestic and foreign data privacy and cross-border data transfer regulations. For the following matters involving legal applicability determinations and external regulatory compliance obligations, no engineer, product manager, or sales representative is permitted to make independent determinations or legal commitments to customers:
1. **Legal bases for processing personal information**, validity of consent/notice text, and data subject rights response obligations for overseas natural persons (including customer system operators, procurement contacts, and supplier representatives in Japan/Korea);
2. **Statutory cross-border data transfer compliance pathways** (such as applicable thresholds and filing timelines for regulatory security assessments, standard contract filings, or protection certifications) triggered when business data moves from overseas into mainland China or syncs from domestic Alibaba Cloud environments to overseas systems (e.g., Japan/Korea customer headquarters);
3. Contractual clauses regarding data localization requirements and cross-border compliance breach liability in international commercial service agreements.

All determinations regarding domestic/foreign laws, regulations, and statutory cross-border compliance pathways are governed exclusively by the latest official guidance issued by the Security & Compliance Department, the Data Protection Officer, and external legal counsel. [Pending HR/Legal confirmation]

---

### 5. Violation Blocking and Emergency Escalation Channels

- **Unreported cross-border data sync or unauthorized remote-control connections discovered**: The discoverer must report within **15 minutes** to the Security & Compliance Department 24/7 Incident Response Team (Feishu direct ping: `@sec-incident-response`, internal ext. `8009`). The response team is authorized to immediately sever network routes and revoke relevant credentials.
- **Cross-border compliance pre-review and filings**: Security & Compliance Department Data Protection Officer (Feishu direct ping: `@dpo-office (DPO)`).
- **Cross-border bastion host access requests and network isolation setup**: Platform Team Infrastructure Group (Feishu group: `[Platform] Network & Infra Support`).

---

### 6. Out of Scope / Related Policies

For adjacent data security, external integration, and delivery management procedures, refer to:
- Company four-tier data definitions, general encryption, and production masking rules: *Enterprise Four-Tier Data Classification and Handling Matrix*.
- API authentication, IP allowlisting, and SDK review for external ERP/WMS/TMS integrations: *Third-Party System Integration and Supply Chain Partner Security Assessment Policy*.
- Physical isolation across four R&D environments and prohibition on production data backflow: *R&D Runtime Environment Management and Data Backflow Prevention Policy*.
- On-premises offline package delivery and public cloud mainline maintenance for ~240 customers: *Manufacturing Supply Chain SaaS On-Premises and Public Cloud Dual-Delivery Release Management Policy*.
- Scope definition of core company trade secrets and confidentiality conduct rules: *Trade Secret Protection and Confidentiality Code of Conduct*.

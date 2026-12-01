> Document ID: ABCRND-1012 (Simulated data, incorporated after reviewer sign-off)

---
title: Production Business Defect and Customer Ticket Escalation Mechanism
category: Business Delivery
audience: Sales & Customer Success Department, Domain R&D Teams, Quality Engineering Team, Platform Team
owner: R&D Center (Quality Engineering Team)
version: 1
status: draft
---

This document defines the standardized Jira ticket template and required elements, three-tier severity response SLAs, emergency Hotfix repair channel upon Tech Lead confirmation, and customer on-site log extraction and masking red lines for `abc co,ltd`'s Sales & Customer Success Department (151 staff) when escalating production issues reported by ~240 manufacturing customers to the R&D Center. This document does not cover SRE emergency command for pure cloud infrastructure hardware/network outages (see *Production Incident On-Call, Response, and Postmortem Management Standard*), nor does it cover commercial contract liquidated damages clauses. All Sales & Customer Success staff, business domain R&D engineers, Tech Leads, and Quality Engineering Team members must strictly enforce this mechanism.

---

### 1. Ticket Collaboration Workflow and the "No Direct-Message Bug Drops" Principle

To eliminate finger-pointing between support and engineering in WeChat groups and prevent critical bugs from slipping through the cracks, production customer business defects follow a unified workflow: **"Tier-1 Triage & Scoping, Tier-2 Standardized Jira Filing, Tier-3 R&D SLA Closure."**

```
[Manufacturing Customer Reports Issue]
       │
       ▼ (≤ 20 minutes)
[Sales / Customer Success Tier-1 Triage] ──(Rules out user error, permission config, or customer local network issue)
       │
       ├── Suspected System Defect ──> [File "Production Customer Ticket" in Jira with Full Repro Details]
       │                                          │
       │                                          ▼ (Routed by Severity)
       │        ┌─────────────────────────────────┴─────────────────────────────────┐
       │        ▼ (Blocker)                                                         ▼ (Critical / Major)
       │  [Create Feishu Sync Group + Tech Lead Scopes in 30 min]          [Schedule in Normal / Next-Day Window]
       │        │
       │        ▼
       │  [Activate Emergency Hotfix Dual-Sign-Off Channel]
```

- **[Mandatory] Verbal / Direct-Message Ticket Drops Prohibited**: Any production defect requiring R&D investigation **must first have a Jira ticket created with a ticket ID**. Sales or Customer Success staff are strictly prohibited from DMing an engineer in Feishu or WeChat with "The customer needs this urgently, please take a quick look."
- **[Mandatory] External Group Communication Discipline**: When a defect arises in an external WeChat/Feishu group with customers present, Tier-1 support calms the customer and syncs the issue back to internal Jira and internal collaboration groups; **R&D and Support are strictly prohibited from arguing, shifting blame, or pasting internal code and error stack traces in customer-facing groups**.

---

### 2. Standardized Jira Production Ticket Template and Required Fields

When submitting a production defect ticket, Sales & Customer Success must complete all 5 core elements below; **on-call R&D engineers have the right to reject and return severely incomplete tickets within 15 minutes for supplementation**.

| Mandatory Field | Filing Standard & Requirements | Compliant Example | Rejected Anti-Pattern |
| :--- | :--- | :--- | :--- |
| **1. Customer & Deployment Env** | Masked customer code (internal shorthand permitted outside external groups), deployment model (Public Cloud / On-Premises), and **exact software version**. | `CUST-042 (East China Auto Parts)`<br>Deployment: On-Premises `v2.13.4` | "Customer on-site env" (unclear which customer or which version is running) |
| **2. Owning Business Domain** | Explicitly select: Order Collaboration (`ORD`) / Inventory Visibility (`INV`) / Reconciliation & Settlement (`STL`) / Data Warehouse & BI (`DATA`). | `[STL] Reconciliation & Settlement Domain` | Uncategorized broadcast to everyone |
| **3. Timestamp & Navigation Path** | Exact time of failure (to the minute), frontend menu navigation path, and key document parameters passed. | `2026-11-30 14:22`<br>Path: Settlement Mgmt ➔ Monthly Bill Generation ➔ Select Supplier & Click "Reconcile" | "The customer just clicked submit and it broke" |
| **4. Blast Radius & Repro Rate** | Specify whether 1 or multiple customers are affected, whether it is 100% reproducible, and the volume of blocked documents. | 100% reproducible; currently blocking 300 raw material inbound reconciliations today at this plant | "Very severe, huge impact" (no factual quantification) |
| **5. Evidence & TraceID** | HTTP response JSON body and `trace_id` captured via browser DevTools (F12), or a full-screen redacted screenshot of the error page. | Attached response: `{"code":"STL-30105", "trace_id":"8a3f..."}` | Sending a blurry smartphone photo of part of a monitor where neither URL nor error text is legible |

---

### 3. Defect Severity Classification and Domain Response SLA Matrix

Once created in Jira, tickets are classified into three severity levels based on actual operational blockage to manufacturing customers, and each business domain (Order/Inventory/Settlement/Data) assigns on-call engineers to meet the response SLAs.

| Severity Level | Manufacturing Business Impact Criteria | R&D First Response SLA (Claim & Scope) | Temporary Mitigation / Workaround SLA | Root Fix & Release Path |
| :--- | :--- | :--- | :--- | :--- |
| **Blocker** | • Halts customer factory lines waiting for materials, blocks PO issuance, or stops warehouse barcode inbound/outbound;<br>• Mis-calculates settlement reconciliation totals or mis-routes funds;<br>• Widespread blank/error screens on core pages across public cloud tenants. | **$\le 15$ minutes**<br>(Simultaneously spin up Feishu group and phone-page on-call engineer & Tech Lead) | **$\le 2$ hours** to provide temporary degradation workaround or execute mitigation rollback | Immediately activates **Hotfix Emergency Repair Fast-Track**, without waiting for routine release windows. |
| **Critical** | • Single key feature fails (e.g., batch Excel export times out, custom report filter returns empty), but customer can sustain production via a **clear alternative workaround** such as single-item ops or manual export. | **$\le 1$ business hour** | **$\le 4$ business hours** to deliver clear temporary workaround instructions | Fix merged within **$\le 24$ hours**, released in the next business-day window (10:00–16:00) or packaged as an on-premises patch. |
| **Major / Normal** | • Non-core UI blemishes, minor list sorting glitches, UI typos, or unclear prompts;<br>• Does not impact execution of any core business workflow or data accuracy. | **$\le 4$ business hours** | No emergency workaround needed | Prioritized by Product Manager and scheduled into the next regular bi-weekly agile sprint. |

---

### 4. Tech Lead Confirmation and Emergency Hotfix Fast-Track SOP

When a ticket is classified as **Blocker** and cannot be temporarily bypassed via configuration tweaks or data scripts, the Hotfix Green Channel is activated immediately.

```
[Tier-1 Files Blocker Ticket] ──> [Owning Domain Tech Lead Verifies Code-Level Urgent Bug within 30 min]
                                                      │
                                                      ▼ (Issues Hotfix Authorization)
[Engineer Branches hotfix/<jira-id>-<desc> from main] ──> [Fix Code + Write Core Verification Unit Tests (≤ 1h)]
                                                      │
                                                      ▼
[QE Team Opens Hotfix Gate Fast-Track] ──> Core Smoke Tests 100% Pass (≤ 15 min)
                                                      │
                                                      ▼
[Domain Tech Lead + On-Call SRE Dual Sign-Off] ──> Public Cloud Rolling Update / Package On-Prem Patch
                                                      │
                                                      ▼ (After Production Verification & Recovery)
[Mandatory Wrap-Up] ──> Within 24h, back-merge hotfix/* into develop / staging and complete full regression suite
```

- **[Mandatory] Tech Lead Gatekeeping Authority**: Engineers are strictly prohibited from disguising ordinary features or minor enhancements as `Hotfix` releases—even under customer pressure—to bypass standard QA gates without Domain Tech Lead approval.
- **[Mandatory] On-Premises Patch Verification**: Hotfix patches for on-premises customers must pass QE verification in a sandbox mirror matching the corresponding `N-2` baseline version before packaging, and on-site upgrades must strictly run a `pg_dump` cold backup per the *Manufacturing Supply Chain SaaS On-Premises and Public Cloud Dual-Delivery Release Management Standard*.

---

### 5. Customer On-Site Log Extraction and Masking Red Lines

When assisting customers with troubleshooting tricky defects on premises or in public cloud, data security compliance boundaries must be strictly upheld.

#### 1. Strictly Prohibited Actions
- **[Mandatory] Unauthorized Full Customer DB Dumps Prohibited**: No matter how urgent on-site troubleshooting is, **Customer Success engineers and deployed R&D staff are strictly prohibited from bringing full customer on-premises PostgreSQL backups (`pg_dump`), full production Redis snapshots, or unmasked customer order/supplier quote Excel sheets back inside the company or loading them onto personal dev laptops or company test environments**.

#### 2. Compliant Extraction and Masking Procedure
1. **Minimal Time-Window Log Extraction**: Extract only container application error logs (JSON format) and slow-query execution plans (`EXPLAIN` text without plaintext data values) within **$\pm 10$ minutes** around the failure;
2. **Mandatory Masking Script Execution**: Run the Platform Team's standard masking script inside the customer environment to automatically scrub contact names, phone numbers, full enterprise names, bank accounts, and material unit prices;
3. **Extreme Sample Exception Approval**: If rare underlying data corruption requires extracting up to 50 characteristic business samples for root-cause reproduction, an application must be submitted in Feishu per the *Enterprise Four-Tier Data Classification and Handling Matrix* and approved by the Security & Compliance **Data Protection Officer (DPO)**, with retention strictly capped at 14 days.

---

### 6. Escalation Arbitration Channels and Contractual Boundaries

1. **Mandatory SLA Breach Escalation Path**:
   - Ticket unclaimed by R&D more than **15 minutes** past its severity response SLA: Customer Success Manager directly `@`s the owning domain's **Tech Lead** in the Feishu ticket group;
   - Blocker ticket lacking a clear fix path after **2 hours** or involving cross-domain finger-pointing: Immediately escalate to a three-party online triage call with the **QE Team Lead, R&D Center Head, and Customer Success Head** (decision within 15 minutes).
2. **Contractual Liability Legal Boundary**:
   If a major production defect causes actual financial loss on the customer side and leads to claims for contractual liquidated damages, SLA credits, or compensation disputes, Sales & Customer Success must never verbally or in writing agree to compensation terms on their own. Specific terms are governed by the latest issuances from the Security & Compliance Department, Sales & Customer Success contract legal counsel, and external legal advisors. [Pending HR / Legal Confirmation]

---

### 7. Out of Scope for This Document

For adjacent collaboration workflows, release controls, and dual-delivery standards, see:
- Jira requirement hierarchy, Feishu group naming rules, and daily messaging etiquette: *Feishu and Jira Agile Project Collaboration Guide*.
- SRE Incident Commander mechanisms and blameless postmortems during widespread infrastructure outages: *Production Incident On-Call, Response, and Postmortem Management Standard*.
- Routine production release windows, dual-sign-off approvals, and rollback procedures: *Production Release and Change Management Standard Operating Procedure (SOP)*.
- On-premises offline artifact packaging, N-2 compatibility matrix, and on-site upgrade backups: *Manufacturing Supply Chain SaaS On-Premises and Public Cloud Dual-Delivery Release Management Standard*.
- Production sensitive field masking matrix and dedicated controls for overseas Japan/South Korea remote debugging: *Enterprise Four-Tier Data Classification and Handling Matrix* and *Cross-Border Business and Overseas Customer Data Compliance Interaction Guide*.

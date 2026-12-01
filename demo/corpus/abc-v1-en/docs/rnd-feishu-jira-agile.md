> Document ID: ABCRND-1016 (Simulated data, incorporated after reviewer sign-off)

---
title: Feishu and Jira Agile Project Collaboration Guide
category: Collaboration
audience: All Employees, Product Department, R&D Center, Sales & Customer Success Department
owner: Product Department
version: 1
status: draft
---

This document specifies the standards at `abc co,ltd` for using Jira to break down requirements and track defect lifecycles in daily product R&D and business delivery, Feishu daily group naming conventions, anti-noise communication etiquette and `@All` usage discipline, and processing SLAs in the Feishu Approval Center for production releases, permissions, and HR workflows. This document does not cover functional product design specifications for specific business modules, nor does it cover meeting organization and minutes capture rules (see *Company Regular Meeting Operations and Effective Meeting Discipline*). All 380 employees (especially the 19 Product Department staff, 164 R&D Center staff, and Sales & Customer Success ticket coordinators) must strictly follow this guide.

---

### 1. Jira Requirement Breakdown and Defect Lifecycle Workflow

The company enforces the principle of **"No Scheduling Without a Jira ID; No Development Without a Jira Link."** Business stakeholders are strictly prohibited from verbally inserting ad-hoc requests in Feishu group chats asking engineers to directly modify production or development branch code.

#### 1. Business Domain Project Keys and Three-Tier Requirement Breakdown Standard
- **Domain Jira Project Prefix Mapping**: `ORD` (Order Domain), `INV` (Inventory Domain), `STL` (Settlement Domain), `DATA` (Data Team), `PLT` (Platform Team), `QE` (Quality Engineering Team), `SEC` (Security & Compliance).
- **Three-Tier Breakdown Standard**:

| Jira Issue Type | Hierarchy & Granularity | Breakdown & Maintenance Owner | Mandatory Fields |
| :--- | :--- | :--- | :--- |
| **Epic** | Cross-sprint, quarterly major business modules or architectural initiatives (e.g., "Support Multi-Currency Settlement for Japan & Korea"). | Product Manager / Domain Tech Lead | Business objective (linked to OKR), target delivery quarter, impacted domains. |
| **Story** | A functional unit independently deliverable and verifiable within a single agile sprint (2 weeks). | Product Manager | Clear "As a... I want... So that..." description, **verifiable Acceptance Criteria (AC)**, and **Figma design link**. |
| **Task / Sub-task** | Atomic work items broken down to individual frontend, backend, or QA engineers. | R&D / QA Engineer | Corresponding frontend, backend, or QA module; **estimated effort per Task must not exceed 16 hours (2 person-days)**; larger tasks must be split further. |

#### 2. Defect (Bug) Lifecycle State Machine
```
[Open (New / Unassigned)] ──> [In Progress (Engineer Investigating & Fixing)]
                                         │
                                         ▼ (MR merged to test branch with linked ticket ID)
                       [Resolved / Ready for Test (Pending QA Verification)]
                                         │
               ┌─────────────────────────┴─────────────────────────┐
               ▼ (Verification Passed)                             ▼ (Failed / Reproduced)
       [Closed (Closed)]                                   [Reopened (Returned)] ──> Back to In Progress
```
- **Four Mandatory Elements for Bug Submission**: Every bug submission must include: **① Trigger environment (Dev/Test/Staging/Prod)**, **② Exact reproduction steps**, **③ Expected result vs. actual error behavior**, and **④ Masked `trace_id` / Loki logs or error screenshots**. QA or R&D has the right to reject incomplete bug reports immediately for supplementation.

---

### 2. Feishu Group Naming Conventions and Lifecycle Management

To prevent chat group sprawl, all newly created work groups must follow unified category naming prefixes and be cleaned up promptly after tasks conclude.

| Group Category Prefix | Standard Naming Example | Applicable Scenario | Lifecycle & Cleanup Policy |
| :--- | :--- | :--- | :--- |
| **`[Project]`** | `[Project] Q4 Enterprise On-Prem Delivery Integration` | Cross-departmental temporary task forces or major release coordination | Archived or disbanded by the group owner after the project runs smoothly in production for **7 calendar days**. |
| **`[Domain]`** / **`[Platform]`** | `[Domain] Order Domain Tech Discussion`<br>`[Platform] GitLab Infrastructure Support` | Standing long-term organizational domain or infrastructure Q&A support groups | Retained permanently with the org structure; departing/transferring employees are automatically removed. |
| **`[Incident-Severity]`** | `[Incident-P0] 20261130-Order Domain Timeout` | Emergency response for production P0/P1 incidents or S1/S2 security events | Switched to read-only archive after incident mitigation and entry of blameless postmortem Action Items. |
| **`[Notice]`** | `[Notice] Company-Wide Important Announcements` | HR administrative policies, R&D security notices, holiday code-freeze broadcasts | **Whole-group mute enabled**; only admins may post to prevent chatter from burying critical notices. |
| **`[Customer]`** | `[Customer] XX Precision Mfg - Delivery Collaboration` | External Feishu groups including external manufacturing customers | Restricted to the Customer Success Manager and designated technical contacts; **sending internal code or L3/L4 sensitive info in external groups is strictly prohibited**. |

---

### 3. Effective Communication Discipline (Anti-Noise Principles)

All employees must follow the communication discipline of "asynchronous efficiency and respecting others' focus time" in daily Feishu IM collaboration.

#### 1. Communication Do's and Don'ts

| Communication Dimension | Compliant Practice (Recommended) | Non-Compliant Practice (Prohibited) |
| :--- | :--- | :--- |
| **No "Are You There?" Openers** | **State the full context upfront in one message**:<br>"`@Zhang` Sorry to bother you—the settlement bill list endpoint `/api/v1/settlement/bills` is returning 500, TraceID `4bf9...`, error screenshot below. QA will be blocked if not resolved by 16:00 today. Could you take a look?" | Sending "Hi, are you there?" or "Busy?", waiting 20 minutes for "Yes, what's up?", and only then slowly typing the problem context. |
| **`@All` Usage Discipline** | **Targeted Mentions**: Only `@` the 1–2 specific owners involved; `@All` may be used only by group owners/commanders for company-wide policy notices, P0/P1 outage broadcasts, or site-wide network/power outages. | Using `@All` in a 100-person project group just to ask one frontend engineer for a test account. |
| **Threaded Replies & Anti-Scroll** | Use Feishu "Reply in Thread" to discuss specific messages without interrupting parallel discussions. | Ten people interleaving 3 unrelated bugs in the main channel so newly joined colleagues cannot follow any context. |
| **Urgent ("Buzz/Call") Privilege Limits** | Feishu "Urgent (Phone/SMS alert)" is **restricted exclusively to P0/P1 production firefighting, security emergencies, and release-window blocker confirmations**. | Bombarding someone with phone-alert Urgent pings because they didn't reply within 5 minutes on a routine requirement or minor UI tweak. |

#### 2. Read-Acknowledgement and Lightweight Feedback Etiquette
- During core collaboration hours (09:30–12:00, 13:30–18:30), messages that explicitly `@` you and require a decision or scheduling must receive a clear response within **30 minutes** (even if just "Investigating now, will provide an answer by 17:00 today").
- For purely informational broadcast notices, prefer Feishu emoji reactions (such as "👍" or "👌") to acknowledge receipt rather than flooding the channel with dozens of "Noted/Received" replies.

---

### 4. Core Workflow SLAs in the Feishu Approval Center

Core company operational workflows are centralized in the "Feishu Approval Center" (with certain HR leave workflows synced to the Beisen attendance system). Approval owners must meet the following response SLAs to prevent approval bottlenecks from stalling delivery.

| Approval Category | Key Approval Chain Nodes | Hard Processing SLA | Vacation / Timeout Handling |
| :--- | :--- | :--- | :--- |
| **Production Release & Change Dual Sign-Off** | Domain Tech Lead ➔ Platform Team On-Call SRE | • Tech Lead: **$\le 2$ hours**<br>• On-Call SRE: **$\le 1$ hour** | Must be submitted ahead of the business-day 10:00–16:00 release window; if overdue, `@On-Call SRE` directly in the group. |
| **Production Incident / P0 Emergency Release** | Domain Tech Lead + Platform Team Lead / CTO | **$\le 15$ minutes** (phone-awakened co-sign) | Follows the emergency incident fast track; records backfilled within 4 hours afterward. |
| **IT & System Access Request** | Direct Manager ➔ Resource Owner ➔ (High Privilege) Security & Compliance | • Manager: **$\le 4$ business hours**<br>• Owner / Security co-sign: **$\le 8$ business hours** (standard E2E: 2 business days) | Mark "Urgent" for live production firefighting for **$\le 2$ hours** end-to-end delivery. |
| **Remote Work (WFH) Filing** | Direct Manager | **$\le 4$ business hours** | Automatically routes to the next-level department head if the approver is on leave. |
| **Leave / Missed Punch / Overtime** | Handover Peer ➔ Direct Manager ➔ (Extended Leave) Dept Head | • Handover Peer: **$\le 4$ business hours**<br>• Manager: **$\le 24$ hours** | System automatically sends a Feishu reminder card after 24 hours. |

- **[Mandatory] Out-of-Office Delegate Mechanism**: Any manager with approval authority (Team Lead and above) planning leave or business travel exceeding **1 business day** must configure a peer or senior-level "Authorized Delegate" in both the Feishu Approval Center and Beisen prior to departure. Allowing personal leave to stall releases, onboarding/offboarding, or access tickets is strictly prohibited.

---

### 5. Exception Handling and Tool Support Channels

- **Jira Project Configuration, Permission Issues, Workflow Field Adjustments**: Contact the Product Department Jira Admin (Feishu direct: `@product-jira-support`).
- **Feishu Approval Flow Errors, Group Bot Webhook Failures, External Group Provisioning**: Contact the IT Support Service Desk (`[IT] Office Systems Support` Feishu group, internal ext.: `8001`).

---

### 6. Out of Scope for This Document

For adjacent cross-site R&D collaboration, customer defect escalation, and meeting/documentation standards, see:
- Division of responsibilities between Shanghai HQ and Chengdu R&D Center, golden cross-site meeting windows, and QA handoffs: *Shanghai–Chengdu Cross-Site R&D Collaboration Agreement*.
- Sales & Customer Success submission of live customer production defects to Jira and R&D escalation SLAs: *Production Business Defect and Customer Ticket Escalation Mechanism*.
- Feishu knowledge base folder hierarchy, technical design templates, and stale document retirement: *Internal Technical and Business Documentation Authoring, Knowledge Capture, and Archiving Standard*.
- Mandatory meeting agenda rules ("No Agenda, No Meeting") and action item tracking: *Company Regular Meeting Operations and Effective Meeting Discipline*.
- Quality Engineering Team QA submission quality gates and Jira severity blocking rules: *Test Platform and Release Quality Gate Management Standard*.

> Document ID: ABCSEC-1003 (Simulated data, incorporated after reviewer review)

---
title: Trade Secret Protection and Confidentiality Code of Conduct
category: Security & Compliance
audience: All Employees, Security & Compliance Department
owner: Security & Compliance Department
version: 1
status: draft
---

This document defines the scope of `abc co,ltd`'s trade secrets, prohibitions on unauthorized transmission channels, physical anti-leakage standards across the Shanghai and Chengdu offices, and emergency reporting procedures for suspected leaks. This document does not cover technical encryption parameter configurations for four-tier data in storage or databases, nor does it interpret the legal enforceability of confidentiality agreements or intellectual property ownership clauses. All 380 active employees (including contractors, interns, and advisors) and Security & Compliance Department reviewers must strictly comply with this code of conduct.

---

### 1. Scope Definition of Core Company Trade Secrets

In alignment with the *Enterprise Four-Tier Data Classification and Handling Matrix*, the company's **"Restricted (L3)"** and **"Confidential (L4)"** core assets constitute protected corporate trade secrets and must not be disclosed externally in any form without authorization.

| Asset Category | Core Trade Secret Details | Primary Protected Departments | Corresponding Security Tier |
| :--- | :--- | :--- | :--- |
| **Core Tech & Algorithms** | All repository source code in self-hosted GitLab (`git.abc-internal.com`), inventory forecasting algorithm models, system design diagrams (Figma), on-premises offline image bundles, and core architecture specs. | R&D Center (164), Product Department | L3 / L4 (Restricted / Confidential) |
| **Customer & Commercial Lists** | Directory of ~240 domestic and Japan/Korea manufacturing customers, contact details, purchase order details, tiered supplier floor prices, rebate discount rates, and bidding floor-price documents. | Sales & Customer Success (151), Settlement Domain | L3 / L4 (Restricted / Confidential) |
| **Financial & Executive Info** | Unpublished financial audit statements, corporate fundraising/investment plans, executive decision minutes, Beisen HR compensation records, and unreleased core product roadmaps. | Finance Department, HR Department, Product Department | L4 (Confidential) |

---

### 2. File Transmission and External Communication Channel Prohibitions

All information flow must preserve a complete audit trail; transmitting work materials outside the company's controlled toolset is strictly prohibited.

#### 1. Authorized Transmission Channels and Prohibited Public Channels
- **[Mandatory]** **Exclusive Authorized Collaboration Tools**: Internal work file transfers, code reviews, and document collaboration are permitted solely through **Feishu**, self-hosted **GitLab**, **Jira**, **Figma**, and encrypted corporate email.
- **[Mandatory]** **Ban on Unauthorized Public Channels**: Uploading, storing, or forwarding any internal work files, customer lists, or system screenshots via personal WeChat, QQ, personal email (such as Gmail, QQ Mail, 163 Mail), personal public cloud drives (Baidu Netdisk, iCloud, personal Aliyun Drive), or external forums is strictly prohibited.
- **[Mandatory]** **Controlled External Sharing Principle**: When delivering commercial proposals, API docs, or other materials to customers or external partners, teams must use Feishu controlled external links (enabling "Disable Download & Copy," a **7-day expiration**, and an access password) or encrypted attachments via corporate email, with prior knowledge and approval from the department head.
- **[Mandatory]** **Ban on Public AI Transmission**: Inputting repository code or customer data into external commercial public LLMs is strictly prohibited (see *R&D Code and Public AI Tool Compliance Redlines*).

#### 2. Positive vs. Negative Examples

| Scenario | Compliant Positive Example (Best Practice) | Non-Compliant Negative Example (Bad Practice) |
| :--- | :--- | :--- |
| **Client Delivery Proposal** | A Customer Success Manager drafts the customer implementation plan in Feishu Cloud Docs, obtains regional lead approval, and sends the customer POC a password-protected, view-only (export-disabled) link valid for 7 days. | For convenience, a Customer Success Manager drags a PDF containing the customer's intranet topology and product price quote directly into a personal WeChat group. |
| **R&D Remote Overtime** | An R&D engineer connects to the corporate intranet VPN on a company-issued laptop and pulls branches from `git.abc-internal.com` to code. | An engineer zips company source code and sends it to their personal WeChat "File Transfer Assistant" to continue editing on a personal computer at home. |
| **Cross-Department Data Sync** | The Data Team publishes sanitized weekly manufacturing reports to an internal Feishu workspace restricted to Product Department and R&D Tech Leads only. | A sales rep exports an unsanitized raw Excel customer order list, uploads it to a personal cloud drive, and sends an unprotected share link to a third-party partner. |

---

### 3. Office Physical Security and Daily Confidentiality Standards

Shanghai Headquarters (Zhangjiang) and the Chengdu R&D Center enforce identical physical security standards across office premises.

#### 1. Visitor Reception and Zone Segregation Policy
- **Advance Registration**: External visitors (including customer visits, vendor meetings, and interview candidates) must be pre-registered by the host employee in Feishu "Visitor Registration" with purpose and duration.
- **Full Escort & Badging**: Upon arrival at reception, IT Support / Admin verifies identity and issues a temporary "Visitor Badge." **Visitors must be escorted by a company employee at all times inside office zones and are strictly prohibited from wandering alone in R&D seating areas, the Data Team zone, or core Product workspaces**.
- **Segregated Meeting Spaces**: Commercial negotiations and external discussions must be held in designated conference rooms within the public reception zone; bringing visitors into open core R&D seating zones to discuss sensitive technical details is prohibited.

#### 2. Clean Desk Policy and Screen Locking
- **Lock Screen When Away**: Employees leaving their desk for more than **3 minutes** must manually lock their screen (Windows: `Win + L`; macOS: `Ctrl + Cmd + Q`). Corporate-issued endpoints enforce a 5-minute idle auto-lock policy.
- **Paper Document Confidentiality & Shredding**: Before leaving at the end of the day, desks must be cleared of any printed materials above L2 classification, customer contracts, handwritten architecture notes, or sticky notes with passwords. Discarded confidential paper must be fed directly into designated office shredders—never thrown into ordinary trash bins.

#### 3. Conference Room Screen-Sharing and Whiteboard Erasure
- **Zero-Residue Whiteboards**: After sketching order state machines, database schemas, or customer commercial plans on a conference room whiteboard, **the last person leaving the room must completely erase the whiteboard**; leaving content overnight is prohibited.
- **Screen-Sharing Anti-Leakage**: Before connecting to conference room displays for cross-site calls or customer demos, enable Feishu "Do Not Disturb" mode and suppress desktop notification popups to prevent private messages or sensitive backend data from flashing on screen.
- **Printing & Watermarking Security**: Corporate laptops and internal Cloud Docs enforce invisible/digital screen watermarks containing employee ID and name; taking internal documents to external street print shops for printing or binding is strictly prohibited.

---

### 4. Suspected Leak Reporting and Emergency Response SOP

Whenever accidental misdelivery, device loss, or unauthorized external circulation of confidential company materials is discovered, emergency damage control must be initiated immediately.

```
[Suspected Leak / Misdelivered File / Lost Device Discovered]
                │
                ▼ (Report immediately within 15 minutes)
[Security & Compliance Dept - Incident Response Team (24/7)] ──> Trigger containment (within 30 min)
                │                                                 • Remote lock & wipe lost laptop
                │                                                 • Revoke Feishu external links & access Tokens
                │                                                 • Search & block internal account permissions
                ▼ (Within 24 hours)
[Issue "Trade Secret Incident Forensics Report"] ──> Submit to Head of Security & Compliance, HR & CTO
```

#### 1. Reporting SLA and Voluntary Self-Disclosure Leniency
- **Mandatory Reporting Deadline**: The involved party or witnessing colleague must contact the Security & Compliance Department via Feishu within **15 minutes** of discovering the anomaly.
- **Proactive Self-Reporting of Mistakes**: If an employee accidentally sends an internal file to an external WeChat group or wrong external email address, **proactively self-reporting to Security & Compliance within 15 minutes and fully cooperating to recall and delete the file** serves as a key mitigating factor for discretionary leniency or exemption from penalty. Deliberate concealment or attempts to cover up an incident privately will result in maximum disciplinary action upon discovery.

#### 2. Emergency Support and Whistleblowing Channels
- **24/7 Leak & Security Incident Response**: Feishu direct ping `@sec-incident-response (Sec-Ops)`, or dial internal ext. `8009`.
- **Data Compliance Consultation & Classification Rulings**: Feishu contact `@dpo-office (DPO)`.
- **Internal Violation Reporting**: Named or anonymous tips may be submitted to the Security & Compliance Department mailbox; whistleblower identities are protected under the highest confidentiality level.

---

### 5. Legal Boundaries of Confidentiality Agreements and Intellectual Property

For labor/HR and external commercial legal determinations related to this code, including but not limited to:
1. The specific **legal enforceability, scope of application, and breach liability boundaries** of the *Employee Confidentiality Agreement*, *Intellectual Property Assignment Agreement*, and *Non-Compete Agreement* signed by all employees upon onboarding and during employment;
2. **Statutory rules governing ownership of intellectual property** (service inventions, code, algorithm models, and business deliverables created during employment) and ongoing statutory post-termination confidentiality obligations;
3. Quantification of direct or indirect financial damages from trade secret leakage, grounds for employment termination, and judicial prosecution pathways.

This code of conduct makes no custom legal interpretations or numerical liability commitments regarding the legal provisions above. Specific determinations are governed exclusively by the latest official guidance from the Security & Compliance Department, Human Resources Department, and external legal counsel. [Pending HR/Legal confirmation]

---

### 6. Out of Scope / Related Policies

For adjacent data security, technical anti-leakage, and offboarding procedures, refer to:
- Company four-tier data definition matrix, encrypted transit, and production export masking: *Enterprise Four-Tier Data Classification and Handling Matrix*.
- Compliance boundaries for R&D engineers using internal `abc-gateway` vs. public AI while coding: *R&D Code and Public AI Tool Compliance Redlines*.
- Severity-tiered handling and forensic tracing SOP for external attacks and data breaches: *24/7 Security Incident Classification, Emergency Response, and Handling SOP*.
- Corporate laptop full-disk encryption, software restrictions, and retirement data wiping: *Employee Corporate Endpoint Device Management and Security Baseline*.
- Employee offboarding work handover, hardware return, and account freeze/revocation: *Employee Offboarding Handover and Asset/Access Revocation Procedure*.

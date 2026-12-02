> Document ID: ABCHR-1002 (Simulated data, subject to reviewer approval before inclusion)

---
title: Employee Offboarding Handover and Asset/Access Revocation Procedures
category: HR & Administration
audience: Offboarding Employees, Direct Managers, IT Support Department, Human Resources Department, Finance Department
owner: Human Resources Department
version: 1
status: draft
---

This document specifies the initiation and approval workflow in the Beisen system for employee offboarding at abc co,ltd, the handover checklist for business and R&D assets, IT inspection standards for returned office hardware, and the coordinated mechanism for full account and permission revocation at 18:00 on the offboarding date. This document does not cover severance compensation calculation standards, applicability conditions for non-compete clauses, or statutory payout formulas for unused leave. Offboarding employees, managers at all levels, Human Resources, IT Support, Finance, and Platform Team SREs must strictly enforce these procedures.

---

### I. Offboarding Request Initiation and Internal Approval SOP

When an employee resigns or termination of employment is confirmed, all workflows are governed by events initiated and archived in the **Beisen HR System**.

```
[Employee Submits Resignation in Beisen] (or HR Initiates Offboarding Workflow)
            │
            ▼ (Within 24 hours)
[Direct Manager Approval] ──> Confirms Last Working Day (LWD) & Handover Recipient (Backup)
            │
            ▼ (Within 24 hours)
[Second-Level Department Head Approval]
            │
            ▼ (Within 2 business days)
[HRBP Engagement] ──> Schedules Exit Interview ➔ Approval Archived
            │
            ▼ (System Auto-Triggers Coordination)
[Generates 4-Party Offboarding Handover Checklist: Business Manager + IT Support + Finance + Platform/Security]
```

#### Process Nodes and Responsibility Matrix
- **Initiation Portal**: Beisen HR System ➔ "Employee Offboarding Request."
- **Approval SLAs**: Direct managers and second-level department heads must confirm the Last Working Day and handover recipient within **24 hours** of receiving the request; HRBP completes offboarding paperwork verification within **2 business days**.
- **Legal Boundary Clarification**: Statutory advance notice periods for voluntary resignation or mutual termination and legal prerequisites for various termination scenarios are not assigned specific day counts in this workflow. Specific standards are subject to the latest official releases from the Human Resources Department. [Pending HR/Legal Confirmation]

---

### II. Work Deliverables and Asset Handover Checklist

All handover actions must be confirmed item by item in the Feishu/Beisen handover form **by 17:00 on the employee's Last Working Day (LWD)**. The form only advances to Finance and HR sign-off after the handover recipient clicks "Confirm Receipt" and the direct manager verifies completion.

#### Role-Based Work Asset Handover Verification Table

| Business Unit | Mandatory Assets & Items to Transfer | Designated Recipient | Common Violations (Strictly Prohibited) |
| :--- | :--- | :--- | :--- |
| **R&D Center**<br>(Order / Inventory / Settlement / Data / QA / Platform) | 1. **GitLab Code**: Clean up or push unmerged branches (`feature/*`) on `git.abc-internal.com` to the recipient; transfer `Maintainer`/`Owner` permissions on owned repositories.<br>2. **Jira Tasks**: Bulk-reassign all `Open` / `In Progress` stories and bugs under one's name to the recipient.<br>3. **Docs & Artifacts**: Transfer ownership of Feishu docs, Figma designs, and technical architecture docs to the department public knowledge base or recipient.<br>4. **API Keys & Secrets**: Hand over `abc-gateway` service keys mounted in business systems to the Platform Team or Domain Tech Lead. | Same-team engineer designated by the Domain Tech Lead | **Violation**: Moving core architecture docs directly to personal trash and permanently deleting them before transferring Feishu doc ownership; or keeping uncommitted local branches without handover. |
| **Product Department** | 1. Complete handover of owned Figma prototype files, PRD version history, and customer requirement backlogs (Jira Epics).<br>2. Transition of ongoing cross-site Architecture Review Board (ARB) action items. | Product Manager designated by Product Department | **Violation**: Keeping design files in a private personal space without team collaboration edit access, leaving the team unable to open source files after departure. |
| **Sales & Customer Success** | 1. Full handover of assigned manufacturing customer contacts (domestic, Japanese, and Korean clients), follow-up notes, and open implementation tickets.<br>2. Formal transfer of group-owner role in external customer Feishu chat/collaboration groups to the incoming Customer Success Manager.<br>3. Handover of stamped paper contracts and original bidding documents to department admin and the legal archive room. | Recipient designated by Regional Sales / Customer Success Head | **Violation**: Using personal WeChat to communicate with core manufacturing clients without logging communication records in company systems, taking client relationships upon departure. |
| **Finance & Admin Related** | 1. Settlement of outstanding petty cash advances and unsubmitted expense receipts.<br>2. Return of borrowed physical company seals, contract seals, test prototype units, and confidential paper documents. | Finance Accounting Specialist / Admin Coordinator | **Violation**: Attempting to bypass sign-off and leave with unsettled business cash advances or unreturned borrowed equipment. |

---

### III. Office Endpoint Device Return and IT Inspection Standards

The IT Support Department (11 employees) is responsible for inventory collection, integrity inspection, and secure data wiping of offboarding employees' office hardware assets.

#### 1. Return Window and Methods
- **On-Site Staff (Shanghai Zhangjiang / Chengdu R&D Center)**: Must bring all issued equipment to the local IT Support Service Desk **by 17:30 on the Last Working Day** for in-person inspection and return sign-off.
- **Off-Site or Remote Staff**: Must ship the complete set of equipment via insured SF Express to their home office's IT asset warehouse **no later than 12:00 on the day following the Last Working Day**, and send the tracking number to IT Support for logging.

#### 2. Hardware Asset Recovery Inspection Standards Table

| Asset Category | Inspection Criteria | Pass Criteria | Damage & Exception Handling |
| :--- | :--- | :--- | :--- |
| **Corporate Laptop** | 1. Verify asset tag matches Beisen/IT asset registry;<br>2. Accessories: original power adapter and dongles complete;<br>3. Physical condition: screen uncracked, no liquid damage or severe deformation to keyboard/motherboard;<br>4. Hardware integrity: no unauthorized replacement of RAM or SSD. | Normal appearance, powers on and boots properly, and full-disk encryption recovery key verified. | For severe user-inflicted damage, missing accessories, or lost device, IT Support issues a damage assessment based on residual asset value and transfers it to Finance and HR for resolution. |
| **External Monitors & Peripherals** | Monitor screen free of scratches/cracks, power and video cables complete, desk security lock intact. | Fully functional with no missing parts; returned to desk or IT warehouse. | Damage or loss compensated per valuation policy. |
| **Physical Access Credentials** | Physical company access badge, employee ID badge, confidential cabinet keys. | Badges deactivated or fully returned with no losses. | Lost ID/access badges must be reported to Admin immediately to revoke physical door access permissions. |

#### 3. On-Site Device Data Wipe Specification
After confirming the business manager has signed off on "Work Materials Handover Complete," the IT Support engineer verifies device encryption status in person and immediately performs a low-level OS reset and compliant secure data wipe, ensuring no company source code or customer L3/L4 data remains on the device.

---

### IV. Account Freeze and Automated Network-Wide Access Revocation

Per the *Enterprise System Unified Account Lifecycle and Access Request Guide*, offboarding account revocation enforces absolute, rigid time cutoffs; delaying shutdown due to personal favors is strictly prohibited.

```
[Triggers Promptly at 18:00 on Offboarding Date]
        │
        ├──> [IT Unified Identity System Automated API Execution]
        │       • Disables Feishu, Jira, GitLab, Corporate Email, VPN, Figma accounts
        │       • Forces logout across all online device sessions (Force Logout)
        │       • Revokes all GitLab SSH Keys, Personal Access Tokens, and abc-gateway personal tokens
        │
[Verification Completed by 18:30 on Offboarding Date]
        │
        └──> [Platform Team On-Call SRE Manual Verification]
                • Purges Alibaba Cloud RAM sub-accounts, ACK cluster RBAC permissions, and bastion host whitelists
                • Checks for scheduled scripts or static server keys owned by the departing employee and rotates them
```

- **[Mandatory]** **Prompt 18:00 Lockout**: All standard offboarding employees' unified corporate accounts are **automatically suspended promptly at 18:00 on the Last Working Day**. If leaving the office earlier for operational reasons, accounts are locked immediately upon handover completion and departure.
- **[Mandatory]** **Early Circuit-Break for Misconduct/Data Leaks**: In cases of termination for violating corporate information security red lines or active data-leak investigations, the Security & Compliance 24/7 Incident Response Team is authorized to **immediately execute a network-wide account circuit-break** upon notifying HR, without waiting until 18:00.
- **[Mandatory]** **Shared Account Credential Rotation**: Any departmental shared service account passwords, temporary production bastion host passcodes, or third-party partner platform keys known to the departing employee must be fully rotated **by 18:30 on the offboarding date**, led by the Domain Tech Lead.

---

### V. Offboarding Settlement, Compensation, and Legal Boundary Clarification

For the following core matters governed by national labor laws and statutory employee separation rights, these operating procedures make no determination of specific amounts, multipliers, percentages, durations, or contractual validity:
1. **Eligibility conditions, calculation bases, and payout standards for severance and economic compensation** across all separation types;
2. Whether an employee's **Non-Compete Agreement** is activated, its geographic and industry scope, restriction duration, and non-compete compensation calculation standards;
3. Payout formulas for unused statutory leave prior to offboarding, final payroll disbursement date, and statutory wording of the *Certificate of Termination*;
4. Legal validity boundaries of post-employment obligations under the *Confidentiality Agreement* and *Employee Invention & IP Assignment Agreement*.

For all legal and payroll settlement matters listed above, specific standards are subject to the latest official releases from Human Resources, Security & Compliance, and external legal counsel. [Pending HR/Legal Confirmation]

---

### VI. Exception Handling and Service Contacts

- **Offboarding Workflow Blockers, Exit Interview Scheduling, and Certificate Issuance**: HR Employee Relations Group (Feishu Direct: `@HR-Employee-Relations`)
- **Laptop Return Scheduling, Shipping Address, and Password Verification**: IT Support Service Desk (Feishu Group: `[IT] Office Asset & Device Return`, Internal Ext: `8001`)
- **Advance Settlement and Expense Invoice Reconciliation**: Finance Accounting Group (Feishu: `@Finance-Accounting`)
- **Alibaba Cloud Production High-Privilege Purge Confirmation**: Platform Team On-Call SRE (Feishu: `@OnCall-SRE`)

---

### VII. Out of Scope for This Document

Related access management, confidentiality rules, and device baselines are detailed in:
- New-hire account provisioning, routine access approval workflows, and automated offboarding account revocation: see *Enterprise System Unified Account Lifecycle and Access Request Guide*.
- Definitions of corporate technical source code and customer trade secrets that departing staff may not take: see *Trade Secret Protection and Confidentiality Code of Conduct*.
- Four-tier data classification handling and red lines against storing confidential media locally: see *Enterprise Four-Tier Data Classification and Handling Matrix*.
- Corporate laptop full-disk encryption configuration, routine maintenance, and retirement wipe standards: see *Employee Office Endpoint Device Management and Security Baseline*.
- Employee leave approval workflows and statutory leave boundaries: see *Leave Application and Time-Off Management Operating Procedures*.

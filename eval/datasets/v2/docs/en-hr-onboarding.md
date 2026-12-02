> Document ID: ABCHR-1001 (Simulated data, subject to reviewer approval before inclusion)

---
title: Employee Onboarding Guide and Dual-Site Integration Playbook
category: HR & Administration
audience: New Hires, Human Resources Department, IT Support Department, Department Direct Managers
owner: Human Resources Department
version: 1
status: draft
---

This document specifies pre-onboarding Beisen system profile completion and e-signing steps for new hires at abc co,ltd, on-site check-in, workstation assignment, and badge issuance processes at Shanghai Zhangjiang Headquarters and the Chengdu R&D Center, one-stop IT account and device provisioning standards, and the Week-1 onboarding Buddy mechanism. This document does not cover probation period duration, probation conversion evaluation scoring criteria, legal validity of employment conditions, or specific technical architecture training within business departments. All new hires, the Human Resources Department (14 employees), the IT Support Department (11 employees), and department direct managers must strictly follow this guide.

---

### I. Pre-Onboarding Preparation (Day -3 to Day -1): Beisen Profile Completion and Advance Coordination

To eliminate disorganized Day-1 experiences such as "no laptop, no desk, no account," new hires, HR, IT Support, and hiring managers must complete the following advance preparations prior to the start date.

| Milestone | Responsible Party | Mandatory Action Checklist | Blocker & Exception Handling |
| :--- | :--- | :--- | :--- |
| **Day -3** | **HRBP / Recruiter** | Send Beisen pre-onboarding activation email to candidates who accepted their offer; simultaneously submit a "New Hire Hardware Prep & Desk Reservation Ticket" to IT Support and Admin. | For expedited onboarding with fewer than 3 days' notice, HR must notify IT by phone to arrange backup hardware. |
| **By Day -2, 18:00** | **New Hire** | Log into the Beisen HR Onboarding Portal, complete personal profile, emergency contact, and payroll bank card details, upload medical exam report, and **complete e-signing of electronic onboarding forms and employment contract online**. | Official employee ID and corporate email generation are held until Beisen profile submission and medical exam verification are complete. |
| **By Day -1, 15:00** | **Direct Manager** | Assign a **senior same-team colleague as the Onboarding Buddy** in Feishu/Beisen, and internally confirm the new hire's exact desk number and initial project chat groups. | If the direct manager is on leave, the second-level department head designates the Buddy on their behalf. |
| **By Day -1, 18:00** | **IT Support Department** | Pre-create base accounts for Feishu, Jira, GitLab, Nexus, and `abc-gateway` based on the official Beisen employee ID; complete security baseline image installation, labeling, and staging of the work laptop. | If hardware inventory is low, prioritize coordinating same-city spare units to guarantee Day-1 availability. |

---

### II. Onboarding Day (Day 1): Dual-Site Check-In, Access Badges, and One-Stop Setup

New hires report to the front desk of the office location specified in their offer letter by **09:30** on their start date (Shanghai Zhangjiang Headquarters or Chengdu Tianfu Software Park R&D Center).

```
[09:30 - 10:30] HR Check-In & Verification: Verify original ID/Diploma/Termination Cert ➔ Issue Employee Badge + Access Card (Sync Shanghai/Chengdu)
       │
       ▼
[10:30 - 11:30] IT Service Desk Handover: Collect encrypted work laptop & scan to sign ➔ Activate Feishu + Bind ABC-Mobile Wi-Fi clock-in
       │
       ▼
[11:30 - 13:30] Onboarding Buddy Welcome: Escort to desk ➔ Team introductions ➔ Team welcome lunch
       │
       ▼
[13:30 - 18:00] Hands-On Environment Setup: Enable VPN / MFA ➔ Configure GitLab SSH Key ➔ Read P0 mandatory security policies
```

#### Shanghai vs. Chengdu Dual-Site On-Site Onboarding Comparison Table

| Onboarding Item | Shanghai Headquarters (Zhangjiang) | Chengdu R&D Center (High-Tech Zone) | Unified Core Standard (Both Sites) |
| :--- | :--- | :--- | :--- |
| **Front-Desk Check-In & Badge Issuance** | HR reception area on 1F of Zhangjiang HQ verifies originals and prints photo ID badge and access card on site (activated in 15 mins). | Chengdu R&D Center Admin front desk verifies originals and issues physical access card and badge (remote HR verifies originals via video). | Lending access cards to others is strictly prohibited; badges must be scanned and worn when entering/exiting R&D zones. |
| **Desk Assignment & Hardware Pickup** | Seated by business domain (Order/Inventory/Settlement/Platform); pick up encrypted work laptop at Zhangjiang IT Service Desk. | Seated by R&D focus (Data/QA/Platform Chengdu branch); inspect and sign for laptop in person at Chengdu IT Service Desk. | Must verify SN in Feishu "IT Fixed Asset Ledger" and scan QR code to sign upon receipt. |
| **Attendance Clock-In Activation** | Connect on-site to Zhangjiang `ABC-Mobile` Wi-Fi and verify successful Feishu "Desk Wi-Fi + 200m GPS" clock-in. | Connect on-site to Chengdu `ABC-Mobile` Wi-Fi and verify successful Feishu dual-check clock-in. | Both sites enforce 9:00–10:30 flexible arrival and the full 8-hour on-duty policy. |

---

### III. Default IT Account Provisioning and Week-1 Onboarding Buddy Mechanism

#### 1. Day-1 Default Provisioned Systems List (No Extra Ticket Required)
After completing activation on Day 1 morning, new hires receive the following permissions by default (see *Enterprise System Unified Account Lifecycle and Access Request Guide*):
- **All Employees Default**: Feishu (IM, Approvals, Cloud Docs, Attendance), Jira (base `Reporter` permission), Corporate Email;
- **R&D Center Default**: Self-hosted GitLab (`git.abc-internal.com`) `Developer` permission for their domain group, Nexus read-only pull permission, Harbor test registry push permission, `abc-gateway` personal development token.
- **[Mandatory]** Upon first login, employees must set a **complex password of $\ge 12$ characters** and mandatorily bind Feishu/VPN multi-factor authentication (MFA).

#### 2. Week-1 Onboarding Buddy Roadmap (Day 1 ~ Day 5)

| Onboarding Phase | Core Guidance Actions by Buddy & Manager | New Hire Milestones & Deliverable Sign-Offs |
| :--- | :--- | :--- |
| **Day 1 (Icebreaking & Power-On)** | 1. Tour office fire exits, pantry, and meeting room wireless casting;<br>2. Assist connecting laptop to `ABC-Corp` office network and configuring remote VPN;<br>3. Assist generating/uploading GitLab SSH key and joining domain Feishu groups. | Successfully logged into all base systems; FileVault/BitLocker disk encryption status verified normal. |
| **Day 2 (Red Lines & Standards)** | Guide the new hire through close reading of core foundational policies:<br>1. *Enterprise Four-Tier Data Classification and Handling Matrix*;<br>2. *Compliance Red Lines for R&D Source Code and Public AI Tools*;<br>3. *Trade Secret Protection and Confidentiality Code of Conduct*. | Complete Feishu online "Information Security & Confidentiality Red Lines Intro Quiz" (100% passing score). |
| **Days 3–5 (First Task Delivery)** | **R&D Roles**: Guide cloning of business-domain (Order/Inventory/Settlement/Data) repos and running local unit tests; help claim 1 simple doc or test-bug fix Task and complete the full flow: `Branch ➔ MR ➔ Code Review ➔ Merge`.<br>**Non-R&D Roles**: Familiarize with client delivery workflows, Jira tickets, or expense reimbursement systems. | **By Friday 17:00**, complete first real (or simulated) task delivery and hold a 30-minute "Week-1 Onboarding 1-on-1 Check-In" organized by the direct manager. |

#### 3. Positive vs. Negative Examples
- **Positive Example**: Two days before a new Chengdu Data Team hire joins, the direct manager assigns a senior engineer as Buddy and reserves an adjacent desk. By 15:00 on Day 1, the new hire has their issued laptop pulling GitLab repos, and smoothly merges their first unit-test completion MR by Friday.
- **Negative Example**: A department manager forgets to assign a Buddy ahead of time; the new hire sits idle at reception for 2 hours on Day 1 morning with no one greeting them, and after getting their laptop in the afternoon, doesn't know GitLab branching rules and force-pushes directly to `develop`, triggering server errors.

---

### IV. Legal Boundaries for Probation Assessment and Employment Conditions

For the following statutory matters governing employment establishment, probation management, and employment contract validity, this onboarding playbook makes no custom duration, percentage, or legal-effect commitments:
1. Specific term structure of the employment contract, **exact duration of the probation period, and probation salary payment ratio**;
2. **Quantitative evaluation criteria for probation conversion, legal validity of written employment conditions, and termination procedures for failing to meet employment conditions**;
3. Legal validity of clauses in the *Employee Confidentiality Agreement* and *Invention & IP Assignment Agreement* signed concurrently at onboarding.

For all matters listed above, specific standards are subject to the latest official releases from Human Resources and external legal counsel. [Pending HR/Legal Confirmation]

---

### V. Onboarding Exception Handling and Fast-Track Support Channels

- **Missing Original Onboarding Certificates, Beisen E-Sign Errors, or Start-Date Deferral**: Immediately contact the HR Onboarding Service coordinator (Feishu Direct: `@HR-Onboarding-Service`).
- **Day-1 Account Not Generated on Time, Laptop Not Ready, VPN/MFA Login Failure, or Missing Badge Access**: Contact the IT Support Service Desk (Feishu Direct: `@IT-ServiceDesk`, Internal Ext: `8001`). For Day-1 blocking issues affecting new hires, IT commits to priority on-site/remote response and resolution **within 30 minutes**.

---

### VI. Out of Scope for This Document

Related system permissions, endpoint baselines, and collaboration tool specifications are detailed in:
- Privileged access requests beyond base permissions, approval SLAs, and offboarding revocation: see *Enterprise System Unified Account Lifecycle and Access Request Guide*.
- Work laptop encryption configuration, pirated software bans, and asset inventory standards: see *Employee Office Endpoint Device Management and Security Baseline*.
- Dual-site office Wi-Fi authentication, `ABC-Mobile` attendance network binding, and corporate VPN access: see *Office Network Access and Dual-Site R&D Private Network Specification*.
- Flexible arrival (9:00–10:30), 8-hour on-duty calculation, and exception punch-correction procedures: see *Feishu Attendance Clock-In and Flexible Working Hours Implementation Rules*.
- Shanghai–Chengdu R&D division of responsibilities, golden windows for cross-site meetings, and cloud doc collaboration: see *Shanghai–Chengdu Dual-Site Cross-Regional R&D Collaboration Agreement*.
- Full landscape of corporate digital system entry points and technical support POC directory: see *Corporate Digital Toolchain and Infrastructure Inventory*.

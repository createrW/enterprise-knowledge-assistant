> Document ID: ABCALL-1001 (Simulated data, subject to reviewer approval before inclusion)

---
title: Enterprise System Unified Account Lifecycle and Access Request Guide
category: Platform & IT
audience: All Employees, IT Support Department, Security & Compliance Department
owner: IT Support Department
version: 1
status: draft
---

This document defines the baseline provisioning of enterprise accounts, routine access request workflows, privileged-access countersignature standards, and automated access revocation mechanisms upon offboarding or internal transfer throughout an employee's full employment lifecycle at abc co,ltd. This document does not cover functional user manuals for specific business systems or legal settlement formulas for severance compensation. All employees, IT Support Department engineers, Security & Compliance Department reviewers, and system resource owners must strictly comply with this guide.

---

### I. Baseline Provisioning for Unified Enterprise System Accounts

After a new hire completes onboarding registration in the Beisen HR system, the unified identity authentication system triggers automated account creation. Each employee's corporate email prefix serves as their unified unique identifier (UID).

| System Category | System Name & Version | Default Provisioning Scope & Base Permissions | Credential Delivery Channel | Initial Status & Password Policy | System Resource Owner |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Office Collaboration** | Feishu | Provisioned for all employees; added by default to department and office-location (Shanghai Zhangjiang / Chengdu) all-hands groups | Activation link sent via SMS to personal reserved mobile number | Mandatory password change and MFA binding upon first login | IT Support Department |
| **Project Collaboration** | Jira Software | Provisioned for all employees; assigned base `Reporter` submission permissions for the corresponding business domain project | Feishu Unified Single Sign-On (SSO) | Linked to Feishu identity | Product Department |
| **Code Hosting** | Self-hosted GitLab 16.x (`git.abc-internal.com`) | Provisioned for all R&D Center staff (164 employees); assigned `Developer` permissions for their domain group projects by default | Email notification requiring initial password reset via the internal network | Mandatory complex password of 12+ characters + personal SSH key registration | Platform Team |
| **Artifact Hosting** | Nexus (private packages) / Harbor (container images) | Provisioned for all R&D Center staff with Nexus read-only pull permissions and Harbor test image registry push permissions | Feishu system work notification | Synced via unified GitLab LDAP credentials | Platform Team |
| **Runtime Infrastructure** | Alibaba Cloud ACK Cluster / Alibaba Cloud Console | **Not provisioned by default** (no default permissions for any staff; must be requested individually as needed) | Delivered via dedicated operations channel | Restricted to authorized IPs + RAM sub-accounts only | Platform Team / Security & Compliance Department |
| **AI Infrastructure** | Internal LLM Gateway (`abc-gateway`) | Provisioned by default for R&D Center, Data Team, and Product Department with basic Q&A and IDE plugin invocation permissions | Personal token issued over the internal network | Bound to employee ID; subject to default token quota limits | Platform Team / Data Team |

---

### II. Routine Access Request and Approval Workflow Procedures

Access requests strictly adhere to the principles of **Least Privilege** and **Separation of Duties (SoD)**. All access provisioning must be initiated through the Feishu "IT Access Approval Workflow." Verbal requests via instant messaging or directly asking system administrators to provision access privately are strictly prohibited.

```
[Employee Submits Request] 
    │ (Selects "IT System Access Request" in Feishu Approval Center)
    ▼
[Direct Manager (Team Lead)] 
    │ (Initial review of business necessity and justification; SLA: 4 business hours)
    ▼
[Target System Resource Owner] 
    │ (Scope approval and security boundary assessment; SLA: 8 business hours)
    ▼
[Triggers High-Privilege Criteria?]
   ├── Yes ──> [Security & Compliance Dept - Countersignature] (SLA: 8 business hours)
   └── No  ──> [On-Call IT Support Engineer] (Ticket configuration and delivery; SLA: 4 business hours)
                    │
                    ▼
            [System Configuration Takes Effect & Applicant Notified]
```

#### 1. Approval SLA Requirements
- **Standard Routine Tickets**: End-to-end closure SLA is within **16 business hours (2 business days)**.
- **Emergency Blocking Tickets (production outage firefighting only)**: The applicant checks "Emergency" and wakes the on-call SRE or department head by phone; end-to-end SLA is within **2 hours**.

#### 2. Code of Conduct
- **[Mandatory]** Tickets must specify in detail: **Target System**, **Required Permission Level**, **Business Use Case**, and **Authorization Duration (default maximum of 180 days)**.
- **[Mandatory]** Resource owners must not approve access to system resources outside their own jurisdiction (e.g., the Order Domain Tech Lead must not approve access to dedicated Settlement Domain databases).
- **[Recommended]** Short-term project support or cross-domain integration testing should prioritize temporary access requests (such as 7-day or 30-day temporary access), which expire automatically upon reaching the end date.

---

### III. High-Privilege and Privileged Access Countersignature Criteria

Any access request involving the company's core production data, confidential assets, or high-risk production environment operations qualifies as "High-Privilege" and must undergo a dedicated security countersignature by the **Security & Compliance Department** after approval by the resource owner.

#### 1. High-Privilege Trigger Checklist

| Permission Domain | Target Resource & Operation | Classification Level (per Data Classification Matrix) | Mandatory Approval Chain |
| :--- | :--- | :--- | :--- |
| **Production Runtime** | Alibaba Cloud ACK production cluster `cluster-admin` or namespace `edit` permissions | L4 (Confidential) | Direct Manager ➔ Platform Team SRE Lead ➔ **Security & Compliance Dept (Incident Response Team Lead)** |
| **Production Persistent Storage** | Production PostgreSQL 15 primary database read-only account; production Redis 7 / Kafka production cluster connection credentials | L3 / L4 (Restricted / Confidential) | Direct Manager ➔ Corresponding Business Domain Tech Lead ➔ Platform Team DBA ➔ **Security & Compliance Dept (Data Protection Specialist)** |
| **Code & Artifact Assets** | GitLab core repository `Maintainer` / `Owner` permissions; Harbor production image push and delete permissions | L3 (Restricted) | Direct Manager ➔ Platform Team Release Engineering Lead ➔ **Security & Compliance Dept** |
| **Cloud Infrastructure Console** | Alibaba Cloud RAM administrator policy (`AdministratorAccess`); security group inbound rule modification permissions | L4 (Confidential) | Direct Manager ➔ Platform Team Lead ➔ **Security & Compliance Dept Head** |

#### 2. Positive vs. Negative Examples
- **Positive Example**: To troubleshoot a billing-cycle settlement anomaly in the Settlement Domain, an R&D engineer requests 24-hour temporary query access to the production PostgreSQL 15 settlement read-only replica. The request goes through a Feishu ticket specifying the target database and minimal query tables, is confirmed by the Settlement Domain Tech Lead, verified against data masking requirements by the Platform Team DBA, and countersigned by the Security & Compliance Data Protection Specialist before a temporary controlled account is issued via the bastion host.
- **Negative Example**: For convenience in local debugging, a QA engineer submits an IT ticket requesting "GitLab Global Admin Permissions" or "Alibaba Cloud Production ACK Access Keys" and gets it approved through personal favors.
  *Consequence of Violation: Severely undermines environment isolation boundaries; if account credentials leak, the entire production container cluster could be compromised.*

---

### IV. Account Lifecycle Changes and Automated Revocation Mechanisms

When an employee changes roles or separates from the company, permissions must be promptly handed over and revoked to prevent ghost accounts and excessive privileges.

```
[Beisen HR System Event Triggered]
        │
        ├──> [Internal Transfer Event] ──> Triggers "Access Re-Approval Workflow" ──> Original department-specific permissions revoked within 3 business days
        │
        └──> [Offboarding Event] ──> Generates "Offboarding IT Asset & Account Handover Ticket"
                                │
                                └──> Executes "Global API Automated Account Lock" promptly at 18:00 on the last working day
```

#### 1. Role Change (Internal Transfer) Permission Adjustments
- After an employee completes a cross-domain or cross-department transfer in Beisen, a **3-business-day grace period** is applied to their original department-specific permissions (including original-domain GitLab read/write access, private Jira modules, dedicated Data Team dashboards, etc.).
- Once the grace period expires, an automated IT job revokes the restricted permissions from the previous department; permissions required for the new department must be newly requested and approved for the new role.

#### 2. Strict Metrics for Offboarding Employee Account Revocation
- **Trigger Source**: Based on the effective termination date approved and archived by the direct manager and HR in the Beisen HR system.
- **Account Lock Timing**: **Fully automated account suspension triggers promptly at 18:00 on the offboarding date**.
- **Revocation Sequence & Responsibility Matrix**:
  1. **Automated Suspension (18:00)**: The IT unified identity system sends `Disable` commands to Feishu, Jira, GitLab, and VPN, forcing logouts across all sessions and invalidating all active tokens and SSH keys.
  2. **Cloud & Production Credential Purge (by 18:30)**: The on-call Platform Team SRE verifies and purges Alibaba Cloud RAM accounts, ACK RBAC bindings, and bastion host whitelists.
  3. **Hardware Recovery & Data Wipe (by 12:00 the next day)**: The IT Support Department retrieves the corporate laptop, inspects and logs the hardware asset in person, and performs an OS reset and compliant data wipe.

#### 3. Labor & HR Boundary Clarification
Matters involved in employee offboarding such as severance compensation, economic compensation calculation, and the triggering and enforcement details of non-compete agreements are outside the scope of IT access operations. Specific standards are subject to the latest official releases from the Human Resources Department. [Pending HR/Legal Confirmation]

---

### V. Exception Handling and Emergency Channels

1. **Emergency Block for Credential Leakage**:
   If an employee's personal account password, GitLab Personal Access Token, or Alibaba Cloud AccessKey is leaked or suspected of being compromised, they must immediately report it to the Security & Compliance Department 24/7 Incident Response Team.
   - Response Action: The Incident Response Team holds supreme authority to immediately circuit-break the account, purge all active login sessions network-wide, and revoke associated certificates.
   - Emergency Help Channel: Contact `@Sec-Ops (Security Incident Response Team)` directly on Feishu, or call the internal emergency duty hotline.
2. **Self-Service Unlock for Password Lockout**:
   Entering an incorrect password 5 consecutive times locks the account for 30 minutes for security. If an urgent unlock is needed, the employee may perform a self-service reset from within the corporate office network using the Feishu "IT Smart Assistant" via mobile SMS verification code, or contact the IT Support Service Desk for manual identity verification and unlock assistance.

---

### VI. Out of Scope for This Document

Related system administration and environmental security specifications are detailed in the following documents:
- Determination scope for the company's four-tier data levels and special approvals for confidential media: see *Enterprise Four-Tier Data Classification and Handling Matrix*.
- Self-hosted LLM gateway API key quota applications and usage auditing: see *Internal Enterprise LLM Gateway (abc-gateway) Usage Guide*.
- Office endpoint device allocation, hardware inventory, and retirement wiping: see *Employee Office Endpoint Device Management and Security Baseline*.
- Production bastion host access, VPC network isolation, and multi-factor authentication: see *Office Network Access and Dual-Site R&D Private Network Specification*.
- Employee offboarding asset handover process and work deliverable transfer checklist: see *Employee Offboarding Handover and Asset/Access Revocation Procedures*.

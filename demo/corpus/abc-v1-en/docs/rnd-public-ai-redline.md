> Document ID: ABCRND-1013 (Simulated data, incorporated after reviewer review)

---
title: R&D Code and Public AI Tool Compliance Redlines
category: AI
audience: All R&D Center Staff, Product Department
owner: Security & Compliance Department
version: 1
status: draft
---

This document establishes the security and compliance redlines for `abc co,ltd` R&D and Product personnel when using Large Language Models (LLMs) and other AI tools in daily work, the data interaction boundaries for external public AI tools, the DLP probe monitoring and blocking mechanisms, and the violation reporting and accountability procedures. This document does not cover low-level gateway parameter tuning guides, nor does it interpret legal litigation details regarding employment contract termination. All 164 engineers in the R&D Center, 19 employees in the Product Department, and all technical personnel with access to company business code and technical architecture must strictly comply with this policy.

---

### 1. Core Redlines and Code of Conduct

In accordance with Section 5 of the company baseline canon, **code completion and technical Q&A via `abc-gateway` are permitted; pasting source code from internal code repositories into external public AI tools is strictly prohibited**.

#### 1. Absolute Prohibitions (Zero Tolerance)
- **[Mandatory]** **No External Code Transmission**: It is strictly prohibited to copy, paste, or upload business source code, SQL schemas/structs, microservice configuration files, environment topology diagrams, or proprietary SDKs from any repository on our self-hosted GitLab (`git.abc-internal.com`) to any external public AI tool (including but not limited to public web versions of ChatGPT, Claude, Kimi, or other public services not audited by the company).
- **[Mandatory]** **No L3/L4 Data Input**: Per the *Enterprise Four-Tier Data Classification and Handling Matrix*, external public AI tools **are only permitted to process "Public (L1)" and "Internal (L2)" data**. It is strictly prohibited to input "Restricted (L3)" or "Confidential (L4)" data—such as customer names, manufacturing production schedules, in-transit inventory records, base settlement prices, or reconciliation details—into public AI tools.
- **[Mandatory]** **No Gateway Bypass**: It is strictly prohibited to hardcode unapproved commercial public LLM API keys into code or to set up unapproved reverse proxy tunneling services within the corporate office network.

#### 2. Compliant vs. Non-Compliant Scenarios Matrix

| Scenario | Operational Description | Compliance Determination | Root Cause & Risk Analysis |
| :--- | :--- | :--- | :--- |
| **Algorithm Assistance** | Using the `qwen2.5-coder-32b` plugin configured via the internal `abc-gateway` in the IDE to autocomplete a local mathematical utility function for calculating inventory turnover rate. | **Compliant** | Traffic routes through the internal gateway to the private ACK GPU cluster; code never leaves the corporate intranet, posing no external leakage risk. |
| **General Framework Q&A** | Copying an official open-source Spring Boot demo error log into public ChatGPT to ask for troubleshooting ideas (with internal package names, IPs, and business fields stripped). | **Compliant** | Constitutes L1/L2 general open-source technical knowledge exchange and contains no proprietary company business information or customer supply chain data. |
| **Core Business Logic** | Encountering a complex branching defect in the order fulfillment state machine and pasting the complete Java business class for the order domain (including company package names and business fields) directly into a public web AI for refactoring suggestions. | **Violation (Severe)** | **Violates the external code transmission redline**. Core internal manufacturing supply chain business logic and system architecture are directly exposed to an external third-party commercial model. |
| **Production Log Debugging** | Pasting production exception stack traces retrieved from ELK/Loki (containing real manufacturing customer purchase order numbers, amounts, and supplier details) into a public AI to extract an error summary. | **Violation (Severe)** | **Violates the L3/L4 data boundary redline**. Leaks real customer commercially sensitive data to an uncontrollable public network, creating major compliance liability. |
| **Sanitized Technical Q&A** | When writing a complex PostgreSQL analytical query, using pseudonymized table names (e.g., `table_a`, `col_1`) and fabricated numbers to consult a public AI on syntax optimization for a specific window function. | **Compliant** | Involves only pure SQL syntax logic discussion; all business entities, schema topologies, and data characteristics have been completely stripped. |

---

### 2. Daily Coding Compliance SOP via `abc-gateway`

When R&D personnel need AI-assisted coding in daily development, they must uniformly use the internal channel certified by the Platform Team and the Security & Compliance Department.

```
[Developer IDE (VS Code / IntelliJ)]
        │
        ├──> Install the standardized enterprise internal AI plugin
        │
        ├──> Endpoint hard-locked to: https://llm-gateway.abc-internal.com/v1
        │
        ├──> Credentials: Developer Token bound to personal employee ID (see "Enterprise Unified Account Lifecycle and Access Request Guide")
        │
        ▼
[Receive secure completions via locally self-hosted qwen2.5-coder-32b]
```

#### 1. Tooling and Client Configuration Standards
- **Permitted Tools**: Only enterprise-customized IDE plugins distributed by the Platform Team via the internal Nexus / internal mirror registry may be installed on corporate workstations issued by the IT Support Department.
- **Environment Security Verification**: The plugin enables "Intranet Verification" by default. When it detects that the network is outside the corporate office network and the corporate intranet VPN is not connected, it automatically suspends completion services to prevent configuration tampering or hijacking.

#### 2. Accountability and Review Requirements for Generated Code
- **[Mandatory]** **Lifetime Developer Accountability**: For any AI-assisted code, ultimate responsibility for its quality, security, logical correctness, and any resulting production defects rests with the **submitting developer**.
- **[Mandatory]** **Mandatory Code Review (CR)**: AI-generated code must go through the GitLab MR/PR workflow and undergo manual code review by at least one domain Tech Lead or senior engineer. Blindly merging code without understanding its implementation details is strictly prohibited.
- **[Recommended]** When committing code whose core logic was primarily AI-assisted, include `Assisted-by: abc-gateway` in the commit message description to facilitate team traceability and retrospectives.

---

### 3. Technical Monitoring Mechanisms and Unauthorized Egress Blocking

To enforce strict adherence to these redlines, the IT Support Department and the Security & Compliance Department have jointly deployed multi-layered automated monitoring and defense probes:

#### 1. Monitoring Coverage and Defense Layers
1. **Endpoint DLP Client Probe**:
   - Monitors abnormal clipboard operations involving large volumes of code text in real time;
   - Captures screenshots and retains audit logs whenever more than 50 lines of code or characteristic class structures are copied to external browser pages.
2. **Corporate Network Egress Gateway Audit**:
   - Performs Deep Packet Inspection (DPI) on outbound traffic from both Shanghai Zhangjiang Headquarters and the Chengdu R&D Center;
   - Dynamically updates domain/IP blacklists for public commercial LLMs and external AI code generation tools;
   - Strictly prohibits personal endpoints from directly establishing unapproved persistent connections to external AI services outside the audited proxy.
3. **Self-Hosted GitLab Repository Audit Probe**:
   - Compares outbound gateway text in real time against internal core repository signatures (AST syntax fingerprint similarity);
   - Automatically triggers security alerts upon detecting egress of proprietary code snippets with high similarity.

---

### 4. Violation Response, Reporting, and Accountability Path

Anyone who crosses the redlines listed in Section 1 of this policy immediately triggers the security compliance response procedure.

```
[DLP Probe Alert / Manual Report]
        │
        ▼ (Within 45 minutes)
[Security & Compliance Dept - Incident Response Team (24/7)] ──> Immediately block network access / lock GitLab & system accounts / preserve evidence
        │
        ▼ (Within 4 business hours)
[Conduct factual investigation jointly with domain Tech Lead + HR]
        │
        ▼ (Within 1 business day)
[Issue "Unauthorized Code Egress Security Investigation Report" and submit to CTO]
        │
        ▼
[Execute privilege downgrade, company-wide named announcement, and disciplinary accountability]
```

#### 1. Violation Severity Levels and Disciplinary Standards

| Violation Tier | Violation Definition | Technical & Organizational Enforcement Measures |
| :--- | :--- | :--- |
| **Tier 1 Violation (Critical)** | Transmitting core code containing customer business data (L3/L4), encryption/decryption algorithm private keys, or reconciliation/settlement engine source code to public AI. | 1. Immediately revoke all system privileges and confiscate corporate laptop;<br>2. Issue R&D Center-wide announcement;<br>3. Refer to legal authorities and external counsel to pursue infringement damages in accordance with the law. |
| **Tier 2 Violation (Major)** | Copying large blocks of unsanitized internal business-domain logic code (L2) to public AI, without containing core customer production data or account credentials. | 1. Suspend GitLab commit privileges for 14 calendar days and require a thorough written self-reflection;<br>2. Direct deduction on current-quarter performance review;<br>3. Formal reprimand at the R&D Center management meeting. |
| **Tier 3 Violation (Minor)** | Using an unapproved public AI plugin in violation of policy, where technical forensics confirm no proprietary code was leaked. | 1. Security & Compliance Department issues a *Security Remediation Notice* and forces uninstallation of the unauthorized tool;<br>2. Direct Tech Lead conducts a documented 1-on-1 security coaching session. |

#### 2. Legal and HR Boundary Statement
Matters concerning employment contract termination, assessment of financial loss compensation, breach of confidentiality agreements, and ownership of service inventions resulting from unauthorized code egress fall outside the technical scope of this operating procedure. Specific determinations are governed by the latest guidance issued by the Human Resources Department, the Security & Compliance Department, and external legal counsel. [Pending HR/Legal confirmation]

---

### 5. Emergency Assistance and Appeals Channels

- **Security Incident Reporting & Self-Disclosure Channel**: If you discover that you or a colleague accidentally leaked code, proactively contact the Security Incident Response Team within 15 minutes. Voluntary reporting serves as a key mitigating factor for discretionary leniency.
  - Feishu emergency on-call handle: `@sec-incident-response (Sec-Ops)`
  - 24/7 emergency hotline: Internal ext. `8009`
- **Compliance Consultation Channel**: If you have questions about whether a specific public open-source tool or technical scenario is compliant, contact the Data Protection Officer for pre-assessment (Feishu: `@dpo-office`).

---

### 6. Out of Scope / Related Policies

For adjacent technical management and code lifecycle procedures, refer to:
- Scope classification of enterprise four-tier data and sensitive field masking requirements: *Enterprise Four-Tier Data Classification and Handling Matrix*.
- Enterprise unified account provisioning workflows and privileged access controls: *Enterprise Unified Account Lifecycle and Access Request Guide*.
- Technical invocation standards and token quotas for the internal LLM gateway: *Internal Enterprise LLM Gateway (abc-gateway) Usage Guide*.
- Manual review standards and defect liability boundaries for AI-generated code: *AI-Assisted Output (Code/Copy) Review and Accountability Policy*.
- Branching standards and merge protection mechanisms for self-hosted GitLab repositories: *Self-Hosted GitLab Branch Management and Daily Development Standards*.
- Corporate trade secret protection and confidentiality conduct rules: *Trade Secret Protection and Confidentiality Code of Conduct*.

> Document ID: ABCSEC-1001 (Simulated data, incorporated after reviewer review)

---
title: 24/7 Security Incident Classification, Emergency Response, and Handling SOP
category: Security & Compliance
audience: Security & Compliance Department, Platform Team, IT Support Department, All Employees
owner: Security & Compliance Department
version: 1
status: draft
---

This document defines `abc co,ltd`'s 24/7 on-call rotation, four-tier severity classification standards, standardized containment and forensic preservation procedures, and root-cause forensics and executive escalation workflows when facing cyber intrusions, ransomware, credential stuffing attacks, or source code and sensitive data leaks. This document does not cover production availability incidents caused purely by software bugs or physical hardware failures (see *Production Incident On-Call, Response, and Postmortem Management Policy*), nor does it interpret statutory compensation or regulatory penalty clauses following a data breach. All Security & Compliance Department personnel, Platform Team SREs, IT Support Department staff, and all employees must strictly follow this SOP.

---

### 1. Security Incident Definition and Four-Tier Severity Matrix

Any malicious compromise or unauthorized boundary violation affecting the Confidentiality, Integrity, or Availability (CIA) of the company's self-hosted GitLab, Alibaba Cloud ACK production clusters, core databases, corporate intranet, or the data assets of our ~240 customers is defined as a security incident.

#### Security Incident Four-Tier Classification Matrix

| Incident Tier | Typical Security Scenario Definition | Response SLA | Containment & Isolation SLA | Lead Command & Collaboration Scope |
| :--- | :--- | :--- | :--- | :--- |
| **Critical (S1)** | • Unauthorized data exfiltration from production PostgreSQL 15 or large-scale leakage of core customer commercial data;<br>• Ransomware outbreak impacting production environments or core intranet servers (GitLab / Harbor);<br>• Compromise of core business systems or the Alibaba Cloud root/master account. | **$\le 5$ minutes** | **$\le 15$ minutes** | Full Security Incident Response Team + Security & Compliance Head + Full Platform Team + CTO |
| **Major (S2)** | • A single production microservice Pod implanted with a trojan/Webshell;<br>• Localized leakage of proprietary core business source code from self-hosted GitLab (including confirmed egress to public AI);<br>• Compromise of high-privilege Alibaba Cloud RAM keys with anomalous out-of-region logins;<br>• Confirmed ransomware or malicious remote-access trojan infection on a single employee laptop. | **$\le 10$ minutes** | **$\le 30$ minutes** | On-Duty Security IR Lead + On-Duty Platform SRE + IT Support Department + Affected Domain Tech Lead |
| **Moderate (S3)** | • Sustained external credential stuffing, brute-force, or DDoS attacks against public SaaS entrypoints (blocked by WAF but noticeably elevating system load);<br>• High-severity unauthenticated vulnerabilities exposed on test environments or non-core intranet nodes and actively probed/scanned internally or externally. | **$\le 30$ minutes** | **$\le 2$ hours** | On-Duty Security IR Specialist + Platform Network On-Call Engineer |
| **Minor (S4)** | • Endpoint antivirus/EDR successfully intercepts a suspicious phishing email attachment or malicious macro script with zero spread;<br>• Employee accidentally sends an L2 internal document and proactively self-reports and recalls it within 15 minutes;<br>• Routine automated public internet port scanning. | **$\le 2$ hours** | **$\le 1$ business day** | Security IR Specialist logs, analyzes, and closes remediation |

---

### 2. Incident Response Team 24/7 Rotation and Dedicated Trigger Channels

Per the company organizational baseline, the Security & Compliance Department maintains **4 full-time dedicated Incident Response Team members** responsible for year-round 24/7 security posture monitoring and emergency response.

#### 1. 24/7 Rotation and Handover Rules
- **Primary/Backup (A/B) On-Call System**: The 4 members rotate in dual shifts (1 Primary IR Engineer + 1 Backup IR Engineer), conducting a full alert ledger and security posture handover every Monday at 10:00.
- **Standby Discipline**: On-duty specialists keep mobile devices powered on 24/7 with high-priority notifications enabled, ensuring login to the security situational awareness console and bastion host within **5 minutes** of receiving a system alert or employee report.

#### 2. Dedicated Emergency Reporting and Alert Channels
Upon discovering suspected phishing attacks, anomalous out-of-region account logins, suspected malware infection, or unauthorized code/data egress:
- **Channel 1 (Feishu Dedicated Alert)**: Direct Feishu ping `@sec-incident-response (Sec-Ops)`, or click "Security Redline One-Click Report" on the Feishu Workbench;
- **Channel 2 (24/7 Emergency Hotline)**: Call the internal security emergency hotline ext. `8009`;
- **Cross-Team Escalation**: If an S1/S2 security incident affects production business runtime (ACK / PG / Redis / Kafka), the Security IR Team must pull the on-duty Platform SRE into a joint emergency war-room group within **5 minutes** (named: `[SecIR-S1/S2]YYYYMMDD-BriefDescription`).

---

### 3. Standardized Incident Handling and Forensic Scene Preservation SOP

Security response strictly follows the internationally recognized **PDCERF** incident response model, governed by the ironclad rule: **"Contain and isolate first to stop spread, while rigorously preserving raw forensic evidence."**

```
[Alert Detection / Employee Report] ──> [Initial S1–S4 Triage]
                                              │
                                              ▼
               [Priority 1: Containment & Network Isolation]
               • Sever attacker network paths (WAF / Security Group IP blocks)
               • Revoke compromised AK/SK, Tokens, and DB credentials
               • Physically disconnect infected endpoints / isolate infected Pods
                                              │
                                              ▼
               [Forensic Evidence Preservation]
               • Capture memory Dumps / container snapshots / Loki audit logs
               • Strictly prohibit rebooting, reimaging OS, or deleting Pods!
                                              │
                                              ▼
               [Eradication, Hardening & Verified Recovery]
               • Patch critical vulnerabilities / rotate all related keys / redeploy cleanly
                                              │
                                              ▼
               [Root-Cause Forensics & Follow-Up]
```

#### 1. Standard Containment Actions Across Four Typical Security Scenarios

| Scenario Category | First Mandatory Containment & Isolation Action | Forensic Evidence Preservation Redline (Absolute Prohibitions) |
| :--- | :--- | :--- |
| **Endpoint Ransomware / Trojan** | IT Support immediately severs all network connections for the endpoint via the EDR console; or the employee immediately unplugs the Ethernet cable and turns off the laptop's Wi-Fi switch. | **Strictly prohibit forced power-off, formatting, or OS reinstallation** (prevents loss of memory-resident malicious processes and key decryption logs). |
| **Source Code / Credential Leak** | 1. Immediately freeze the involved employee's unified enterprise account, GitLab, and VPN access;<br>2. Revoke potentially compromised Alibaba Cloud AK/SK, DB accounts, and API keys within 10 minutes;<br>3. Purge all active session tokens. | Immediately back up GitLab audit logs, endpoint DLP capture snapshots, and egress gateway DPI traffic records. |
| **ACK Production Pod Compromise** | Platform SREs immediately apply a Kubernetes `NetworkPolicy` blocking all outbound egress from the compromised Pod and remove it from load-balancing Services/Ingress. | **Strictly prohibit running `kubectl delete pod` to destroy and recreate the container!** SREs must first export container filesystem snapshots (`crictl`/preserve node image) and process state. |
| **External Credential Stuffing / API Intrusion** | Platform Team and Security IR enable strict rate-limiting policies on the public WAF gateway, block attacking source IP ranges directly, and enforce temporary CAPTCHA or circuit breakers on targeted endpoints. | Export complete raw WAF block logs and frontend Nginx ingress access logs to analyze attack signatures and fingerprints. |

#### 2. Positive vs. Negative Examples
- **Positive Example**: After opening an unknown email attachment, a developer notices severe lag and files appearing with unknown encrypted extensions. The employee immediately switches off laptop Wi-Fi while leaving power on and contacts `@sec-incident-response` via mobile Feishu within 10 minutes, cleanly preserving in-memory forensic artifacts for malware extraction and attribution.
- **Negative Example**: Monitoring detects anomalous outbound cryptomining traffic from a business Pod, and an SRE immediately runs `kubectl delete pod` without consulting the Security IR Team to restart it and clear the alert.
  *Consequence of Violation: Permanently destroys the attacker's Webshell artifacts and in-memory injection evidence, making it impossible to trace which application vulnerability was exploited and leaving the root vulnerability open.*

---

### 4. Incident Forensics, Evidence Preservation, and Executive Escalation

#### 1. Forensics Investigation and Evidence Preservation Standards
- Within **4 business hours** of containment, the Incident Response Team must collect and consolidate the following raw logs:
  1. Alibaba Cloud ActionTrail audit logs and bastion host session recordings;
  2. Loki aggregated application logs and gateway ingress Access Logs;
  3. Self-hosted GitLab (`git.abc-internal.com`) clone/pull and permission change logs;
  4. Endpoint DLP and antivirus/EDR packet capture records.
- **Cryptographic Hashing**: All electronic log data used as investigative evidence must have SHA-256 checksums generated and be archived in the Security & Compliance Department's dedicated read-only cold storage for at least **180 calendar days**.

#### 2. Executive Notification SLA Matrix

| Incident Tier | Notification Recipients | Verbal / Instant Alert SLA | Formal Written Report Requirements |
| :--- | :--- | :--- | :--- |
| **Critical (S1)** | Head of Security & Compliance, CTO, CEO, Affected Domain Tech Leads, HR Department | **Within 15 minutes** direct phone escalation | Send written *S1 Security Incident Initial Report* **within 1 hour**; update progress every **2 hours** during response; deliver deep-dive forensic postmortem within 48 hours of full recovery. |
| **Major (S2)** | Head of Security & Compliance, CTO, Involved Domain Tech Lead, Platform Team Lead | **Within 30 minutes** via Feishu | Send written incident brief **within 4 hours**; complete postmortem summary within 3 business days of incident closure. |
| **Moderate / Minor (S3/S4)** | Head of Security & Compliance, Involved Department Head | Logged per on-call rotation | Consolidated into the monthly Security & Compliance executive report; do not disturb executives with ad-hoc emergency pages. |

#### 3. Legal Boundary on External Regulatory Reporting and Customer Communication
If an assessment confirms that a security incident impacts manufacturing customers' commercial data or natural persons' personal information, all matters concerning statutory reporting obligations and legal deadlines to external regulators (such as CAC or Public Security authorities), as well as legal liability determinations and formal security advisory letters to affected customers, are strictly prohibited from unauthorized external disclosure or written commitment by any engineer or sales staff. Specific determinations are governed exclusively by the latest official guidance issued by the Security & Compliance Department, the Data Protection Officer, and external legal counsel. [Pending HR/Legal confirmation]

---

### 5. Out of Scope / Related Policies

For adjacent security redlines, production outages, and endpoint security standards, refer to:
- Emergency handling for sudden production availability outages caused purely by software defects or hardware failures: *Production Incident On-Call, Response, and Postmortem Management Policy*.
- Enterprise data asset classification, confidential media special access approvals, and masking rules: *Enterprise Four-Tier Data Classification and Handling Matrix*.
- Corporate trade secret protection, physical anti-shoulder-surfing, and file transfer prohibitions: *Trade Secret Protection and Confidentiality Code of Conduct*.
- Monitoring and disciplinary accountability paths for unauthorized egress of R&D code to public AI tools: *R&D Code and Public AI Tool Compliance Redlines*.
- Employee workstation encryption baselines, antivirus policies, and loss wipe procedures: *Employee Corporate Endpoint Device Management and Security Baseline*.

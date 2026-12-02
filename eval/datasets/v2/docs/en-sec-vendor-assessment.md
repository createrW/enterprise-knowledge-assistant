> Document ID: ABCSEC-1006 (Simulated data, incorporated after reviewer review)

---
title: Third-Party System Integration and Supply Chain Partner Security Assessment Policy
category: Security & Compliance
audience: Order/Inventory/Settlement Domain Engineers, Sales & Customer Success Department, Security & Compliance Department
owner: Security & Compliance Department
version: 1
status: draft
---

This document defines the API authentication and IP allowlisting baselines, security assessment review checklist, and Data Protection Officer (DPO) joint sign-off admission workflow when `abc co,ltd`'s supply chain collaboration SaaS integrates with external manufacturing customers' ERP/WMS/TMS systems or adopts third-party commercial plugins and SDKs. This document does not cover RESTful and Kafka interface design details for internal microservice-to-microservice communication (see *Internal API Design and Security Governance Guide*), nor does it interpret breach indemnification legal clauses in commercial contracts. Engineers across Order/Inventory/Settlement domains, delivery staff in Sales & Customer Success, and reviewers in the Security & Compliance Department must strictly follow this policy.

---

### 1. External ERP/WMS/TMS Integration API Authentication and Network Isolation Baseline

When integrating with manufacturing customers or logistics partners, all external inbound and outbound interfaces must enforce strict security isolation boundaries to prevent the supply chain platform from becoming a pivot point for cyberattacks.

```
[External Partner ERP / WMS / TMS System]
             │
             ▼ (TLS 1.2+ / Static Egress IP Allowlist Check)
  [Alibaba Cloud WAF & Enterprise Perimeter API Gateway]
             │
             ▼ (HMAC-SHA256 Anti-Tamper Signature / mTLS + 300s Replay Protection)
  [Tenant Least-Privilege Check (Scope Isolation)]
             │
             ▼
  [Internal Dedicated Integration Adapter Layer (Adapter / ACL)] ──> Isolated translation into core domain services
```

#### 1. Mandatory Technical Security Standards for External Integrations

| Security Control Dimension | Mandatory Technical Standard | Compliant Positive Example | Non-Compliant Negative Example (Auto-Reject) |
| :--- | :--- | :--- | :--- |
| **Transport Layer Encryption** | HTTPS (TLS 1.2 or higher, TLS 1.3 preferred) mandatory; **mTLS mutual certificate authentication mandatory** for settlement and fund-reconciliation endpoints. | `https://openapi.abc-saas.com/v1/...`<br>Mutual verification of X.509 certificates | Providing plaintext `http://` callback URLs or disabling server certificate validation. |
| **Signing & Replay Protection** | Request headers must include `X-Timestamp` and random `X-Nonce`, with **HMAC-SHA256** signature over the payload using `AppSecret`; server timestamp skew tolerance is **$\pm 300$ seconds**, with Nonce deduplicated in Redis 7 for 5 minutes. | Requests permitted only after signature verification passes and timestamp delta is within 5 minutes. | Authenticating data sync solely via a static `?apiKey=123456` query parameter in the URL. |
| **Network IP Allowlist** | Partner's explicit **static public egress IP / CIDR** must be configured in the perimeter gateway and Alibaba Cloud WAF; **configuring `0.0.0.0/0` open access is strictly prohibited**. | Registering partner production gateway egress IP: `203.0.113.10/32`. | Leaving production gateway open to the entire internet permanently for debugging convenience. |
| **Least-Privilege Scope** | Issue granular per-endpoint `Scope` per least-privilege principles; a single partner account can only access its own `tenant_id` data. | Granting only `order:read` and `asn:write` endpoint permissions. | Issuing a super-integration token with full read/write access across all business domains for convenience. |
| **Credential Rotation Cycle** | Maximum validity of an external integration `AppSecret` is **180 calendar days**, with automated reminders 15 days before expiry for seamless rotation (7-day dual-Secret overlap). | Rotating Secrets periodically every 6 months via the platform console. | Using a single permanent credential pair for years after go-live without ever rotating it. |

---

### 2. Third-Party Plugin and External SDK Onboarding Compliance Checklist

When a business domain or customer project requires an external closed-source SDK, commercial plugin, or third-party SaaS service for e-signatures, bank-enterprise direct links, logistics tracking, or OCR recognition, **all items in the checklist below must be verified prior to project kickoff and code merge**:

| Item # | Assessment Check Item | Security & Compliance Review Criteria | Reviewing Department |
| :--- | :--- | :--- | :--- |
| **01** | **Vendor Security Posture** | Does the vendor hold valid business licenses and recognized security certifications (e.g., ISO 27001 / MLPS Level 3)? Has it suffered any major data breach in the past year? | Security & Compliance Department |
| **02** | **Outbound Network Behavior** | Does the SDK silently transmit device fingerprints, environment configs, or supply chain business data to unregistered external public IPs at runtime? | Platform Team + Security & Compliance Department |
| **03** | **Transit & Disk Masking** | Does data sent to third-party endpoints strictly follow "minimum necessary data"? Have unrelated customer real prices or sensitive bank account details been stripped? | Data Protection Officer (DPO) |
| **04** | **Dedicated Sandbox & Container Isolation** | Is the third-party binary or integration adapter deployed in an isolated Kubernetes namespace? **Is it guaranteed to have zero direct access to core production PG 15 and Redis?** | Platform Team SRE |
| **05** | **Circuit Breaking & Replaceability** | If the external third-party API times out ($> 3000\text{ ms}$) or goes down completely, does our core order/inventory critical path have fallback degradation without cascading failures? | Corresponding Domain Tech Lead |

- **[Mandatory]** **Dedicated Adapter Isolation**: Embedding unaudited external closed-source binary SDKs directly into core Order, Inventory, or Settlement domain main application processes is strictly prohibited. They must be deployed separately inside an edge sandbox Adapter microservice Pod, restricted by firewall rules to access only authorized external vendor domains.

---

### 3. Data Protection Officer (DPO) Joint Sign-Off Criteria and Approval SOP

Every request involving external system integration or third-party component adoption must be evaluated prior to development to determine whether mandatory joint sign-off from the Security & Compliance Department's **Data Protection Officer (DPO)** is triggered.

```
[Sales/CS or Domain R&D Submits Integration Request] ──> Feishu Approval Center "Third-Party System Integration Security Assessment"
                    │
                    ▼ (Within 4 business hours)
[Domain Tech Lead Review] ──> Verify API contract, ACL isolation & circuit-breaker fallback plan
                    │
                    ▼ (Triggers DPO joint sign-off condition?)
        ┌───────────┴───────────┐
        ▼ (Yes: within 2 bus. days) ▼ (No: Public L1 static integration only)
[DPO Dedicated Joint Sign-Off]     [Route directly to Platform Team for config]
        │ (Approved)
        ▼
[Platform Team Configures WAF Allowlist & Issues Sandbox Credentials] ──> Cut over to prod after integration test passes
```

#### Four Triggers Requiring Mandatory DPO Joint Sign-Off (Any Single Match Triggers)
1. **Transmitting L3/L4 Sensitive Data**: Integration request or response payloads contain unsanitized customer contact mobile numbers, settlement bank accounts, supplier purchase unit prices, rebate floor prices, or production inventory details;
2. **Proactive Outbound Data Push**: Actively transmitting stored business data or analytical outputs from our platform to an external third-party SaaS platform;
3. **Cross-Border / Overseas Integration**: Integrating with overseas ERP/WMS/TMS nodes of customers in Japan, South Korea, or other foreign regions;
4. **Adopting Closed-Source Commercial SDKs / Plugins**: Deploying or invoking external third-party closed-source components inside our systems.

- **Auto-Reject Redline**: If an external system refuses to support encrypted transport, refuses to restrict traffic to static egress IP allowlists, or demands direct read/write access to our production databases, the DPO will reject the request outright; forced provisioning is strictly prohibited.

---

### 4. Boundary Statement on Contractual Liability Caps and Breach Clauses

When executing commercial cooperation agreements, system integration addenda, and Data Processing Agreements (DPAs) with domestic or Japan/Korea manufacturing customers, external ERP/WMS integrators, or third-party commercial SDK vendors, the following core legal matters fall outside the decision-making authority of the R&D Center or Customer Success:
1. **Contractual liability caps** and **breach indemnification clauses** among partners for service outages, API failures, or data breaches;
2. **Joint and several indemnification recovery standards** and **force majeure exemption enforceability** when third-party service failures halt a client's production operations;
3. Governing legal bases for personal information processing and choice-of-law / jurisdiction clauses in cross-border integrations.

Project teams are strictly prohibited from making any written or substantive commitments regarding these commercial legal liability determinations via email, WeChat, or verbally. Specific terms are governed exclusively by the latest official guidance from the Security & Compliance Department, Sales & Customer Success legal review, and external legal counsel. [Pending HR/Legal confirmation]

---

### 5. Anomaly Blocking and Support Channels

1. **Emergency for Compromised Integration Credentials or Anomalous Bulk Scraping**:
   - Whenever monitoring alerts detect an external partner `AppKey` concurrently scraping large volumes of sensitive pricing or order data during off-business hours, the Security & Compliance Department 24/7 Incident Response Team (`@sec-incident-response`) is authorized to immediately revoke that credential and block its source IP allowlist within **10 minutes**, then coordinate with Customer Success to confirm with the customer whether an internal breach occurred.
2. **Standard Service Contacts**:
   - **DPO security assessment and joint sign-off inquiries**: Security & Compliance Department Data Protection Officer (Feishu direct ping: `@dpo-office (DPO)`)
   - **Gateway allowlist setup, mTLS certificate issuance, and sandbox requests**: Platform Team Gateway Support (Feishu group: `[Platform] Open Gateway & Integration Support`)

---

### 6. Out of Scope / Related Policies

For adjacent internal API standards, cross-border data interaction, and security incident procedures, refer to:
- Internal microservice RESTful API path design, Kafka event schemas, and anti-corruption layer standards: *Internal API Design and Security Governance Guide*.
- Dedicated cross-border interaction channels and compliance filings for manufacturing customers in Japan, South Korea, and overseas: *Cross-Border Business and Overseas Customer Data Compliance Interaction Guide*.
- Four-tier data classification criteria, storage encryption, and production masking matrix: *Enterprise Four-Tier Data Classification and Handling Matrix*.
- Customer-customizable plugin extension architecture across public cloud and on-premises dual-delivery versions: *Manufacturing Supply Chain SaaS On-Premises and Public Cloud Dual-Delivery Release Management Policy*.
- 24/7 on-scene containment and forensics workflow following external attacks or credential leaks: *24/7 Security Incident Classification, Emergency Response, and Handling SOP*.

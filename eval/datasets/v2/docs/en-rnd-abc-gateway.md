> Document ID: ABCRND-1005 (Simulated data, incorporated after reviewer sign-off)

---
title: Internal Enterprise LLM Gateway (abc-gateway) Usage Guide
category: AI
audience: R&D Center, Data Team, Product Department
owner: Platform Team
version: 1
status: draft
---

This document specifies the architectural positioning, backend model routing rules, API Key provisioning and rotation, concurrency and token quotas, and request auditing and security filtering standards for `abc co,ltd`'s internal unified Large Language Model gateway, `abc-gateway`. This document does not cover procurement rules or disciplinary penalties for external public commercial LLMs, nor does it cover the training and fine-tuning processes of specific LLM weights. All engineers in the R&D Center, Data Team members, Product Managers, and all business system developers integrating AI capabilities must strictly comply with this guide.

---

### 1. Gateway Positioning and Backend Model Capabilities

`abc-gateway` is a company-built unified enterprise LLM routing and secure access proxy deployed in the internal network environment of the Alibaba Cloud ACK cluster. The gateway exposes a unified RESTful API compatible with the OpenAI specification and is responsible for centralized authentication, load balancing, sensitive content filtering, quota metering, and access auditing.

```
[Client: IDE Plugin / R&D Microservices / Internal Tools]
                       │
                       ▼ (Internal HTTPS + Bearer Token Auth)
       ┌────────────────────────────────────┐
       │     Internal Gateway: abc-gateway  │
       │ (DLP Filtering / Metering / Audit) │
       └───────────────┬────────────────────┘
                       │
          ┌────────────┴────────────┐
          ▼                         ▼
┌───────────────────┐     ┌─────────────────────┐
│ Qwen Commercial   │     │ Self-Hosted Qwen2.5 │
│ API (Alibaba      │     │ (ACK GPU Nodes)     │
│ Cloud DashScope)  │     │ Code Completion /   │
│ General Reasoning │     │ Local Deployment    │
│ / Long Context    │     │                     │
└───────────────────┘     └─────────────────────┘
```

#### 1. Gateway Base Networking and Integration Standards
- **Unified Internal Endpoint**: `https://llm-gateway.abc-internal.com/v1`
- **Protocol Standard**: HTTPS / TLS 1.3, supporting Server-Sent Events (SSE) streaming.
- **API Compatibility Specification**: Standard compatibility with `/v1/chat/completions`, `/v1/completions`, and `/v1/embeddings`.

#### 2. Backend Model Capabilities and Selection Guide

| Model ID | Underlying Source & Deployment Location | Core Strengths | Applicable Business Scenarios | Per-Request Context Window | Data Security Tier Restrictions |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `qwen2.5-coder-32b` | Maintained by Chengdu Data Team<br>Deployed on dedicated Alibaba Cloud ACK GPU nodes | Code completion, function generation, syntax fixes, offline low-latency responses | Daily IDE coding assistance for R&D, GitLab CI static code check assistance, test script generation | 32K Tokens | Permitted for L1 (Public) and L2 (Internal) data; L3 (Restricted) data must be masked/redacted first |
| `qwen-plus` | Alibaba Cloud DashScope Public Cloud API<br>Dedicated leased-line connection centrally managed by Platform Team | Strong logical reasoning for complex tasks, cross-domain business rule analysis, architecture proposal drafting | Product Requirements Document (PRD) initial drafting, multilingual translation, complex SQL optimization assistance | 128K Tokens | Restricted to L1 (Public) and L2 (Internal) data; **strictly prohibited from passing unmasked customer supply chain business details** |
| `qwen-turbo` | Alibaba Cloud DashScope Public Cloud API | High concurrency, ultra-low latency, cost-effective | Internal knowledge base Retrieval-Augmented Generation (RAG) summarization, automatic Jira ticket classification, format conversion | 128K Tokens | Restricted to L1 (Public) and L2 (Internal) data |

---

### 2. API Key Lifecycle and Provisioning Workflow

Gateway credentials are divided into two categories—"Personal Developer Token" and "Business System Service Key"—and mixing the two is strictly prohibited.

```
[Applicant Submits Feishu Ticket]
        │
        ├──> [Personal Token] ──> Direct Team Lead Approval (2 business hours) ──> Automated Issuance by Platform Team
        │
        └──> [System Service Key] ──> Domain Tech Lead Approval ──> Platform Team Gateway SRE Review (4 business hours) ──> Encrypted Issuance via KMS
```

#### 1. Credential Classification and Configuration Standards
- **Personal Developer Token**: Bound to an employee ID and strictly limited to personal local development environments (such as internal AI plugins in VS Code / IntelliJ) for coding assistance and Q&A. Limited to 1 token per employee.
- **Business System Service Key**: Bound to specific microservice applications across the Order, Inventory, or Settlement domains, injected into Pod environment variables via Kubernetes Secrets. Hardcoding keys in GitLab repository code is strictly prohibited.

#### 2. Application Approval SLAs
- **Application Channel**: Feishu Approval Center -> "IT System Access Request" -> "abc-gateway Access Credentials".
- **Approval Owners**: Corresponding Domain Tech Lead + Platform Team Gateway Owner.
- **Delivery SLA**: Standard tickets are delivered within **4 business hours**; urgent production requests receive a response within **1 hour**.

#### 3. Credential Rotation and Revocation Standards
- **Mandatory Rotation Cycle**: Business System Service Keys have a default validity period of **90 calendar days**.
- **Dual-Key Smooth Transition (Grace Period)**: The gateway supports an active/standby dual-key mechanism. During rotation, the old key retains a **7-calendar-day** grace period. Once the new key takes effect and production traffic has switched over without errors, the old key is automatically revoked.
- **Employee Offboarding Sync**: At 18:00 on an employee's departure date, their Personal Token is automatically revoked along with their unified corporate account.

---

### 3. Concurrency Limits, Rate Limiting / Circuit Breaking, and Token Quota Management

To keep public cloud token costs controllable and ensure stable operation of the local GPU compute cluster, the gateway enforces strict tiered rate limiting and quota controls.

#### 1. Default Quota Tiers

| Credential Type | Default Concurrency | Rate Limit (RPM) | Daily Token Consumption Baseline | Overage Handling Policy |
| :--- | :--- | :--- | :--- | :--- |
| **Personal Developer Token** | 2 | 20 req/min | 100,000 Tokens / day | Rate-limited upon exceeding daily limit; automatically resets at 00:00 the next day |
| **Test Environment Business Key** | 5 | 60 req/min | 500,000 Tokens / day | Returns HTTP 429 upon overage; requires a ticket for a temporary quota increase |
| **Staging / Production Service Key** | Allocated per architecture review (baseline: 20) | 300 req/min | Managed via dynamic monthly budget pool | Automatically triggers alerts and activates elastic quota pool to prevent disruption to core business |

#### 2. Rate Limit Response Standard
When client request rates exceed limits, the gateway immediately returns HTTP `429 Too Many Requests` and specifies the retry wait time in both the response headers and payload:
```json
HTTP/1.1 429 Too Many Requests
Content-Type: application/json
Retry-After: 15

{
  "error": {
    "code": "rate_limit_exceeded",
    "message": "Requests per minute limit exceeded. Please retry after 15 seconds.",
    "current_usage": 21,
    "limit": 20
  }
}
```

#### 3. Circuit Breaking and Self-Healing Mechanisms
- **Cloud API Fault Circuit Breaking**: When the Alibaba Cloud DashScope API experiences 5 consecutive 5xx errors or request latency exceeds 5000ms, the gateway opens the circuit breaker for the Qwen route for 30 seconds.
- **Fallback Degradation**: During circuit-open periods, for workloads marked as degradable (such as daily code explanation or document summarization), the gateway automatically and seamlessly fails over requests to the locally self-hosted `qwen2.5-coder-32b`; non-degradable requests immediately return `503 Service Unavailable`.

---

### 4. Access Log Retention and Security Compliance Auditing

In accordance with the *Enterprise Four-Tier Data Classification and Handling Matrix*, the gateway deploys security inspection and full-coverage audit probes across both request and response pipelines.

#### 1. Pre-Request Sensitive Data Interception and Filtering
- The gateway reverse proxy layer enforces a Data Loss Prevention filter module (DLP Filter).
- **Interception Rules**: If a request prompt is detected to contain plaintext bank account numbers, national ID numbers, AWS/Alibaba Cloud AK/SK credentials, or database password fields, the gateway blocks the request immediately and writes an audit log:
  ```json
  HTTP/1.1 400 Bad Request
  Content-Type: application/json

  {
    "error": {
      "code": "sensitive_data_violation",
      "message": "Request blocked by DLP: Potential L3/L4 confidential credentials detected in prompt."
    }
  }
  ```

#### 2. Audit Log Fields and Retention
The gateway generates structured audit logs for all invocations and pushes them in real time to Loki and the audit database:
- **Logged Fields**: Invocation timestamp, AppID / Employee ID, client internal IP, requested model name, prompt token count, completion token count, API response latency, and HTTP status code.
- **Data Masking**: Specific prompt contents are **truncated by default and never printed in full plaintext** in logs; only a hash signature of the first 50 characters is recorded.
- **Retention Period**: Gateway security audit logs are retained in internal read-only storage for at least **180 calendar days** for spot checks by the Security & Compliance Department.

#### 3. Code of Conduct
- **[Mandatory]** Engineers are strictly prohibited from deploying a Personal Token on shared microservice nodes to serve external/production traffic.
- **[Mandatory]** Disabling TLS certificate verification in client code or bypassing the gateway by hardcoding external commercial LLM API keys is strictly prohibited.
- **[Recommended]** When calling streaming endpoints, clients across all domains should implement proper disconnect/reconnect handling and packet framing logic to prevent leaking underlying connection pools on abnormal terminations.

---

### 5. Common Error Handling and Support Channels

| Error Code / Symptom | Common Root Cause | Resolution & Responsible Owner |
| :--- | :--- | :--- |
| **`401 Unauthorized`** | Malformed key, revoked key, or expired past the 90-day validity period | Verify that the `Authorization: Bearer <key>` header is correct; submit a rotation request in Feishu if expired. |
| **`403 Forbidden`** | The current account is not provisioned for the requested model | Confirm the approved model scope; accessing higher-tier Qwen models requires Domain Tech Lead co-approval to expand permissions. |
| **`429 Too Many Requests`** | Concurrency limit triggered or daily token quota exhausted | Check whether the client has an infinite retry loop; if a business quota increase is needed, submit a Feishu ticket for approval by the On-Call SRE in the Platform Team. |
| **`502 Bad Gateway`** | Local ACK GPU container node OOM or model process restart | Check the gateway monitoring dashboard; Data Team MLOps engineers will investigate GPU VRAM and instance health. |

- **Platform Service Support**: Platform Team SRE (`[Platform] Enterprise LLM Gateway Support` Feishu group)
- **Model & Algorithm Support**: Chengdu Data Team Model & Algorithm Team (Feishu contact: `@data-model-serving-oncall`)
- **Security & Compliance Inquiries**: Security & Compliance Department (Feishu contact: `@dpo-office`)

---

### 6. Out of Scope for This Document

For adjacent AI compliance and coding standards, refer to the related documents:
- Compliance red lines and boundaries for sending code to external AI tools: *Compliance Red Lines for R&D Code and Public AI Tools*.
- Enterprise data asset classification and production sensitive data masking standards: *Enterprise Four-Tier Data Classification and Handling Matrix*.
- Human review responsibilities and release gates for AI-generated code and copy: *AI-Assisted Outputs (Code & Copy) Review and Accountability Policy*.
- Procurement evaluation and privacy/security sign-off for external commercial AI tools: *Third-Party AI Tool and External Model Procurement Evaluation Criteria*.

> Document ID: ABCRND-1004 (Simulated data, incorporated after reviewer sign-off)

---
title: Internal API Design and Security Governance Guide
category: Business Delivery
audience: R&D Engineers (Order/Inventory/Settlement/Data Domains), Architecture Review Board
owner: R&D Center (Architecture Review Board)
version: 1
status: draft
---

This document defines the RESTful API path and response format standards, domain-partitioned error code definitions, Kafka asynchronous event envelope and idempotent consumption requirements, unidirectional dependency and Anti-Corruption Layer (ACL) rules across the Order, Inventory, and Settlement domains, and sensitive data masking rules for API responses across internal microservices at `abc co,ltd`. This document does not cover onboarding security assessment workflows for external manufacturing customers' ERP/WMS systems, nor does it cover physical PostgreSQL table creation and index optimization details. R&D engineers in the Order, Inventory, Settlement, and Data domains as well as Architecture Review Board members must strictly enforce this guide.

---

### 1. RESTful API Design and Unified Response Standards

All internal HTTP/JSON endpoints and those exposed to the frontend gateway must follow unified semantics, eliminating ad-hoc endpoint naming, inconsistent success/failure codes, and raw exception stack traces.

#### 1. URI Path and Method Specification

| Standard Item | Mandatory Convention | Compliant Examples | Prohibited Anti-Patterns |
| :--- | :--- | :--- | :--- |
| **Path Structure** | `/api/v<version>/<domain>/<resources>`<br>All-lowercase English plural nouns, words separated by hyphens `-` (kebab-case). | `/api/v1/order/purchase-orders`<br>`/api/v1/inventory/stock-locks` | `/api/v1/getOrderList`<br>`/api/order/Purchase_Order` |
| **HTTP Verb Semantics** | • `GET`: Query (idempotent, no side effects)<br>• `POST`: Create resource or trigger non-idempotent state action<br>• `PUT` / `PATCH`: Full / partial update<br>• `DELETE`: Trigger logical soft delete | `POST /api/v1/order/purchase-orders/{id}/confirm` | Using a `GET` request to cancel an order or deduct inventory. |
| **Pagination Upper Bound** | All list query endpoints must enforce pagination, defaulting to `pageSize=20`, with a **hard upper limit of `pageSize <= 100`**. | `?page=1&pageSize=50` | Allowing `pageSize=999999`, causing service memory OOM. |

#### 2. Unified JSON Response Envelope Standard
Regardless of whether a business operation succeeds or fails, the HTTP response body must use a unified JSON envelope and expose the OpenTelemetry `trace_id` (enabling frontend and Ops correlation across Loki/Jaeger):

```json
// Successful response example (HTTP 200 OK)
{
  "code": "0",
  "message": "ok",
  "data": {
    "order_id": "ORD20261130001",
    "status": "CONFIRMED"
  },
  "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736",
  "timestamp": "2026-11-30T08:30:00.123Z"
}
```

#### 3. Domain-Partitioned Structured Error Code Ranges
- **[Mandatory]** Returning raw database SQL errors or Java/Go exception stack trace details directly in the `message` field is prohibited (to prevent leaking table names, internal file paths, or system architecture details).

| Error Code Range | Responsible Domain | Typical Error Code Examples | Corresponding HTTP Status Code |
| :--- | :--- | :--- | :--- |
| **`0`** | System General Success | `0` (`ok`) | `200` / `201` |
| **`ORD-10000 ~ 19999`** | Order Collaboration Domain | `ORD-10409`: Order status does not allow duplicate confirmation | `400` / `409` / `422` |
| **`INV-20000 ~ 29999`** | Inventory Visibility Domain | `INV-20011`: Insufficient available safety stock; stock lock failed | `409` / `422` |
| **`STL-30000 ~ 39999`** | Reconciliation & Settlement Domain | `STL-30105`: Supplier settlement billing period is locked; modification prohibited | `403` / `409` |
| **`COM-90000 ~ 99999`** | Common Auth / Gateway | `COM-90401`: Unauthenticated<br>`COM-90403`: Unauthorized cross-tenant resource access<br>`COM-90429`: Gateway rate limit triggered | `401` / `403` / `429` / `500` |

---

### 2. Kafka Asynchronous Message Format and Idempotent Consumption Standards

Non-real-time strong-consistency interactions across business domains uniformly use Kafka event-driven communication to ensure fault isolation across domains so they cannot cascade-fail each other.

#### 1. Topic Naming and Standard Message Envelope Format
- **Topic Naming Convention**: `<env>.<domain>.<entity>.<event>` (e.g., `prod.order.purchase.confirmed`).
- **Mandatory Standard JSON Envelope Fields**:
  ```json
  {
    "event_id": "7f9c24e8-3a1b-4c5d-8e6f-1a2b3c4d5e6f",  // Globally unique UUID for consumer-side idempotent deduplication
    "event_type": "order.purchase.confirmed",
    "version": "1.0",
    "tenant_id": "T_MFG_0088",
    "occurred_at": "2026-11-30T08:30:00.123Z",
    "payload": {
      "order_no": "PO20261130088",
      "total_amount": "158000.0000"
    }
  }
  ```
  *Note: OpenTelemetry `traceparent` must also be injected into the Kafka Record Header.*

#### 2. Consumer Idempotency and Dead-Letter Retry Requirements
- **[Mandatory] Idempotent Consumption**: In distributed environments, Kafka provides "at-least-once" delivery semantics, meaning network retransmissions can cause duplicate message consumption. **No consumer may assume a message is delivered only once**; deduplication must be performed within a local transaction using `event_id` (for example, creating a primary key or unique index on a local PostgreSQL deduplication table `mq_consumed_log(event_id)`, and continuing business updates only if the insert succeeds).
- **Retry and Dead-Letter Queue (DLQ) Mechanism**:
  - When transient exceptions occur during consumption, execute up to **3 exponential backoff retries** (intervals: 10s / 30s / 120s);
  - Messages that still fail after 3 retries are automatically routed to the corresponding dead-letter queue `<topic>.dlq` and immediately trigger an alert (P2/P1) for manual investigation and replay by that domain's on-call engineer. Blocking the partition consumption offset is strictly prohibited.

---

### 3. Core Business Domain Dependency Topology and Anti-Corruption Layer (ACL) Rules

The Order Collaboration, Inventory Visibility, Reconciliation & Settlement, and Data domains must strictly enforce unidirectional, clean architectural dependency boundaries to eliminate circular call deadlocks.

```
             ┌──(1. Sync stock reservation/deduction, timeout ≤ 1000ms)──┐
             ▼                                                           │
    [Inventory Domain (Inventory)]                               [Order Domain (Order)]
                                                                         │
             ┌──(2. Async Kafka Event: OrderConfirmed)───────────────────┘
             ▼
    [Settlement Domain (Settlement)]
             │
             ▼ (3. Read-only replica / CDC subscription; reverse dependency by business domains strictly prohibited)
    [Data Team (Data Warehouse / BI / Algorithms)]
```

#### 1. Ironclad Rules for Inter-Domain Calls
- **[Mandatory] Reverse Calls and Circular Dependencies Prohibited**:
  - The Order domain may synchronously call the Inventory domain's stock-locking API, but **the Inventory domain is strictly prohibited from calling back into the Order domain via any synchronous RPC**;
  - The Settlement domain receives order completion updates by subscribing to Kafka events; **the Settlement domain is strictly prohibited from making synchronous blocking calls to Inventory or Order APIs in the core reconciliation flow**;
  - Business domains are strictly prohibited from synchronously calling reporting or algorithm services owned by the Data Team (Chengdu) on critical transaction paths.
- **[Mandatory] Synchronous Timeouts and Circuit Breaking**: All cross-microservice synchronous calls must explicitly configure connection and read timeouts (**capped at $\le 1000\text{ ms}$**; infinite default timeouts are prohibited) and configure Sentinel/Resilience4j circuit breakers.

#### 2. Anti-Corruption Layer (ACL) Standard
- When an upstream domain's (e.g., Order domain) data model or API fields change, downstream caller domains (e.g., Settlement domain) must not mix upstream DTO objects directly into their own core domain logic or database persistence models;
- Translation from external models to internal domain models, exception wrapping, and default value fallbacks must be isolated in a dedicated `acl/` directory layer within the codebase.

---

### 4. API Security Authentication and Sensitive Data Masking on Responses

In accordance with the *Enterprise Four-Tier Data Classification and Handling Matrix*, manufacturing customers' supplier quotes, bank accounts, and contacts are L3 (Restricted) / L4 (Confidential) core data and must be strictly hardened at the API response layer.

#### 1. Preventing Horizontal/Vertical Privilege Escalation (IDOR Defense Rule)
- **[Mandatory] Trusted Source for Tenant Isolation**: For multi-tenant public cloud SaaS APIs, the backend's resolution of the current request's `tenant_id` **must originate solely from the JWT Token / Auth Context validated by the internal gateway**. Directly trusting and using a `tenant_id` parameter passed in the client HTTP Query/Body to construct SQL is strictly prohibited.

#### 2. Sensitive Field API Response Masking Rules

| Sensitive Business Data Category | Data Classification | Mandatory API Response Masking Rule | Privileged Full-View Release Condition |
| :--- | :--- | :--- | :--- |
| **Supplier Settlement Bank Account** | L4 (Confidential) | Default list and non-finance detail endpoints must return masked values: `**** **** **** 8892` (last 4 digits only). | Restricted to Settlement Reviewer roles holding the fine-grained `stl:bank_account:read_full` permission; each click requires secondary verification and writes an audit log. |
| **Manufacturing Supplier Base Price / Rebate Discount** | L4 (Confidential) | Query endpoints serving warehouse operators or general logistics coordinators **must force unit price and discount fields to `null` or `"***"`**, and must never leak them in hidden frontend payload fields. | Real `NUMERIC` values are returned only to Procurement Lead and Settlement Specialist roles. |
| **Business Contact Phone Number** | L3 (Restricted) | List and export preview endpoints mask to `138****1234` by default. | Only the assigned order coordinator may trigger the "Click to View Full Number" API on the detail page after order confirmation, generating a per-access audit record. |

---

### 5. Exception Handling and Collaboration Channels

- **API Contract Incompatibility or Cross-Domain Deadlock Arbitration**: When two business domains disagree on API field evolution or sync/async boundaries, escalate to the Wednesday afternoon "Architecture Review Board (ARB)" for arbitration (Feishu group: `[Architecture] ARB Architecture Review Board`).
- **Kafka Dead-Letter Queue Anomalies or Backlog**: Contact the Platform Team middleware on-call engineer for troubleshooting and data replay (Feishu group: `[Platform] Storage & Middleware Support`).
- **API Privilege Escalation Vulnerabilities or Plaintext Sensitive Field Leaks**: Report to the Security & Compliance Department within 15 minutes (Feishu: `@sec-incident-response`).

---

### 6. Out of Scope for This Document

For adjacent external system integration security, storage design, and architecture review procedures, see:
- API authentication, allowlisting, and security assessment for external manufacturing partner ERP/WMS/TMS integrations: *Third-Party System Integration and Supply Chain Partner Security Assessment Standard*.
- Architecture Review Board (ARB) submission process and Architecture Decision Record (ADR) archiving: *Architecture Review Board (ARB) Operations and Architecture Decision Record (ADR) Standard*.
- PostgreSQL 15 storage modeling, Redis 7 key conventions, and read/write splitting: *PostgreSQL 15 and Redis Storage Design and Change Standard*.
- Production four-tier data classification criteria and encrypted transmission standards: *Enterprise Four-Tier Data Classification and Handling Matrix*.
- OpenTelemetry trace context propagation and Kafka Header injection details: *Production Observability Integration and Alert Tiering Governance Guide*.

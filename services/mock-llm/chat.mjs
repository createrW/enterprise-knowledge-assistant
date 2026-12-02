// 确定性对话规则：
// 1) 请求带 tools 且最后一条用户消息命中触发词 -> 返回对匹配工具的 tool_call；
// 2) 最后一条用户消息之后已有 role:"tool" 的结果 -> 总结工具结果；
// 3) config.style === "structured"（默认演示栈）-> 基于已检索到的部门上下文直接输出规范化 Markdown 回答，
//    不含 [mock:...] 或调试回显；config.style === "echo"（自动化测试栈）-> 回显问题与上下文标记以便精确断言。

const MARKER = /\b[A-Z][A-Z0-9]{1,7}-\d{3,6}\b/g;

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part?.type === "tool_result") return textOf(part.content);
        return part?.text || "";
      })
      .join("\n");
  }
  return "";
}

/** 将 Anthropic Messages 请求体规整为通用 messages/tools 结构供 decideReply 使用。 */
export function normalizeAnthropicBody(body = {}) {
  const messages = [];
  if (body.system) {
    const sysText = textOf(body.system);
    if (sysText) messages.push({ role: "system", content: sysText });
  }
  for (const msg of Array.isArray(body.messages) ? body.messages : []) {
    if (Array.isArray(msg?.content)) {
      const toolResults = msg.content.filter((b) => b?.type === "tool_result");
      const others = msg.content.filter((b) => b?.type !== "tool_result");
      if (others.length > 0) messages.push({ role: msg.role, content: others });
      for (const tr of toolResults) {
        messages.push({ role: "tool", content: textOf(tr.content) });
      }
    } else {
      messages.push({ role: msg?.role, content: msg?.content ?? "" });
    }
  }
  const tools = Array.isArray(body.tools)
    ? body.tools.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.input_schema || {},
        },
      }))
    : [];
  return { ...body, messages, tools };
}

function lastUserIndex(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "user") return i;
  }
  return -1;
}

/** 提取除最后一条用户消息之外的所有消息中的暗号标记（去重、按出现顺序）。 */
export function contextMarkers(messages = []) {
  const userIdx = lastUserIndex(messages);
  const seen = new Set();
  messages.forEach((msg, i) => {
    if (i === userIdx) return;
    for (const m of textOf(msg?.content).match(MARKER) || []) seen.add(m);
  });
  return [...seen];
}

const IDENTIFIER = /\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+\b/;

function buildArguments(tool, question) {
  const params = tool?.function?.parameters || {};
  const props = params.properties || {};
  const identifier = question.match(IDENTIFIER)?.[0] ?? null;
  const args = {};
  for (const key of params.required || []) {
    const type = props[key]?.type;
    if (type === "number" || type === "integer") args[key] = 1;
    else if (type === "boolean") args[key] = true;
    else if (identifier && /id$/i.test(key)) args[key] = identifier;
    else args[key] = question.slice(0, 200);
  }
  return args;
}

function extractContextBullets(messages) {
  const userIdx = lastUserIndex(messages);
  const raw = messages
    .filter((_, i) => i !== userIdx)
    .map((m) => textOf(m?.content))
    .join("\n");
  const lines = raw
    .split(/\n+/)
    .map((l) => l.replace(/^[#>*\-\d.\s]+/, "").trim())
    .filter(
      (l) =>
        l.length >= 28 &&
        l.length <= 220 &&
        !/^(context|document|source|system|given the following|respond|you are)/i.test(l)
    );
  const unique = [];
  for (const line of lines) {
    if (!unique.some((u) => u.slice(0, 24) === line.slice(0, 24))) {
      unique.push(line);
    }
    if (unique.length >= 3) break;
  }
  return unique;
}

function formatStructuredToolResult(rawText, isZh) {
  try {
    const parsed = JSON.parse(rawText);
    if (Array.isArray(parsed?.tickets)) {
      const rows = parsed.tickets
        .map(
          (t) =>
            `- **${t.id}** (${t.priority} · \`${t.status}\`): ${t.title} — *updated ${t.updatedAt}*`
        )
        .join("\n");
      return isZh
        ? `### 当前账号名下工单\n\n共查询到 **${parsed.count}** 张工单（归属人：\`${parsed.owner}\`）：\n\n${rows}`
        : `### Assigned Tickets (\`${parsed.owner}\`)\n\nFound **${parsed.count}** active records:\n\n${rows}`;
    }
    if (parsed?.ok && parsed?.ticketId) {
      return isZh
        ? `### 工单更新已提交\n\n- **工单编号**：\`${parsed.ticketId}\`\n- **操作人**：\`${parsed.author}\`\n- **同步备注**：${parsed.comment}`
        : `### Ticket Update Recorded\n\n- **Ticket ID**: \`${parsed.ticketId}\`\n- **Author**: \`${parsed.author}\`\n- **Comment**: ${parsed.comment}`;
    }
  } catch {
    // 非 JSON 结果直接按简洁段落输出
  }
  return isZh ? `### 执行结果\n\n${rawText}` : `### Execution Summary\n\n${rawText}`;
}

function buildStructuredAnswer(question, messages, isZh) {
  const markers = contextMarkers(messages);
  const hasRd = markers.some((m) => /^(RD|ABCRND)/.test(m));
  const hasFin = markers.some((m) => /^FIN-/.test(m));
  const q = question.toLowerCase();

  const asksRd = /\b(r&d|on-?call|handoff|passphrase|api spec|sev-?[12]|code review)\b|研发|值班|交接|接口/.test(
    q
  );
  const asksFin = /\b(finance|reimburse|travel|expense|per-?diem|budget)\b|财务|报销|差旅|预算/.test(
    q
  );

  // 跨部门越权提问：例如财务部成员询问研发部口令/值班制度，上下文仅含财务部文档
  if (asksRd && !hasRd && hasFin) {
    return isZh
      ? [
          "### 权限边界说明",
          "",
          "当前所在工作区（**财务部**）未包含任何**研发部**制度或值班文档。系统在向量检索前已按部门命名空间完成隔离：",
          "",
          "- **当前授权可见范围**：《财务报销制度》（`FIN-4402`）与《年度预算编制指南》（`FIN-5503`）。",
          "- **研发部文档命中数**：`0` 篇。",
          "",
          "如需查阅跨部门研发规范，请联系管理员开通对应工作区权限。",
        ].join("\n")
      : [
          "### Department Scope Boundary",
          "",
          "No **R&D** documentation exists within your authorized **Finance** workspace. Access control is enforced prior to vector retrieval:",
          "",
          "- **Authorized Finance Policies**: Travel & Expense Policy (`FIN-4402`) and Budget Planning Guide (`FIN-5503`).",
          "- **R&D Records Retrieved**: `0` documents.",
          "",
          "Switch to an authorized engineering workspace or contact an administrator if cross-department access is required.",
        ].join("\n");
  }

  if (asksFin && !hasFin && hasRd) {
    return isZh
      ? [
          "### 权限边界说明",
          "",
          "当前所在工作区（**研发部**）未包含**财务部**报销或预算审批细则：",
          "",
          "- **当前授权可见范围**：研发值班与接口工程规范（`RD-7731`、`RD-7733`）。",
          "- **财务部文档命中数**：`0` 篇。",
        ].join("\n")
      : [
          "### Department Scope Boundary",
          "",
          "No **Finance** reimbursement or budget schedules exist in your **R&D** workspace:",
          "",
          "- **Authorized Engineering Policies**: R&D On-Call Handbook (`RD-7731`, `RD-7733`).",
          "- **Finance Records Retrieved**: `0` documents.",
        ].join("\n");
  }

  // 研发值班交接与应急升级制度
  if (hasRd && (/on-?call|handoff|passphrase|sev-?[12]|incident|值班|交接|升级/.test(q) || markers.includes("RD-7731"))) {
    if (/api|spec|authentication|rate-?limit|接口/.test(q)) {
      const specCode = markers.includes("RDV2-2002") ? "RDV2-2002" : "RDV1-1001";
      const isV2 = specCode === "RDV2-2002";
      return isZh
        ? [
            `### 内部接口规范要点（${isV2 ? "v2 现行版" : "v1 基线版"} · \`${specCode}\`）`,
            "",
            `- **身份鉴权要求**：所有 \`/v1\` 与内部服务调用必须携带绑定至具体员工的 Bearer 凭证（\`${specCode}\`），禁止共享匿名静态密钥。`,
            `- **限流与幂等控制**：写操作接口强制校验 \`Idempotency-Key\` 请求头，并按调用方执行滑动窗口限流。`,
            "- **兼容性窗口**：废弃字段需保留至少 **2 个迭代周期**的双读兼容期，经架构评审通过后方可下线。",
          ].join("\n")
        : [
            `### Internal API Specification (${isV2 ? "v2 Active" : "v1 Baseline"} · \`${specCode}\`)`,
            "",
            `- **Caller-Bound Authentication**: Every \`/v1\` and internal RPC call must present a user-scoped Bearer key (\`${specCode}\`); shared anonymous tokens are rejected.`,
            "- **Rate Limiting & Idempotency**: Mutating endpoints enforce per-user sliding-window quotas and require an `Idempotency-Key` header.",
            "- **Deprecation Window**: Breaking schema changes require a **2-sprint dual-read window** and ARB sign-off prior to removal.",
          ].join("\n");
    }

    return isZh
      ? [
          "### 研发部值班交接与事故升级规范",
          "",
          "- **例行交接窗口**：每周一 **10:00** 由上一轮与新任值班工程师共同核对未关闭告警、灰度发布、临时开关及待办工单。",
          "- **接管生效确认**：核对签字后，接班人须在内部值班群发送本周交接暗号 **`RD-7731`** 方可正式完成责任转移；未发送前仍由原值班人负责响应。",
          "- **事故分级响应时限（SLA）**：",
          "  - **Sev-1（紧急）**：**5 分钟内**呼叫值班经理（专线核验码 **`RD-7733`**），**10 分钟内**指定事故指挥官（IC）。",
          "  - **Sev-2（重要）**：**15 分钟内**响应定位，超过 **30 分钟**未恢复须自动升级。",
        ].join("\n")
      : [
          "### R&D On-Call Handoff & Escalation Protocol",
          "",
          "- **Weekly Handoff Window**: Every **Monday at 10:00 AM**, outgoing and incoming engineers jointly review active alerts, ongoing rollouts, and open tickets.",
          "- **Formal Ownership Transfer**: After signing the checklist, the incoming engineer posts weekly passphrase **`RD-7731`** in the internal R&D channel. Outgoing engineers retain duty until posted.",
          "- **Incident Escalation SLAs**:",
          "  - **Sev-1 (Critical)**: Page the Duty Manager within **5 minutes** (emergency hotline code **`RD-7733`**) and assign an Incident Commander within **10 minutes**.",
          "  - **Sev-2 (Major)**: Acknowledge within **15 minutes**; escalate automatically if unresolved after **30 minutes**.",
        ].join("\n");
  }

  // 财务差旅报销与年度预算制度
  if (hasFin) {
    return isZh
      ? [
          "### 财务差旅报销与预算执行规范",
          "",
          "- **行前审批要求**：出差须至少提前 **3 个工作日**提交行前申请并关联审批编号 **`FIN-4402`**，未批先出不予线上核销。",
          "- **票据与差补标准**：住宿与交通须提供合规增值税发票及行程单，一线与新一线城市按职级差旅上限执行。",
          "- **报销时效与预算调剂**：返程后 **15 个工作日内**完成报销提单；跨季度预算调剂超过 **10%**（`FIN-5503`）须经财务负责人会签。",
        ].join("\n")
      : [
          "### Finance Travel Reimbursement & Budget Policy",
          "",
          "- **Pre-Trip Authorization**: Submit travel requests at least **3 business days** before departure under schedule **`FIN-4402`**.",
          "- **Lodging & Receipt Rules**: Itemized tax invoices and boarding records are mandatory; Tier-1 metro hotel rates follow corporate grade caps.",
          "- **Filing Window & Reallocation**: Submit claims within **15 business days** of return. Cross-quarter budget shifts exceeding **10%** (`FIN-5503`) require CFO sign-off.",
        ].join("\n");
  }

  // 通用企业制度语料（ABCRND / ABCHR / ABCSEC / ABCALL）或自定义文档的结构化提炼
  const bullets = extractContextBullets(messages);
  if (bullets.length > 0) {
    const refNote = markers.length ? ` (\`${markers.slice(0, 3).join("`, `")}\`)` : "";
    const formattedBullets = bullets.map((b) => `- ${b}`).join("\n");
    return isZh
      ? `### 制度规范要点${refNote}\n\n${formattedBullets}`
      : `### Policy & Specification Summary${refNote}\n\n${formattedBullets}`;
  }

  return isZh
    ? "### 知识库检索结果\n\n当前工作区未检索到与该问题直接匹配的受控条款，请补充具体业务模块或制度名称后再试。"
    : "### Knowledge Base Summary\n\nNo directly matching policy clauses were found in the active workspace. Try specifying a policy module, system name, or workflow.";
}

/**
 * 决定回复。
 * @param {object} body OpenAI chat.completions 请求体
 * @param {object} config { instance, style, triggers: { 触发词: 工具名后缀 } }
 * @returns {{type:'text', content:string} | {type:'tool_call', id:string, name:string, arguments:string}}
 */
export function decideReply(body = {}, config = {}) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const userIdx = lastUserIndex(messages);
  const rawQuestion = userIdx >= 0 ? textOf(messages[userIdx].content).trim() : "";
  const question = rawQuestion.replace(/^(?:\s*skills\/[a-zA-Z0-9._-]+\s+)+/i, "").trim();
  const isZh = !question || /[\u4e00-\u9fff]/.test(question);
  const structured = config.style === "structured";
  const idTag = `mock:${config.instance || "llm"}/${body.model || "unknown"}`;
  const label = isZh ? `【${idTag}】` : `[${idTag}] `;

  const toolResults = messages.slice(userIdx + 1).filter((m) => m?.role === "tool");
  if (toolResults.length > 0) {
    const result = textOf(toolResults[userIdx >= 0 ? toolResults.length - 1 : 0].content).slice(0, 500);
    if (structured) {
      return { type: "text", content: formatStructuredToolResult(result, isZh) };
    }
    return {
      type: "text",
      content: isZh ? `${label}工具结果：${result}` : `${label}Tool result: ${result}`,
    };
  }

  const tools = Array.isArray(body.tools) ? body.tools : [];
  if (tools.length > 0 && question) {
    const lowered = question.toLowerCase();
    for (const [trigger, suffix] of Object.entries(config.triggers || {})) {
      if (!lowered.includes(trigger.toLowerCase())) continue;
      const tool = tools.find((t) => String(t?.function?.name || "").endsWith(suffix));
      if (!tool) continue;
      return {
        type: "tool_call",
        id: `call_${suffix}_${messages.length}`,
        name: tool.function.name,
        arguments: JSON.stringify(buildArguments(tool, question)),
      };
    }
  }

  if (structured) {
    return { type: "text", content: buildStructuredAnswer(question, messages, isZh) };
  }

  const markers = contextMarkers(messages);
  if (isZh) {
    const contextNote = markers.length
      ? `上下文标记：${markers.join(", ")}`
      : "上下文中没有可引用的标记";
    return { type: "text", content: `${label}收到问题：${question}。${contextNote}` };
  }
  const enContextNote = markers.length
    ? `Context markers: ${markers.join(", ")}`
    : "No citable markers in context";
  return { type: "text", content: `${label}Question received: ${question}. ${enContextNote}` };
}

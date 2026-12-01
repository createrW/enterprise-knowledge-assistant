// 确定性对话规则：
// 1) 请求带 tools 且最后一条用户消息命中触发词 -> 返回对匹配工具的 tool_call；
// 2) 最后一条用户消息之后已有 role:"tool" 的结果 -> 总结工具结果（不再发起工具调用）；
// 3) 其他情况 -> 回显问题，并列出上下文中出现的暗号标记，便于测试断言"模型看到了什么"。

// 暗号标记形如 RD-7731、FIN-4402、RDV2-2002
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

/** 问题中第一个形如 TKT-RD-1042 的编号。 */
const IDENTIFIER = /\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+\b/;

/**
 * 按 JSON Schema 的必填字段构造确定性参数：数字填 1，布尔填 true；
 * 名称以 id 结尾的字符串字段在问题含编号时填该编号，其余字符串填用户问题。
 */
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

/**
 * 决定回复。
 * @param {object} body OpenAI chat.completions 请求体
 * @param {object} config { instance, triggers: { 触发词: 工具名后缀 } }
 * @returns {{type:'text', content:string} | {type:'tool_call', id:string, name:string, arguments:string}}
 */
export function decideReply(body = {}, config = {}) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const userIdx = lastUserIndex(messages);
  const question = userIdx >= 0 ? textOf(messages[userIdx].content).trim() : "";
  const isZh = !question || /[\u4e00-\u9fff]/.test(question);
  const idTag = `mock:${config.instance || "llm"}/${body.model || "unknown"}`;
  const label = isZh ? `【${idTag}】` : `[${idTag}] `;

  const toolResults = messages.slice(userIdx + 1).filter((m) => m?.role === "tool");
  if (toolResults.length > 0) {
    const result = textOf(toolResults[toolResults.length - 1].content).slice(0, 500);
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

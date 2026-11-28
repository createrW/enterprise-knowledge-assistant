/**
 * 统一的脱敏（U6，tools-12）。调用记录、服务日志、调试输出、返回给模型的错误文本
 * 都经过这里，避免各处各写一套、留下盲区。
 */

/** 其值从不存储、从不展示的参数名。 */
const SENSITIVE_KEY =
  /(token|secret|passw(or)?d|authori[sz]ation|api[-_]?key|access[-_]?key|private[-_]?key|credential|cookie)/i;
const MASK = "********";
const MAX_VALUE_LENGTH = 200;

/**
 * 自由文本中常见的凭证形态。按顺序替换：先整体匹配的形态（JWT、sk- 前缀），
 * 再按“键 = 值”的形态，最后是 Bearer。
 */
const TEXT_PATTERNS = [
  // JWT：三段 base64url，前两段以 eyJ 开头（JSON 对象的编码）。
  [/\beyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/g, MASK],
  // OpenAI 一类的 sk- 前缀密钥。
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, MASK],
  // token=、api_key=、password: 等键值形态（含查询串与 JSON 片段）。
  [
    /((?:access[-_]?token|refresh[-_]?token|token|secret|password|passwd|api[-_]?key|credential)["']?\s*[:=]\s*["']?)[^\s"',;&)}]+/gi,
    `$1${MASK}`,
  ],
  // Authorization: Bearer xxx
  [/(bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, `$1${MASK}`],
];

function truncate(text, max) {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * 掩码自由文本（错误、结果、日志行）中出现的凭证。
 * @param {unknown} text
 * @returns {string}
 */
function redactText(text = "") {
  let out = String(text ?? "");
  for (const [pattern, replacement] of TEXT_PATTERNS)
    out = out.replace(pattern, replacement);
  return out;
}

/**
 * 用于存储的值：疑似敏感的键其值被掩码，自由文本中的凭证被掩码，
 * 过长的字符串和列表被截断，过深的结构被截去。
 * @param {unknown} value
 * @returns {unknown}
 */
function redact(value, depth = 0) {
  if (typeof value === "string")
    return truncate(redactText(value), MAX_VALUE_LENGTH);
  if (Array.isArray(value))
    return value.slice(0, 20).map((item) => redact(item, depth + 1));
  if (value && typeof value === "object") {
    if (depth >= 4) return "[…]";
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        SENSITIVE_KEY.test(key) ? MASK : redact(item, depth + 1),
      ])
    );
  }
  return value;
}

/**
 * 用于确认展示的值：凭证的掩码方式与 redact 一致，但不截断，
 * 让用户确认的是实际将发送的全部其余内容。
 * @param {unknown} value
 * @returns {unknown}
 */
function maskSecrets(value) {
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map(maskSecrets);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        SENSITIVE_KEY.test(key) ? MASK : maskSecrets(item),
      ])
    );
  return value;
}

module.exports = {
  MASK,
  SENSITIVE_KEY,
  redact,
  redactText,
  maskSecrets,
  truncate,
};

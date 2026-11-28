/**
 * 跨域（U13，KTD18）。
 *
 * 未设置 CORS_ALLOWED_ORIGINS 时，/api 不返回跨域头：同源提供的前端不受影响，其他网站的脚本读不到响应。
 * 设置后（逗号分隔，例如 https://kb.example.com,https://portal.example.com）只对名单中的来源返回跨域头。
 * 以下保持上游原来的反射式跨域：
 *   - /api/embed：嵌入组件本来就在其他网站上运行，来源白名单由嵌入配置自己校验（embedMiddleware 的 canRespond）；
 *   - /api/browser-extension：浏览器扩展用 Bearer key 鉴权；
 *   - 开发模式：Vite 开发服务器与后端不同源。
 * 会话凭证放在 Authorization 头里而不是 cookie，原来的反射式跨域并不能直接造成跨站请求伪造；这一项是纵深防御。
 */
const cors = require("cors");

const REFLECTED_PREFIXES = ["/api/embed", "/api/browser-extension"];

/** @returns {Set<string>} 规范化后的来源（去掉末尾的斜杠） */
function allowedOrigins(env = process.env) {
  return new Set(
    String(env.CORS_ALLOWED_ORIGINS || "")
      .split(",")
      .map((origin) => origin.trim().replace(/\/+$/, ""))
      .filter(Boolean)
  );
}

/**
 * @param {{env?: Record<string, string|undefined>}} [options]
 * @returns {import("express").RequestHandler}
 */
function corsPolicy({ env = process.env } = {}) {
  const reflect = cors({ origin: true });
  if (env.NODE_ENV === "development") return reflect;
  const allowed = allowedOrigins(env);
  const restricted =
    allowed.size > 0
      ? cors({
          origin: (origin, callback) =>
            callback(null, !!origin && allowed.has(origin)),
        })
      : null;
  return (request, response, next) => {
    const path = request.path || "";
    if (
      REFLECTED_PREFIXES.some(
        (prefix) => path === prefix || path.startsWith(`${prefix}/`)
      )
    )
      return reflect(request, response, next);
    if (restricted) return restricted(request, response, next);
    next();
  };
}

module.exports = { corsPolicy, allowedOrigins };

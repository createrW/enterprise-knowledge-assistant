/**
 * 限流（U13，KTD17）。
 *
 * 计数存在进程内存里：单实例由租约保证（KTD15）；重启会清空计数。按业务结果计数，而不是按状态码——
 * 多用户模式下登录失败、邀请无效返回的都是 HTTP 200，处理函数在失败时设置 response.locals 标记，限流器据此判断。
 * 只计失败：同一办公网络（共用出口地址）里的员工集中登录、接受邀请时不会互相挤占额度。
 *   登录：来源 IP 加用户名每 15 分钟 10 次失败；来源 IP 每 15 分钟 50 次失败（中间成功的登录不计入）
 *   口令恢复、口令重置：来源 IP 每 15 分钟各 10 次失败
 *   邀请：查询与接受邀请码共用一份额度，来源 IP 每 15 分钟 10 次无效邀请码（查询接口同样能用来猜邀请码）
 *   /v1：只对未知 key 计数（validApiKey 设置标记），来源 IP 每 5 分钟 30 次；停用、所属用户被停用等
 *        返回 401 的 key 不计入，避免一个用着失效 key 的脚本把整个出口地址锁住
 * 超限返回 429、Retry-After，以及与原有响应兼容的 JSON（登录仍是 valid:false）。不做按账号的硬锁定，
 * 防止攻击者把管理员锁在门外。
 *
 * 来源地址只信任 TRUST_PROXY 指定的代理跳数（默认 0，即直接取连接地址）。生产模式下 TRUST_PROXY 为 0
 * 却在请求中看到 X-Forwarded-For 时，写一次错误日志并把 ckb_proxy_misconfig 置 1：这时全部用户共用代理的
 * 地址，一个来源的失败会让全员被限流（值班手册中“全员 429”的原因）。
 */
const { rateLimit, ipKeyGenerator } = require("express-rate-limit");

const MINUTE = 60_000;
const ATTEMPT_FAILED = "ckbAttemptFailed";
const UNKNOWN_API_KEY = "ckbUnknownApiKey";

/** 登录、口令恢复与重置、邀请码的处理函数在失败分支调用：这些限流器只对带这个标记的请求计数。 */
function markFailedAttempt(response) {
  if (response?.locals) response.locals[ATTEMPT_FAILED] = true;
}

/** validApiKey 遇到未知 key 时调用：/v1 限流器只对带这个标记的请求计数。 */
function markUnknownApiKey(response) {
  if (response?.locals) response.locals[UNKNOWN_API_KEY] = true;
}

const wasFailedAttempt = (response) =>
  response?.locals?.[ATTEMPT_FAILED] === true;
const wasUnknownApiKey = (response) =>
  response?.locals?.[UNKNOWN_API_KEY] === true;

function trustProxyHops(env) {
  const raw = env.TRUST_PROXY;
  if (raw === undefined || raw === "") return 0;
  const hops = Number(raw);
  if (Number.isInteger(hops) && hops >= 0 && hops <= 10) return hops;
  console.warn(
    `[rate-limit] TRUST_PROXY must be the number of proxy hops (0-10); got an invalid value, using 0`
  );
  return 0;
}

/** 来源地址：Express 按 trust proxy 设置解析后的 req.ip；IPv6 按 /56 归并，防止换地址绕过。 */
function clientKey(request) {
  return ipKeyGenerator(request.ip || request.socket?.remoteAddress || "");
}

function loginUsername(request) {
  const { reqBody } = require("../http");
  const body = (() => {
    try {
      return reqBody(request) || {};
    } catch {
      return {};
    }
  })();
  return String(body?.username ?? "")
    .trim()
    .toLowerCase()
    .slice(0, 200);
}

function minutes(seconds) {
  return Math.max(1, Math.ceil(seconds / 60));
}

const replies = {
  login: (seconds) => ({
    user: null,
    valid: false,
    token: null,
    message: `[006] Too many failed login attempts. Try again in ${minutes(seconds)} minute(s).`,
    retryAfterSeconds: seconds,
  }),
  recovery: (seconds) => ({
    success: false,
    message: `Too many attempts. Try again in ${minutes(seconds)} minute(s).`,
    retryAfterSeconds: seconds,
  }),
  // 兼容查询（invite、error）与接受（success、error）两种响应
  invite: (seconds) => ({
    invite: null,
    success: false,
    error: `Too many attempts. Try again in ${minutes(seconds)} minute(s).`,
    retryAfterSeconds: seconds,
  }),
  v1: (seconds) => ({
    error: `Too many requests with an unknown API key. Try again in ${minutes(seconds)} minute(s).`,
    retryAfterSeconds: seconds,
  }),
  publicDemo: (seconds) => ({
    valid: false,
    user: null,
    token: null,
    message: `Too many demo session requests. Try again in ${minutes(seconds)} minute(s).`,
    retryAfterSeconds: seconds,
  }),
};

function limiter({ scope, windowMs, limit, key, countOnly = null, reply }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: key,
    // 只对业务上失败的请求计数：先计数，响应结束后不满足条件的再退回
    ...(countOnly
      ? {
          skipSuccessfulRequests: true,
          requestWasSuccessful: (request, response) =>
            !countOnly(request, response),
        }
      : {}),
    handler: (request, response, _next, options) => {
      require("../observability/metrics").recordRateLimited(scope);
      const seconds =
        Number(response.getHeader("Retry-After")) ||
        Math.ceil(options.windowMs / 1000);
      response.status(429).json(reply(seconds));
    },
    // 代理错配由本模块检测（结构化日志与指标），不用库自带的告警
    validate: { xForwardedForHeader: false },
  });
}

/**
 * 安装限流：设置 trust proxy、代理错配检测，并在路由之前挂上各个限流器。
 * 每次调用都新建限流器（各自的内存计数），测试之间互不影响。
 * @param {import("express").Express} app
 * @param {{env?: Record<string, string|undefined>, logger?: {error: Function}}} [options]
 */
function installRateLimits(app, { env = process.env, logger = console } = {}) {
  const hops = trustProxyHops(env);
  app.set("trust proxy", hops);

  const production = env.NODE_ENV !== "development";
  let misconfigReported = false;
  app.use((request, _response, next) => {
    if (
      !misconfigReported &&
      production &&
      hops === 0 &&
      request.headers["x-forwarded-for"]
    ) {
      misconfigReported = true;
      logger.error(
        "[rate-limit] requests carry X-Forwarded-For but TRUST_PROXY is 0: every user shares the proxy address, " +
          "so one source's failures rate-limit everyone. Set TRUST_PROXY to the number of proxy hops in front of the server."
      );
      require("../observability/metrics").setProxyMisconfig(true);
    }
    next();
  });

  const failedAttempt = (_request, response) => wasFailedAttempt(response);
  app.use(
    "/api/request-token",
    limiter({
      scope: "login_ip",
      windowMs: 15 * MINUTE,
      limit: 50,
      key: clientKey,
      countOnly: failedAttempt,
      reply: replies.login,
    }),
    limiter({
      scope: "login_user",
      windowMs: 15 * MINUTE,
      limit: 10,
      key: (request) => `${clientKey(request)}|${loginUsername(request)}`,
      countOnly: failedAttempt,
      reply: replies.login,
    })
  );
  app.post(
    "/api/system/recover-account",
    limiter({
      scope: "recover_account",
      windowMs: 15 * MINUTE,
      limit: 10,
      key: clientKey,
      countOnly: failedAttempt,
      reply: replies.recovery,
    })
  );
  app.post(
    "/api/system/reset-password",
    limiter({
      scope: "reset_password",
      windowMs: 15 * MINUTE,
      limit: 10,
      key: clientKey,
      countOnly: failedAttempt,
      reply: replies.recovery,
    })
  );
  // 查询（GET）与接受（POST）邀请码共用一个限流器
  app.use(
    "/api/invite",
    limiter({
      scope: "invite_code",
      windowMs: 15 * MINUTE,
      limit: 10,
      key: clientKey,
      countOnly: failedAttempt,
      reply: replies.invite,
    })
  );
  app.use(
    "/api/v1",
    limiter({
      scope: "v1_unknown_key",
      windowMs: 5 * MINUTE,
      limit: 30,
      key: clientKey,
      countOnly: (_request, response) => wasUnknownApiKey(response),
      reply: replies.v1,
    })
  );
  app.post(
    "/api/system/public-demo/login",
    limiter({
      scope: "public_demo",
      windowMs: 5 * MINUTE,
      limit: 30,
      key: clientKey,
      reply: replies.publicDemo,
    })
  );
  return { trustProxy: hops };
}

module.exports = {
  installRateLimits,
  markFailedAttempt,
  markUnknownApiKey,
  wasFailedAttempt,
  wasUnknownApiKey,
  trustProxyHops,
};

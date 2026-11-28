/* eslint-env jest */
// U13（KTD17）：限流按业务结果计数（登录失败、无效邀请码也返回 200），只计失败，超限返回 429、Retry-After
// 与兼容的 JSON；/v1 只对未知 key 计数；来源地址只信任 TRUST_PROXY 指定的代理跳数；代理错配写一次错误日志并设置指标。
// 用替身路由模拟成功与失败，经真实的 HTTP 请求与 X-Forwarded-For 模拟不同来源。
const express = require("express");
const {
  installRateLimits,
  markFailedAttempt,
  markUnknownApiKey,
} = require("../../../utils/security/rateLimits");
const { registry } = require("../../../utils/observability/metrics");

const quietLogger = () => ({ error: jest.fn(), warn: jest.fn() });

async function startApp(env, logger = quietLogger()) {
  const app = express();
  app.use(express.json());
  installRateLimits(app, { env, logger });
  app.post("/api/request-token", (req, res) => {
    if (req.body?.password === "right") return res.json({ valid: true });
    markFailedAttempt(res);
    res.json({ user: null, valid: false, token: null, message: "[001] Invalid login credentials." });
  });
  app.post("/api/system/recover-account", (req, res) => {
    if (req.body?.codes === "right") return res.json({ success: true, resetToken: "t" });
    markFailedAttempt(res);
    res.status(400).json({ success: false, message: "Invalid recovery codes" });
  });
  const inviteRoute = (req, res) => {
    if (req.params.code === "valid") return res.json({ invite: { code: "valid" }, success: true, error: null });
    markFailedAttempt(res);
    res.json({ invite: null, success: false, error: "Invite not found." });
  };
  app.get("/api/invite/:code", inviteRoute);
  app.post("/api/invite/:code", inviteRoute);
  app.get("/api/v1/auth", (req, res) => {
    const key = req.headers.authorization;
    if (key === "Bearer unknown") {
      markUnknownApiKey(res);
      return res.status(403).json({ error: "No valid api key found." });
    }
    if (key === "Bearer suspended")
      return res.status(401).json({ error: "User is suspended from system" });
    res.json({ authenticated: true });
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    logger,
    close: () => new Promise((resolve) => server.close(resolve)),
    login: async (username, password, ip) => {
      const res = await fetch(`${base}/api/request-token`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(ip ? { "x-forwarded-for": ip } : {}) },
        body: JSON.stringify({ username, password }),
      });
      return { status: res.status, retryAfter: res.headers.get("retry-after"), body: await res.json() };
    },
    recover: async (ip, codes = "wrong") =>
      (await fetch(`${base}/api/system/recover-account`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": ip },
        body: JSON.stringify({ codes }),
      })).status,
    invite: async (method, code, ip) => {
      const res = await fetch(`${base}/api/invite/${code}`, {
        method,
        headers: { "content-type": "application/json", "x-forwarded-for": ip },
        ...(method === "POST" ? { body: "{}" } : {}),
      });
      return { status: res.status, body: await res.json() };
    },
    v1: async (key, ip) =>
      (await fetch(`${base}/api/v1/auth`, {
        headers: { authorization: `Bearer ${key}`, "x-forwarded-for": ip },
      })).status,
  };
}

async function metric(name, labels = {}) {
  const { values } = await registry.getSingleMetric(name).get();
  return values
    .filter((v) => Object.entries(labels).every(([k, x]) => v.labels[k] === x))
    .reduce((sum, v) => sum + v.value, 0);
}

const behindProxy = { NODE_ENV: "production", TRUST_PROXY: "1" };

describe("rate limits", () => {
  let app;
  afterEach(async () => {
    await app?.close();
    app = null;
    require("../../../utils/observability/metrics").setProxyMisconfig(false);
  });

  it("locks an address and username after 10 failed logins; a success in between is not counted", async () => {
    app = await startApp(behindProxy);
    const before = await metric("ckb_rate_limited_total", { scope: "login_user" });
    for (let i = 0; i < 9; i += 1)
      expect((await app.login("user-a", "wrong", "10.1.0.1")).body.valid).toBe(false);
    expect((await app.login("user-a", "right", "10.1.0.1")).body.valid).toBe(true);
    const tenth = await app.login("user-a", "wrong", "10.1.0.1");
    expect(tenth.status).toBe(200);

    const locked = await app.login("user-a", "wrong", "10.1.0.1");
    expect(locked.status).toBe(429);
    expect(Number(locked.retryAfter)).toBeGreaterThan(0);
    expect(Number(locked.retryAfter)).toBeLessThanOrEqual(15 * 60);
    expect(locked.body).toMatchObject({ user: null, valid: false, token: null });
    expect(locked.body.message).toMatch(/Too many failed login attempts/);
    expect(locked.body.retryAfterSeconds).toBe(Number(locked.retryAfter));
    // 同一来源的其他用户名、其他来源的同一用户名不受影响
    expect((await app.login("user-b", "wrong", "10.1.0.1")).status).toBe(200);
    expect((await app.login("user-a", "wrong", "10.1.0.9")).status).toBe(200);
    expect(await metric("ckb_rate_limited_total", { scope: "login_user" })).toBe(before + 1);
  });

  it("locks an address after 50 failed logins across usernames", async () => {
    app = await startApp(behindProxy);
    for (let i = 0; i < 50; i += 1)
      expect((await app.login(`user-${i}`, "wrong", "10.1.0.2")).status).toBe(200);
    const locked = await app.login("user-50", "wrong", "10.1.0.2");
    expect(locked.status).toBe(429);
    expect(locked.body.valid).toBe(false);
  });

  it("counts only unknown API keys on /v1, not keys rejected with 401", async () => {
    app = await startApp(behindProxy);
    for (let i = 0; i < 40; i += 1) expect(await app.v1("suspended", "10.1.0.3")).toBe(401);
    for (let i = 0; i < 30; i += 1) expect(await app.v1("unknown", "10.1.0.3")).toBe(403);
    expect(await app.v1("unknown", "10.1.0.3")).toBe(429);
    // 其他来源不受影响
    expect(await app.v1("valid", "10.1.0.4")).toBe(200);
  });

  it("limits failed account recovery attempts per address; successful recoveries are not counted", async () => {
    app = await startApp(behindProxy);
    for (let i = 0; i < 20; i += 1) expect(await app.recover("10.1.0.5", "right")).toBe(200);
    for (let i = 0; i < 10; i += 1) expect(await app.recover("10.1.0.5")).toBe(400);
    expect(await app.recover("10.1.0.5")).toBe(429);
  });

  it("shares one budget of invalid invite codes between checking and accepting; valid invites are not counted", async () => {
    app = await startApp(behindProxy);
    // 同一办公网络里多人接受有效邀请：不计入
    for (let i = 0; i < 20; i += 1) expect((await app.invite("POST", "valid", "10.1.0.6")).status).toBe(200);
    for (let i = 0; i < 5; i += 1) expect((await app.invite("GET", `guess-${i}`, "10.1.0.6")).status).toBe(200);
    for (let i = 5; i < 10; i += 1) expect((await app.invite("POST", `guess-${i}`, "10.1.0.6")).status).toBe(200);
    const checked = await app.invite("GET", "guess-10", "10.1.0.6");
    expect(checked.status).toBe(429);
    expect(checked.body).toMatchObject({ invite: null, success: false });
    expect(checked.body.error).toMatch(/Too many attempts/);
    expect((await app.invite("POST", "valid", "10.1.0.6")).status).toBe(429);
  });

  it("ignores a forged X-Forwarded-For when TRUST_PROXY is 0", async () => {
    app = await startApp({ NODE_ENV: "production", TRUST_PROXY: "0" });
    for (let i = 0; i < 10; i += 1)
      expect((await app.login("user-c", "wrong", `10.2.0.${i}`)).status).toBe(200);
    // 每次换一个伪造的地址也没用：计数的来源是连接地址
    expect((await app.login("user-c", "wrong", "10.2.0.99")).status).toBe(429);
  });

  it("counts by the address behind the trusted proxy when TRUST_PROXY is 1", async () => {
    app = await startApp(behindProxy);
    for (let i = 0; i < 11; i += 1)
      expect((await app.login("user-d", "wrong", `10.3.0.${i}`)).status).toBe(200);
  });

  it("reports a proxy misconfiguration once in production", async () => {
    const logger = quietLogger();
    app = await startApp({ NODE_ENV: "production", TRUST_PROXY: "0" }, logger);
    expect(await metric("ckb_proxy_misconfig")).toBe(0);
    await app.login("user-e", "right", "10.4.0.1");
    await app.login("user-e", "right", "10.4.0.2");
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error.mock.calls[0][0]).toMatch(/TRUST_PROXY is 0/);
    expect(await metric("ckb_proxy_misconfig")).toBe(1);
  });

  it("does not report a misconfiguration when the proxy is trusted or in development", async () => {
    for (const env of [behindProxy, { NODE_ENV: "development", TRUST_PROXY: "0" }]) {
      const logger = quietLogger();
      app = await startApp(env, logger);
      await app.login("user-f", "right", "10.5.0.1");
      expect(logger.error).not.toHaveBeenCalled();
      await app.close();
      app = null;
    }
    expect(await metric("ckb_proxy_misconfig")).toBe(0);
  });
});

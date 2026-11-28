/* eslint-env jest */
// U13（KTD18）：未设置 CORS_ALLOWED_ORIGINS 时 /api 不返回跨域头；设置后只对名单中的来源返回；
// 嵌入组件与浏览器扩展的路由、开发模式保持上游的反射式跨域。
const express = require("express");
const { corsPolicy } = require("../../../utils/security/cors");

async function withApp(env, fn) {
  const app = express();
  app.use(corsPolicy({ env }));
  app.get("/api/ping", (_req, res) => res.json({ online: true }));
  app.post("/api/embed/:embedId/stream-chat", (_req, res) => res.json({ ok: true }));
  app.get("/api/browser-extension/check", (_req, res) => res.json({ ok: true }));
  app.get("/api/embedded-thing", (_req, res) => res.json({ ok: true }));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(async (path, { origin, method = "GET", preflight = false } = {}) => {
      const headers = origin ? { origin } : {};
      if (preflight) headers["access-control-request-method"] = "POST";
      const res = await fetch(`${base}${path}`, { method: preflight ? "OPTIONS" : method, headers });
      return res.headers.get("access-control-allow-origin");
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const EVIL = "https://evil.example";
const KB = "https://kb.example.com";

describe("CORS policy", () => {
  it("sends no CORS headers on /api when no origins are configured", async () => {
    await withApp({ NODE_ENV: "production" }, async (acao) => {
      expect(await acao("/api/ping", { origin: EVIL })).toBeNull();
      expect(await acao("/api/ping", { origin: EVIL, preflight: true })).toBeNull();
      expect(await acao("/api/embedded-thing", { origin: EVIL })).toBeNull();
    });
  });

  it("allows only the configured origins", async () => {
    await withApp({ NODE_ENV: "production", CORS_ALLOWED_ORIGINS: ` ${KB}/ , https://portal.example.com` }, async (acao) => {
      expect(await acao("/api/ping", { origin: KB })).toBe(KB);
      expect(await acao("/api/ping", { origin: KB, preflight: true })).toBe(KB);
      expect(await acao("/api/ping", { origin: "https://portal.example.com" })).toBe("https://portal.example.com");
      expect(await acao("/api/ping", { origin: EVIL })).toBeNull();
      expect(await acao("/api/ping", { origin: EVIL, preflight: true })).toBeNull();
    });
  });

  it("keeps reflecting origins for the embed widget and the browser extension", async () => {
    await withApp({ NODE_ENV: "production" }, async (acao) => {
      expect(await acao("/api/embed/abc/stream-chat", { origin: EVIL, method: "POST" })).toBe(EVIL);
      expect(await acao("/api/browser-extension/check", { origin: "chrome-extension://abc" })).toBe("chrome-extension://abc");
    });
  });

  it("keeps reflecting every origin in development", async () => {
    await withApp({ NODE_ENV: "development" }, async (acao) => {
      expect(await acao("/api/ping", { origin: "http://localhost:3000" })).toBe("http://localhost:3000");
    });
  });
});

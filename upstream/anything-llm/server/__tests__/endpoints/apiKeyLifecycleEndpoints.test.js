/* eslint-env jest */
// identity-4 / identity-10：签发与吊销 key 的网页端点检查模型返回的结果——
// 校验失败返回 400、数据库失败返回 5xx（通用文案），只有成功才写“已创建/已删除”事件。
const STORAGE_DIR = require("fs").mkdtempSync(
  require("path").join(require("os").tmpdir(), "api-key-endpoints-")
);
process.env.STORAGE_DIR = STORAGE_DIR;
afterAll(() =>
  require("fs").rmSync(STORAGE_DIR, { recursive: true, force: true })
);

jest.mock("pkce-challenge", () => ({
  default: async () => ({ code_verifier: "", code_challenge: "" }),
}));
jest.mock("../../models/eventLogs", () => ({
  EventLogs: {
    logEvent: jest.fn(async () => ({ eventLog: {}, message: null })),
  },
}));
jest.mock("../../models/apiKeys", () => ({
  ApiKey: {
    create: jest.fn(),
    revoke: jest.fn(),
    filterFields: jest.fn((key) => key),
  },
}));

const express = require("express");
const bodyParser = require("body-parser");
const { EventLogs } = require("../../models/eventLogs");
const { ApiKey } = require("../../models/apiKeys");
const { validatedRequest } = require("../../utils/middleware/validatedRequest");
const { adminEndpoints } = require("../../endpoints/admin");
const { systemEndpoints } = require("../../endpoints/system");
const { userApiKeyEndpoints } = require("../../endpoints/userApiKeys");

const ADMIN = { id: 1, username: "admin", role: "admin", suspended: 0 };
const ALICE = { id: 2, username: "alice", role: "default", suspended: 0 };

function recordRoutes(register) {
  const routes = [];
  const record =
    (method) =>
    (path, ...handlers) =>
      routes.push({ method, path, handlers: handlers.flat(Infinity) });
  register({
    get: record("GET"),
    post: record("POST"),
    put: record("PUT"),
    patch: record("PATCH"),
    delete: record("DELETE"),
    use: () => {},
  });
  return routes;
}

const ROUTES = [
  ...recordRoutes(adminEndpoints),
  ...recordRoutes(systemEndpoints),
  ...recordRoutes(userApiKeyEndpoints),
];

/** 真实的路由处理函数；网页会话鉴权换成以指定身份登录的替身。 */
function appFor(key, { user, multiUserMode }) {
  const route = ROUTES.find((r) => `${r.method} ${r.path}` === key);
  if (!route) throw new Error(`route not found: ${key}`);
  const asSession = (_request, response, next) => {
    response.locals.multiUserMode = multiUserMode;
    if (user) response.locals.user = user;
    next();
  };
  const app = express();
  app.use(bodyParser.json());
  app[route.method.toLowerCase()](
    route.path,
    ...route.handlers.map((h) => (h === validatedRequest ? asSession : h))
  );
  return app;
}

async function call(app, method, path, body) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const res = await fetch(
      `http://127.0.0.1:${server.address().port}${path}`,
      {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }
    );
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const eventNames = () => EventLogs.logEvent.mock.calls.map(([name]) => name);
const AS_ADMIN = { user: ADMIN, multiUserMode: true };
const AS_ALICE = { user: ALICE, multiUserMode: true };
const SINGLE_USER = { user: null, multiUserMode: false };

let consoleSpies;
beforeEach(() => {
  jest.clearAllMocks();
  consoleSpies = ["log", "warn", "error"].map((level) =>
    jest.spyOn(console, level).mockImplementation(() => {})
  );
});
afterEach(() => consoleSpies.forEach((spy) => spy.mockRestore()));

describe.each([
  ["admin", "/admin/delete-api-key/:id", "/admin/delete-api-key/7", AS_ADMIN],
  ["single-user", "/system/api-key/:id", "/system/api-key/7", SINGLE_USER],
  ["self-service", "/user/api-keys/:id", "/user/api-keys/7", AS_ALICE],
])("%s key revocation", (_label, routePath, url, identity) => {
  const app = () => appFor(`DELETE ${routePath}`, identity);

  it("database failure -> 500 with a generic message and no deleted event", async () => {
    ApiKey.revoke.mockResolvedValue({
      success: false,
      error: "Could not revoke the API key.",
      reason: "internal",
    });
    const res = await call(app(), "DELETE", url);
    expect(res.status).toBe(500);
    expect(res.body.error).toBe("Could not revoke the API key.");
    expect(eventNames()).not.toContain("api_key_deleted");
  });

  it("unknown key -> 404 and no deleted event", async () => {
    ApiKey.revoke.mockResolvedValue({
      success: false,
      error: "API key not found.",
      reason: "not_found",
    });
    const res = await call(app(), "DELETE", url);
    expect(res.status).toBe(404);
    expect(eventNames()).not.toContain("api_key_deleted");
  });

  it("success -> 200 and exactly one deleted event", async () => {
    ApiKey.revoke.mockResolvedValue({
      success: true,
      error: null,
      reason: null,
    });
    const res = await call(app(), "DELETE", url);
    expect(res.status).toBe(200);
    expect(eventNames()).toEqual(["api_key_deleted"]);
    expect(ApiKey.revoke.mock.calls[0][0]).toBe(7);
  });
});

describe.each([
  ["admin", "/admin/generate-api-key", AS_ADMIN],
  ["single-user", "/system/generate-api-key", SINGLE_USER],
  ["self-service", "/user/api-keys/new", AS_ALICE],
])("%s key creation", (_label, routePath, identity) => {
  const app = () => appFor(`POST ${routePath}`, identity);

  it.each([
    ["invalid_name", "The key name must be at most 64 characters."],
    [
      "too_many_keys",
      "An owner can have at most 20 API keys. Revoke an unused key first.",
    ],
  ])(
    "%s -> 400 with the reason and no created event",
    async (reason, error) => {
      ApiKey.create.mockResolvedValue({ apiKey: null, error, reason });
      const res = await call(app(), "POST", routePath, {
        name: "x".repeat(65),
      });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ apiKey: null, error });
      expect(eventNames()).not.toContain("api_key_created");
    }
  );

  it("database failure -> 500 with the generic message and no created event", async () => {
    ApiKey.create.mockResolvedValue({
      apiKey: null,
      error: "Could not create the API key.",
      reason: "internal",
    });
    const res = await call(app(), "POST", routePath, { name: "cli" });
    expect(res.status).toBe(500);
    expect(res.body.error).toBe("Could not create the API key.");
    expect(eventNames()).not.toContain("api_key_created");
  });

  it("success -> 200 with the key and one created event", async () => {
    ApiKey.create.mockResolvedValue({
      apiKey: { id: 5, name: "cli", secret: "SECRET-1" },
      error: null,
      reason: null,
    });
    const res = await call(app(), "POST", routePath, { name: "cli" });
    expect(res.status).toBe(200);
    expect(res.body.apiKey.secret).toBe("SECRET-1");
    expect(eventNames()).toEqual(["api_key_created"]);
  });
});

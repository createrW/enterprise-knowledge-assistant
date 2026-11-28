/* eslint-env jest */
// R8 / identity-3：/v1 管理操作的审计事件记录操作者（key 所属用户）与 key 前缀；
// 通过管理员校验的变更请求一律留下事件，请求体（可能含口令）不进入事件。
const STORAGE_DIR = require("fs").mkdtempSync(
  require("path").join(require("os").tmpdir(), "api-admin-audit-")
);
process.env.STORAGE_DIR = STORAGE_DIR;
afterAll(() =>
  require("fs").rmSync(STORAGE_DIR, { recursive: true, force: true })
);

jest.mock("pkce-challenge", () => ({
  default: async () => ({ code_verifier: "", code_challenge: "" }),
}));
jest.mock("../../../models/eventLogs", () => ({
  EventLogs: {
    logEvent: jest.fn(async () => ({ eventLog: {}, message: null })),
  },
}));
jest.mock("../../../models/user", () => ({
  User: {
    get: jest.fn(),
    delete: jest.fn(async () => true),
    update: jest.fn(async () => ({ success: true, error: null })),
    filterFields: jest.fn((user) => user),
  },
}));

const express = require("express");
const bodyParser = require("body-parser");
const { EventLogs } = require("../../../models/eventLogs");
const { User } = require("../../../models/user");
const { validApiKey } = require("../../../utils/middleware/validApiKey");
const {
  apiAdminOnly,
  API_ACCESS_LEVELS,
} = require("../../../utils/middleware/apiAccess");
const { apiAdminAudit } = require("../../../utils/security/auditActor");
const { httpErrorHandler } = require("../../../utils/http/asyncRoute");
const { apiAdminEndpoints } = require("../../../endpoints/api/admin");
const { apiAuthEndpoints } = require("../../../endpoints/api/auth");
const { apiDocumentEndpoints } = require("../../../endpoints/api/document");
const { apiSystemEndpoints } = require("../../../endpoints/api/system");
const { apiWorkspaceEndpoints } = require("../../../endpoints/api/workspace");
const {
  apiWorkspaceThreadEndpoints,
} = require("../../../endpoints/api/workspaceThread");
const {
  apiUserManagementEndpoints,
} = require("../../../endpoints/api/userManagement");
const {
  apiOpenAICompatibleEndpoints,
} = require("../../../endpoints/api/openai");
const { apiEmbedEndpoints } = require("../../../endpoints/api/embed");
const { apiMCPServerEndpoints } = require("../../../endpoints/api/mcpServers");
const {
  apiToolCallLogEndpoints,
} = require("../../../endpoints/api/toolCallLogs");

function recordV1Routes() {
  const routes = [];
  const record =
    (method) =>
    (path, ...handlers) =>
      routes.push({ method, path, handlers: handlers.flat(Infinity) });
  const router = {
    get: record("GET"),
    post: record("POST"),
    put: record("PUT"),
    patch: record("PATCH"),
    delete: record("DELETE"),
    use: () => {},
  };
  [
    apiAuthEndpoints,
    apiAdminEndpoints,
    apiSystemEndpoints,
    apiWorkspaceEndpoints,
    apiDocumentEndpoints,
    apiWorkspaceThreadEndpoints,
    apiUserManagementEndpoints,
    apiOpenAICompatibleEndpoints,
    apiEmbedEndpoints,
    apiMCPServerEndpoints,
    apiToolCallLogEndpoints,
  ].forEach((register) => register(router));
  return routes.filter((route) => route.path.startsWith("/v1"));
}

const routes = recordV1Routes();
const ADMIN = { id: 1, username: "admin", role: "admin", suspended: 0 };
const ALICE = { id: 2, username: "alice", role: "default", suspended: 0 };
const BOB = { id: 3, username: "bob", role: "default", suspended: 0 };

/** 用真实的路由处理函数，只把 validApiKey 换成以指定用户与 key 前缀登录的替身。 */
function appWith(paths, { user, keyPrefix }) {
  const app = express();
  app.use(bodyParser.json());
  const asCaller = (_request, response, next) => {
    response.locals.multiUserMode = true;
    response.locals.user = user;
    response.locals.apiKey = { id: 99, secretPrefix: keyPrefix };
    next();
  };
  for (const route of routes.filter((r) =>
    paths.includes(`${r.method} ${r.path}`)
  )) {
    const chain = route.handlers.map((h) => (h === validApiKey ? asCaller : h));
    app[route.method.toLowerCase()](route.path, ...chain);
  }
  app.use(httpErrorHandler);
  return app;
}

async function send(app, method, path, body) {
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
    // close 事件在响应写完后触发，审计事件随之写入。
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { status: res.status, text };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const eventsNamed = (name) =>
  EventLogs.logEvent.mock.calls.filter(([event]) => event === name);

let consoleSpies;
beforeEach(() => {
  jest.clearAllMocks();
  consoleSpies = ["log", "warn", "error"].map((level) =>
    jest.spyOn(console, level).mockImplementation(() => {})
  );
});
afterEach(() => consoleSpies.forEach((spy) => spy.mockRestore()));

describe("admin-level /v1 routes carry the audit middleware", () => {
  const adminRoutes = routes.filter((route) =>
    route.handlers.some((fn) => fn?.apiAccessLevel === API_ACCESS_LEVELS.admin)
  );

  it("finds the admin-level routes", () => {
    expect(adminRoutes.length).toBeGreaterThan(30);
  });

  it.each(adminRoutes.map((route) => [`${route.method} ${route.path}`, route]))(
    "%s audits right after the admin check",
    (_key, route) => {
      const adminIndex = route.handlers.indexOf(apiAdminOnly);
      expect(adminIndex).toBeGreaterThan(0);
      expect(route.handlers[adminIndex + 1]).toBe(apiAdminAudit);
    }
  );
});

describe("audit events name the operator", () => {
  it("deleting a user records the admin and the key prefix on both events", async () => {
    User.get.mockResolvedValue(BOB);
    const app = appWith(["DELETE /v1/admin/users/:id"], {
      user: ADMIN,
      keyPrefix: "ADMKEY0-",
    });
    const { status } = await send(app, "DELETE", "/v1/admin/users/3");
    expect(status).toBe(200);

    expect(eventsNamed("api_user_deleted")).toEqual([
      [
        "api_user_deleted",
        { userName: "bob", via: "api", apiKeyPrefix: "ADMKEY0-" },
        ADMIN.id,
      ],
    ]);
    expect(eventsNamed("api_admin_request")).toEqual([
      [
        "api_admin_request",
        {
          method: "DELETE",
          route: "/v1/admin/users/:id",
          params: { id: "3" },
          status: 200,
          via: "api",
          apiKeyPrefix: "ADMKEY0-",
        },
        ADMIN.id,
      ],
    ]);
  });

  it("changing a role records the operator but never the request body", async () => {
    User.get.mockResolvedValue(BOB);
    const app = appWith(["POST /v1/admin/users/:id"], {
      user: ADMIN,
      keyPrefix: "ADMKEY0-",
    });
    const { status } = await send(app, "POST", "/v1/admin/users/3", {
      role: "admin",
      password: "s3cret-password",
    });
    expect(status).toBe(200);
    expect(User.update).toHaveBeenCalledWith(BOB.id, {
      role: "admin",
      password: "s3cret-password",
    });

    const [[, metadata, userId]] = eventsNamed("api_admin_request");
    expect(userId).toBe(ADMIN.id);
    expect(metadata).toMatchObject({
      method: "POST",
      route: "/v1/admin/users/:id",
      status: 200,
      apiKeyPrefix: "ADMKEY0-",
    });
    expect(JSON.stringify(EventLogs.logEvent.mock.calls)).not.toMatch(
      /s3cret-password/
    );
  });

  it("a non-admin key is refused: 403, a rejection log line, no admin event", async () => {
    const app = appWith(["DELETE /v1/admin/users/:id"], {
      user: ALICE,
      keyPrefix: "ALICEK0-",
    });
    const { status } = await send(app, "DELETE", "/v1/admin/users/3");
    expect(status).toBe(403);
    expect(User.delete).not.toHaveBeenCalled();
    expect(eventsNamed("api_admin_request")).toEqual([]);

    const warnings = console.warn.mock.calls.map((call) => call.join(" "));
    expect(warnings.join("\n")).toMatch(/admin_required/);
    expect(warnings.join("\n")).toMatch(/ALICEK0-/);
  });

  it("GET requests on admin routes are not turned into audit events", async () => {
    const app = appWith(["GET /v1/admin/is-multi-user-mode"], {
      user: ADMIN,
      keyPrefix: "ADMKEY0-",
    });
    const { status } = await send(app, "GET", "/v1/admin/is-multi-user-mode");
    expect(status).toBe(200);
    expect(eventsNamed("api_admin_request")).toEqual([]);
  });
});

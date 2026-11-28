/* eslint-env jest */
// AE1 / KTD3：畸形请求体只得到 400，路由异常得到不含堆栈的 500，
// 都不会变成进程级的未处理拒绝（Node 默认会因此退出）。
const STORAGE_DIR = require("fs").mkdtempSync(
  require("path").join(require("os").tmpdir(), "api-malformed-")
);
process.env.STORAGE_DIR = STORAGE_DIR;
afterAll(() =>
  require("fs").rmSync(STORAGE_DIR, { recursive: true, force: true })
);

// pkce-challenge（MCP SDK 的 OAuth 支持所用）仅提供 ESM。
jest.mock("pkce-challenge", () => ({
  default: async () => ({ code_verifier: "", code_challenge: "" }),
}));
jest.mock("../../../models/workspace", () => ({
  Workspace: { getWithUser: jest.fn(async () => null), get: jest.fn() },
}));

const express = require("express");
const bodyParser = require("body-parser");
const { Workspace } = require("../../../models/workspace");
const { validApiKey } = require("../../../utils/middleware/validApiKey");
const {
  asyncRoute,
  httpErrorHandler,
} = require("../../../utils/http/asyncRoute");
const {
  apiWorkspaceMember,
  jsonBodyField,
} = require("../../../utils/middleware/apiAccess");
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

const ALICE = { id: 2, username: "alice", role: "default", suspended: 0 };
const routes = recordV1Routes();
const workspaceMiddlewares = routes.flatMap((route) =>
  route.handlers
    .filter((fn) => fn && fn.name === "apiWorkspaceMember")
    .map((fn) => ({ route, fn }))
);
const bodySlugRoutes = workspaceMiddlewares.filter(
  ({ fn }) => fn.slugBodyField
);

/**
 * 与 server/index.js 相同的请求体解析与错误处理顺序；鉴权用一个替身中间件代替
 * validApiKey（它有自己的测试），使请求直接到达访问级别中间件。
 */
function appFor(routeEntries, extra = () => {}) {
  const app = express();
  app.use(bodyParser.text({ limit: "3GB" }));
  app.use(bodyParser.json({ limit: "3GB" }));
  app.use(bodyParser.urlencoded({ limit: "3GB", extended: true }));
  app.use((err, _request, response, next) => {
    if (err?.type === "entity.too.large")
      return response.status(413).json({ error: "Request payload too large." });
    if (err instanceof SyntaxError && "body" in err)
      return response.status(400).json({ error: "Malformed request body." });
    if (err)
      return response.status(400).json({ error: "Invalid request body." });
    next();
  });
  const reached = jest.fn((_request, response) =>
    response.status(299).json({ reached: true })
  );
  const asAlice = (_request, response, next) => {
    response.locals.multiUserMode = true;
    response.locals.user = ALICE;
    next();
  };
  for (const { route, fn } of routeEntries) {
    const handlers = route.handlers;
    const upToAccess = handlers.slice(0, handlers.indexOf(fn) + 1);
    const chain = upToAccess.map((h) => (h === validApiKey ? asAlice : h));
    app[route.method.toLowerCase()](route.path, ...chain, reached);
  }
  extra(app);
  app.use(httpErrorHandler);
  app.all("*", (_request, response) => response.sendStatus(404));
  return { app, reached };
}

async function withServer(app, callback) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const { port } = server.address();
    return await callback(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const MALFORMED_BODIES = [
  ["text/plain body that is not JSON", "text/plain", "x"],
  ["text/plain body null", "text/plain", "null"],
  ["text/plain body that is a JSON number", "text/plain", "123"],
  ["text/plain body that is a JSON array", "text/plain", '["rd"]'],
  ["invalid JSON with a JSON content type", "application/json", "{bad"],
  ["JSON null with a JSON content type", "application/json", "null"],
];

let unhandled;
const onUnhandled = (reason) => unhandled.push(reason);
let consoleError;
beforeEach(() => {
  unhandled = [];
  process.on("unhandledRejection", onUnhandled);
  consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
  jest.clearAllMocks();
});
afterEach(() => {
  process.off("unhandledRejection", onUnhandled);
  consoleError.mockRestore();
});

describe("/v1 routes that read the workspace slug from the request body", () => {
  it("are discovered (the OpenAI-compatible chat completions route reads `model`)", () => {
    expect(
      bodySlugRoutes.map(
        ({ route, fn }) =>
          `${route.method} ${route.path} <- ${fn.slugBodyField}`
      )
    ).toEqual(["POST /v1/openai/chat/completions <- model"]);
  });

  it("all take the slug from a route param or through jsonBodyField", () => {
    // 新增从请求体取 slug 的路由必须用 jsonBodyField，才有 400 的保护。
    const unguarded = workspaceMiddlewares
      .filter(({ fn }) => !fn.slugBodyField && !fn.slugParam)
      .map(({ route }) => `${route.method} ${route.path}`);
    expect(unguarded).toEqual([]);
  });

  it.each(MALFORMED_BODIES)(
    "%s -> 400 before any workspace lookup",
    async (_label, contentType, body) => {
      const { app, reached } = appFor(bodySlugRoutes);
      await withServer(app, async (baseUrl) => {
        for (const { route } of bodySlugRoutes) {
          const res = await fetch(`${baseUrl}${route.path}`, {
            method: route.method,
            headers: { "content-type": contentType },
            body,
          });
          expect(res.status).toBe(400);
          const payload = await res.json();
          expect(typeof payload.error).toBe("string");
          expect(JSON.stringify(payload)).not.toMatch(/\bat .*\.js:\d+/);
        }
      });
      expect(reached).not.toHaveBeenCalled();
      expect(Workspace.getWithUser).not.toHaveBeenCalled();
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
    }
  );

  it("a well-formed body still resolves the workspace (unknown workspace -> 404)", async () => {
    const { app, reached } = appFor(bodySlugRoutes);
    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/v1/openai/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "finance", messages: [] }),
      });
      expect(res.status).toBe(404);
    });
    expect(Workspace.getWithUser).toHaveBeenCalledWith(ALICE, {
      slug: "finance",
    });
    expect(reached).not.toHaveBeenCalled();
  });
});

describe("apiWorkspaceMember with a body field", () => {
  it("passes a malformed body to the error handler as a 400", async () => {
    const middleware = apiWorkspaceMember(jsonBodyField("model"));
    const next = jest.fn();
    middleware({ body: "x", params: {} }, { locals: {} }, next);
    await new Promise((resolve) => setImmediate(resolve));
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0]).toMatchObject({
      name: "HttpError",
      status: 400,
    });
  });
});

describe("unified error handler", () => {
  it("answers a throwing handler with 500, no stack, and a requestId field", async () => {
    const { app } = appFor([], (a) => {
      a.get(
        "/boom",
        asyncRoute(async () => {
          throw new Error("secret internal detail");
        })
      );
      a.get("/sync-boom", () => {
        throw new Error("sync internal detail");
      });
    });
    await withServer(app, async (baseUrl) => {
      for (const path of ["/boom", "/sync-boom"]) {
        const res = await fetch(`${baseUrl}${path}`);
        expect(res.status).toBe(500);
        const text = await res.text();
        expect(JSON.parse(text)).toEqual({
          error: "Internal server error.",
          requestId: null,
        });
        expect(text).not.toMatch(/internal detail|\.js:\d+/);
      }
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(unhandled).toEqual([]);
  });
});

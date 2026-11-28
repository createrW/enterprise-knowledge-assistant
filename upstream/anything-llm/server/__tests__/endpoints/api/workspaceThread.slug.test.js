/* eslint-env jest */
// models-9：自定义线程 slug 冲突返回 409 与固定文案，不回传数据库报错；
// identity-9：/v1 对话列表的 limit 最多 1000。
const STORAGE_DIR = require("fs").mkdtempSync(
  require("path").join(require("os").tmpdir(), "api-thread-slug-")
);
process.env.STORAGE_DIR = STORAGE_DIR;
afterAll(() =>
  require("fs").rmSync(STORAGE_DIR, { recursive: true, force: true })
);

jest.mock("pkce-challenge", () => ({
  default: async () => ({ code_verifier: "", code_challenge: "" }),
}));
jest.mock("../../../utils/prisma", () => ({
  workspace_threads: { create: jest.fn() },
}));
jest.mock("../../../models/workspace", () => ({
  Workspace: {
    getWithUser: jest.fn(async () => ({ id: 1, slug: "rd", name: "研发部" })),
    get: jest.fn(),
  },
}));
jest.mock("../../../models/workspaceChats", () => ({
  WorkspaceChats: {
    forWorkspaceByUser: jest.fn(async () => []),
    forWorkspace: jest.fn(async () => []),
    forWorkspaceByApiSessionId: jest.fn(async () => []),
  },
}));
jest.mock("../../../models/telemetry", () => ({
  Telemetry: { sendTelemetry: jest.fn(async () => {}) },
}));
jest.mock("../../../models/eventLogs", () => ({
  EventLogs: {
    logEvent: jest.fn(async () => ({ eventLog: {}, message: null })),
  },
}));

const express = require("express");
const bodyParser = require("body-parser");
const prisma = require("../../../utils/prisma");
const { WorkspaceThread } = require("../../../models/workspaceThread");
const { WorkspaceChats } = require("../../../models/workspaceChats");
const { validApiKey } = require("../../../utils/middleware/validApiKey");
const { httpErrorHandler } = require("../../../utils/http/asyncRoute");
const {
  apiWorkspaceThreadEndpoints,
} = require("../../../endpoints/api/workspaceThread");
const { apiWorkspaceEndpoints } = require("../../../endpoints/api/workspace");

const ALICE = { id: 2, username: "alice", role: "default", suspended: 0 };
const PRISMA_UNIQUE_ERROR = Object.assign(
  new Error(
    "Unique constraint failed on the fields: (`slug`) in workspace_threads_slug_key"
  ),
  { code: "P2002" }
);

function routeApp(register, key) {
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
  const route = routes.find((r) => `${r.method} ${r.path}` === key);
  const asAlice = (_request, response, next) => {
    response.locals.multiUserMode = true;
    response.locals.user = ALICE;
    response.locals.apiKey = { id: 9, secretPrefix: "ALICEK0-" };
    next();
  };
  const app = express();
  app.use(bodyParser.json());
  app[route.method.toLowerCase()](
    route.path,
    ...route.handlers.map((h) => (h === validApiKey ? asAlice : h))
  );
  app.use(httpErrorHandler);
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
    return { status: res.status, body: await res.json() };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

let consoleSpies;
beforeEach(() => {
  jest.clearAllMocks();
  consoleSpies = ["log", "warn", "error"].map((level) =>
    jest.spyOn(console, level).mockImplementation(() => {})
  );
});
afterEach(() => consoleSpies.forEach((spy) => spy.mockRestore()));

describe("WorkspaceThread.new", () => {
  it("a taken custom slug is a conflict with a fixed message", async () => {
    prisma.workspace_threads.create.mockRejectedValue(PRISMA_UNIQUE_ERROR);
    const result = await WorkspaceThread.new({ id: 1 }, ALICE.id, {
      slug: "taken",
    });
    expect(result).toEqual({
      thread: null,
      message: WorkspaceThread.SLUG_UNAVAILABLE,
      conflict: true,
    });
  });

  it("other database errors return a generic message", async () => {
    prisma.workspace_threads.create.mockRejectedValue(
      new Error("SQLITE_BUSY: database is locked")
    );
    const result = await WorkspaceThread.new({ id: 1 }, ALICE.id, {});
    expect(result).toEqual({
      thread: null,
      message: "Could not create the thread.",
      conflict: false,
    });
  });
});

describe("POST /v1/workspace/:slug/thread/new", () => {
  const app = () =>
    routeApp(
      apiWorkspaceThreadEndpoints,
      "POST /v1/workspace/:slug/thread/new"
    );

  it("answers a slug conflict with 409 and no database details", async () => {
    prisma.workspace_threads.create.mockRejectedValue(PRISMA_UNIQUE_ERROR);
    const res = await call(app(), "POST", "/v1/workspace/rd/thread/new", {
      slug: "taken",
    });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      thread: null,
      message: WorkspaceThread.SLUG_UNAVAILABLE,
    });
    expect(JSON.stringify(res.body)).not.toMatch(
      /constraint|workspace_threads/
    );
  });

  it("still creates threads normally", async () => {
    prisma.workspace_threads.create.mockImplementation(async ({ data }) => ({
      id: 5,
      ...data,
    }));
    const res = await call(app(), "POST", "/v1/workspace/rd/thread/new", {
      name: "周报",
      slug: "weekly",
    });
    expect(res.status).toBe(200);
    expect(res.body.thread).toMatchObject({
      slug: "weekly",
      user_id: ALICE.id,
    });
  });
});

describe("GET /v1/workspace/:slug/chats", () => {
  it("caps limit at 1000", async () => {
    const app = routeApp(
      apiWorkspaceEndpoints,
      "GET /v1/workspace/:slug/chats"
    );
    const res = await call(
      app,
      "GET",
      "/v1/workspace/rd/chats?limit=100000000"
    );
    expect(res.status).toBe(200);
    expect(WorkspaceChats.forWorkspaceByUser).toHaveBeenCalledWith(
      1,
      ALICE.id,
      1000,
      { createdAt: "asc" }
    );
  });
});

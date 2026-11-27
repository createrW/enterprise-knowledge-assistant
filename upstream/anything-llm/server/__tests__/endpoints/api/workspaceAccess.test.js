/* eslint-env jest */
// Developer API access levels, exercised over real HTTP with the real middleware
// chain (validApiKey + apiAccess) and stubbed models.
const express = require("express");
const bodyParser = require("body-parser");

jest.mock("../../../models/systemSettings", () => ({
  SystemSettings: { isMultiUserMode: jest.fn() },
}));
jest.mock("../../../models/apiKeys", () => ({
  ApiKey: {
    findBySecret: jest.fn(),
    filterFields: jest.fn((apiKey) => apiKey),
    touchLastUsed: jest.fn(),
  },
}));
jest.mock("../../../models/user", () => ({
  User: {
    get: jest.fn(),
    filterFields: jest.fn(({ password: _password, ...user }) => user),
  },
}));
jest.mock("../../../models/workspace", () => ({
  Workspace: { get: jest.fn(), getWithUser: jest.fn() },
}));
jest.mock("../../../models/workspaceThread", () => ({
  WorkspaceThread: { get: jest.fn() },
}));

const { SystemSettings } = require("../../../models/systemSettings");
const { ApiKey } = require("../../../models/apiKeys");
const { User } = require("../../../models/user");
const { Workspace } = require("../../../models/workspace");
const { WorkspaceThread } = require("../../../models/workspaceThread");
const { validApiKey } = require("../../../utils/middleware/validApiKey");
const {
  apiAuthenticated,
  apiAdminOnly,
  apiMemberScoped,
  apiWorkspaceMember,
  apiThreadOwner,
  actingApiUser,
} = require("../../../utils/middleware/apiAccess");

const USERS = {
  admin: { id: 1, username: "admin", role: "admin", suspended: 0 },
  alice: { id: 2, username: "alice", role: "default", suspended: 0 },
  bob: { id: 3, username: "bob", role: "default", suspended: 0 },
};
const WORKSPACES = {
  rd: { id: 10, slug: "rd", members: [USERS.alice.id] },
  finance: { id: 20, slug: "finance", members: [USERS.bob.id] },
};
const THREADS = [
  { id: 100, slug: "alice-thread", workspace_id: 10, user_id: USERS.alice.id },
  { id: 101, slug: "carol-thread", workspace_id: 10, user_id: 99 },
];
const KEYS = {
  "admin-key": USERS.admin,
  "alice-key": USERS.alice,
  "bob-key": USERS.bob,
};

function buildApp() {
  const app = express();
  app.use(bodyParser.json());
  const ok = (_req, res) => res.json({ ok: true });
  app.get("/v1/auth", [validApiKey, apiAuthenticated], ok);
  app.get("/v1/admin/thing", [validApiKey, apiAdminOnly], ok);
  app.get("/v1/workspaces", [validApiKey, apiMemberScoped], ok);
  app.get(
    "/v1/workspace/:slug",
    [validApiKey, apiWorkspaceMember()],
    (req, res) => res.json({ slug: res.locals.workspace.slug })
  );
  app.post(
    "/v1/openai/chat",
    [validApiKey, apiWorkspaceMember((req) => req.body.model)],
    (req, res) => res.json({ slug: res.locals.workspace.slug })
  );
  app.get(
    "/v1/workspace/:slug/thread/:threadSlug",
    [validApiKey, apiThreadOwner],
    (req, res) => res.json({ thread: res.locals.thread.slug })
  );
  app.post("/v1/act-as", [validApiKey, apiAuthenticated], async (req, res) =>
    res.json({
      userId: (await actingApiUser(res, req.body.userId))?.id ?? null,
    })
  );
  return app;
}

let server;
let baseUrl;

beforeAll(async () => {
  server = buildApp().listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
  jest.clearAllMocks();
  SystemSettings.isMultiUserMode.mockResolvedValue(true);
  ApiKey.findBySecret.mockImplementation(async (secret) => {
    if (secret === "unbound-key") return { id: 9, userId: null, user: null };
    const user = KEYS[secret];
    return user ? { id: user.id, userId: user.id, user: { ...user } } : null;
  });
  User.get.mockImplementation(
    async ({ id }) => Object.values(USERS).find((u) => u.id === id) || null
  );
  Workspace.get.mockImplementation(
    async ({ slug }) => WORKSPACES[slug] || null
  );
  Workspace.getWithUser.mockImplementation(async (user, { slug }) => {
    const workspace = WORKSPACES[slug];
    if (!workspace) return null;
    if (user.role === "admin" || workspace.members.includes(user.id))
      return workspace;
    return null;
  });
  WorkspaceThread.get.mockImplementation(
    async (clause) =>
      THREADS.find((t) =>
        Object.entries(clause).every(([key, value]) => t[key] === value)
      ) || null
  );
});

async function call(path, key, { method = "GET", body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

describe("admin level", () => {
  it("rejects non-admin users with 403", async () => {
    expect((await call("/v1/admin/thing", "alice-key")).status).toBe(403);
  });

  it("allows administrators", async () => {
    expect((await call("/v1/admin/thing", "admin-key")).status).toBe(200);
  });
});

describe("member level", () => {
  it("resolves a workspace the caller belongs to", async () => {
    expect(await call("/v1/workspace/rd", "alice-key")).toEqual({
      status: 200,
      body: { slug: "rd" },
    });
  });

  it("answers 404 for another department's workspace, exactly like an unknown one", async () => {
    const other = await call("/v1/workspace/finance", "alice-key");
    const unknown = await call("/v1/workspace/nope", "alice-key");

    expect(other.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(Object.keys(other.body)).toEqual(Object.keys(unknown.body));
  });

  it("lets administrators reach every workspace", async () => {
    expect((await call("/v1/workspace/finance", "admin-key")).status).toBe(200);
  });

  it("checks membership for workspaces addressed in the request body", async () => {
    const denied = await call("/v1/openai/chat", "alice-key", {
      method: "POST",
      body: { model: "finance" },
    });
    const allowed = await call("/v1/openai/chat", "alice-key", {
      method: "POST",
      body: { model: "rd" },
    });

    expect(denied.status).toBe(404);
    expect(allowed).toEqual({ status: 200, body: { slug: "rd" } });
  });
});

describe("self level (threads)", () => {
  it("allows the owner of the thread", async () => {
    expect(
      await call("/v1/workspace/rd/thread/alice-thread", "alice-key")
    ).toEqual({ status: 200, body: { thread: "alice-thread" } });
  });

  it("hides a colleague's thread in the same workspace", async () => {
    const res = await call("/v1/workspace/rd/thread/carol-thread", "alice-key");
    expect(res.status).toBe(404);
    expect(WorkspaceThread.get).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: USERS.alice.id })
    );
  });

  it("hides threads of workspaces the caller does not belong to", async () => {
    const res = await call("/v1/workspace/rd/thread/alice-thread", "bob-key");
    expect(res.status).toBe(404);
    expect(WorkspaceThread.get).not.toHaveBeenCalled();
  });

  it("lets administrators reach any thread", async () => {
    expect(
      (await call("/v1/workspace/rd/thread/carol-thread", "admin-key")).status
    ).toBe(200);
  });
});

describe("acting user", () => {
  it("ignores a userId supplied by a non-admin", async () => {
    const res = await call("/v1/act-as", "alice-key", {
      method: "POST",
      body: { userId: USERS.bob.id },
    });
    expect(res.body).toEqual({ userId: USERS.alice.id });
  });

  it("honors a userId supplied by an administrator", async () => {
    const res = await call("/v1/act-as", "admin-key", {
      method: "POST",
      body: { userId: USERS.bob.id },
    });
    expect(res.body).toEqual({ userId: USERS.bob.id });
  });
});

describe("keys without a usable identity", () => {
  it.each([
    "/v1/auth",
    "/v1/admin/thing",
    "/v1/workspaces",
    "/v1/workspace/rd",
    "/v1/workspace/rd/thread/alice-thread",
  ])("an unbound key gets 401 on %s", async (path) => {
    expect((await call(path, "unbound-key")).status).toBe(401);
  });
});

describe("single-user mode", () => {
  beforeEach(() => SystemSettings.isMultiUserMode.mockResolvedValue(false));

  it.each([
    "/v1/auth",
    "/v1/admin/thing",
    "/v1/workspaces",
    "/v1/workspace/finance",
    "/v1/workspace/rd/thread/carol-thread",
  ])("any valid key may call %s, as before", async (path) => {
    expect((await call(path, "unbound-key")).status).toBe(200);
  });

  it("does not act as any user", async () => {
    const res = await call("/v1/act-as", "unbound-key", {
      method: "POST",
      body: { userId: USERS.bob.id },
    });
    expect(res.body).toEqual({ userId: null });
  });
});

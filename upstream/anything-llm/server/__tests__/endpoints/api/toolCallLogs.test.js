/* eslint-env jest */
// 通过真实 HTTP、真实中间件链（validApiKey + apiAccess）和真实的 ToolCallLog 模型，
// 验证 GET /v1/tool-call-logs 的可见性规则。只有数据库和 key 的查找使用桩。
const express = require("express");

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
    where: jest.fn(),
    filterFields: jest.fn(({ password: _password, ...user }) => user),
  },
}));
jest.mock("../../../models/workspace", () => ({
  Workspace: { get: jest.fn(), getWithUser: jest.fn() },
}));
jest.mock("../../../models/workspaceThread", () => ({
  WorkspaceThread: { get: jest.fn() },
}));
jest.mock("../../../utils/prisma", () => {
  const rows = [];
  const matches = (row, where = {}) =>
    Object.entries(where).every(([field, value]) => row[field] === value);
  return {
    __rows: rows,
    tool_call_logs: {
      count: jest.fn(
        async ({ where }) => rows.filter((r) => matches(r, where)).length
      ),
      findMany: jest.fn(async ({ where, skip = 0, take = 50 }) =>
        rows
          .filter((r) => matches(r, where))
          .sort((a, b) => b.id - a.id)
          .slice(skip, skip + take)
      ),
    },
  };
});

const prisma = require("../../../utils/prisma");
const { SystemSettings } = require("../../../models/systemSettings");
const { ApiKey } = require("../../../models/apiKeys");
const { User } = require("../../../models/user");
const {
  apiToolCallLogEndpoints,
} = require("../../../endpoints/api/toolCallLogs");

const USERS = {
  admin: { id: 1, username: "admin", role: "admin", suspended: 0 },
  alice: { id: 2, username: "alice", role: "default", suspended: 0 },
  bob: { id: 3, username: "bob", role: "default", suspended: 0 },
};
const KEYS = {
  "admin-key": USERS.admin,
  "alice-key": USERS.alice,
  "bob-key": USERS.bob,
};
const LOGS = [
  { id: 1, userId: 2, channel: "web", status: "succeeded" },
  { id: 2, userId: 3, channel: "web", status: "succeeded" },
  { id: 3, userId: 2, channel: "api", status: "approval_required" },
  { id: 4, userId: 1, channel: "web", status: "failed" },
].map((log) => ({
  workspaceId: 10,
  serverName: "tickets",
  toolName: "ticket_lookup",
  approved: false,
  arguments: "{}",
  resultPreview: null,
  error: null,
  durationMs: 5,
  apiKeyPrefix: log.channel === "api" ? "abcd1234" : null,
  createdAt: new Date(2026, 10, 27, 8, log.id),
  ...log,
}));

let server;
let baseUrl;

beforeAll(async () => {
  const app = express();
  apiToolCallLogEndpoints(app);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
  jest.clearAllMocks();
  prisma.__rows.splice(0, prisma.__rows.length, ...LOGS);
  SystemSettings.isMultiUserMode.mockResolvedValue(true);
  ApiKey.findBySecret.mockImplementation(async (secret) => {
    if (secret === "unbound-key") return { id: 9, userId: null, user: null };
    const user = KEYS[secret];
    return user ? { id: user.id, userId: user.id, user: { ...user } } : null;
  });
  User.where.mockImplementation(async ({ id }) =>
    Object.values(USERS).filter((user) => id.in.includes(user.id))
  );
});

async function logs(key, query = "") {
  const res = await fetch(`${baseUrl}/v1/tool-call-logs${query}`, {
    headers: key ? { Authorization: `Bearer ${key}` } : {},
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

const userIds = (body) => body.logs.map((log) => log.userId);

describe("GET /v1/tool-call-logs", () => {
  it("gives a regular user's key only that user's records, newest first", async () => {
    const { status, body } = await logs("alice-key");
    expect(status).toBe(200);
    expect(body.scope).toBe("mine");
    expect(body.logs.map((log) => log.id)).toEqual([3, 1]);
    expect(body.total).toBe(2);
    expect(body.pageSize).toBe(50);
    expect(body.logs.every((log) => !("username" in log))).toBe(true);
    expect(body.logs[0].apiKeyPrefix).toBe("abcd1234");
    expect(Array.isArray(body.statuses)).toBe(true);
  });

  it("ignores a regular user's attempt to read someone else's records", async () => {
    const asBob = await logs("alice-key", "?userId=3&scope=all");
    expect(asBob.status).toBe(200);
    expect(asBob.body.scope).toBe("mine");
    expect(userIds(asBob.body)).toEqual([2, 2]);

    const bob = await logs("bob-key", "?userId=2");
    expect(userIds(bob.body)).toEqual([3]);
  });

  it("gives an administrator's key everyone's records with usernames and filters", async () => {
    const all = await logs("admin-key");
    expect(all.body.scope).toBe("all");
    expect(all.body.total).toBe(4);
    expect(all.body.logs.map((log) => [log.userId, log.username])).toEqual([
      [1, "admin"],
      [2, "alice"],
      [3, "bob"],
      [2, "alice"],
    ]);

    expect(userIds((await logs("admin-key", "?userId=2")).body)).toEqual([
      2, 2,
    ]);
    const required = await logs("admin-key", "?status=approval_required");
    expect(required.body.logs.map((log) => log.id)).toEqual([3]);

    const own = await logs("admin-key", "?scope=mine");
    expect(own.body.scope).toBe("mine");
    expect(userIds(own.body)).toEqual([1]);
  });

  it("answers a non-numeric or out-of-range user filter with an empty page, not an error", async () => {
    for (const userId of ["abc", "1e20", "2.5"]) {
      const { status, body } = await logs("admin-key", `?userId=${userId}`);
      expect(status).toBe(200);
      expect(body.logs).toEqual([]);
      expect(body.total).toBe(0);
    }
  });

  it("keeps a regular user's view to their own records when query parameters are repeated", async () => {
    const { status, body } = await logs(
      "alice-key",
      "?userId=3&userId=1&scope=all&scope=mine&status=failed&status=succeeded&page=1&page=2"
    );
    expect(status).toBe(200);
    expect(body.scope).toBe("mine");
    expect(userIds(body).every((id) => id === 2)).toBe(true);
    expect(body.total).toBe(2);
  });

  it("answers 500 when the records cannot be read", async () => {
    const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
    prisma.tool_call_logs.count.mockRejectedValueOnce(
      new Error("database is locked")
    );
    expect((await logs("alice-key")).status).toBe(500);
    quiet.mockRestore();
  });

  it("rejects requests without a usable key", async () => {
    expect((await logs(null)).status).toBe(403);
    expect((await logs("unknown-key")).status).toBe(403);
    expect((await logs("unbound-key")).status).toBe(401);
    expect(prisma.tool_call_logs.findMany).not.toHaveBeenCalled();
  });

  it("shows every record in single-user mode, where keys have no user", async () => {
    SystemSettings.isMultiUserMode.mockResolvedValue(false);
    ApiKey.findBySecret.mockResolvedValue({ id: 5, userId: null, user: null });
    const { status, body } = await logs("instance-key");
    expect(status).toBe(200);
    expect(body.scope).toBe("all");
    expect(body.total).toBe(4);
    expect(body.logs.every((log) => !("username" in log))).toBe(true);
  });
});

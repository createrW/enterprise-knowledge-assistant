/* eslint-env jest */
// 通过真实 HTTP 验证自助与管理员的 key 管理，使用真实的 ApiKey model，
// 底层由内存中的 prisma 替身支撑。
const express = require("express");
const bodyParser = require("body-parser");

const STORAGE_DIR = require("fs").mkdtempSync(
  require("path").join(require("os").tmpdir(), "user-api-keys-")
);
process.env.STORAGE_DIR = STORAGE_DIR;
afterAll(() =>
  require("fs").rmSync(STORAGE_DIR, { recursive: true, force: true })
);

const mockState = { multiUser: true };
const mockUsers = {
  admin: { id: 1, username: "admin", role: "admin", suspended: 0 },
  alice: { id: 2, username: "alice", role: "default", suspended: 0 },
  bob: { id: 3, username: "bob", role: "default", suspended: 0 },
};

jest.mock("../../utils/middleware/validatedRequest", () => ({
  validatedRequest: (request, response, next) => {
    response.locals.multiUserMode = mockState.multiUser;
    const user = mockUsers[request.header("x-test-user")];
    if (user) response.locals.user = user;
    next();
  },
}));
jest.mock("../../models/systemSettings", () => ({
  SystemSettings: {
    isMultiUserMode: jest.fn(async () => mockState.multiUser),
  },
}));
jest.mock("../../models/eventLogs", () => ({
  EventLogs: { logEvent: jest.fn() },
}));
jest.mock("../../models/user", () => ({
  User: {
    get: jest.fn(
      async ({ id }) =>
        Object.values(mockUsers).find((u) => u.id === Number(id)) || null
    ),
  },
}));
jest.mock("../../utils/prisma", () => {
  const mockDb = { api_keys: [], nextId: 1 };
  const matches = (row, where = {}) =>
    Object.entries(where).every(([key, value]) => row[key] === value);
  const pick = (row, select) =>
    select
      ? Object.fromEntries(
          Object.keys(select)
            .filter((k) => select[k] && k !== "user")
            .map((k) => [k, row[k]])
        )
      : { ...row };
  return {
    __db: mockDb,
    users: {
      findUnique: jest.fn(async ({ where }) => {
        const users = [
          { id: 1, username: "admin" },
          { id: 2, username: "alice" },
          { id: 3, username: "bob" },
        ];
        return users.find((u) => u.id === where.id) || null;
      }),
    },
    api_keys: {
      create: jest.fn(async ({ data, select }) => {
        const row = {
          id: mockDb.nextId++,
          legacyDisabled: false,
          lastUsedAt: null,
          createdAt: new Date(),
          lastUpdatedAt: new Date(),
          ...data,
        };
        mockDb.api_keys.push(row);
        return pick(row, select);
      }),
      findFirst: jest.fn(async ({ where, select }) => {
        const row = mockDb.api_keys.find((r) => matches(r, where));
        return row ? pick(row, select) : null;
      }),
      findMany: jest.fn(async ({ where, select }) =>
        mockDb.api_keys
          .filter((r) => matches(r, where))
          .map((r) => pick(r, select))
      ),
      update: jest.fn(async ({ where, data, select }) => {
        const row = mockDb.api_keys.find((r) => matches(r, where));
        if (!row) throw new Error("Record to update not found.");
        Object.assign(row, data);
        return pick(row, select);
      }),
      deleteMany: jest.fn(async ({ where }) => {
        const before = mockDb.api_keys.length;
        mockDb.api_keys = mockDb.api_keys.filter((r) => !matches(r, where));
        return { count: before - mockDb.api_keys.length };
      }),
      count: jest.fn(
        async ({ where } = {}) =>
          mockDb.api_keys.filter((r) => matches(r, where)).length
      ),
    },
    // ApiKey.create 在交互式事务里计数并插入。
    $executeRawUnsafe: jest.fn(async () => 0),
    $transaction: jest.fn(async (fn) => fn(require("../../utils/prisma"))),
  };
});

const prisma = require("../../utils/prisma");
const { EventLogs } = require("../../models/eventLogs");
const { userApiKeyEndpoints } = require("../../endpoints/userApiKeys");
const { adminEndpoints } = require("../../endpoints/admin");

let server;
let baseUrl;

beforeAll(async () => {
  const app = express();
  app.use(bodyParser.json());
  userApiKeyEndpoints(app);
  adminEndpoints(app);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
  jest.clearAllMocks();
  mockState.multiUser = true;
  prisma.__db.api_keys = [];
  prisma.__db.nextId = 1;
});

async function call(method, path, user, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(user ? { "x-test-user": user } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

describe("self-service keys", () => {
  it("creates a key owned by the caller and shows its secret only once", async () => {
    const created = await call("POST", "/user/api-keys/new", "alice", {
      name: "laptop cli",
    });
    expect(created.status).toBe(200);
    const { apiKey } = created.data;
    expect(apiKey).toMatchObject({
      name: "laptop cli",
      userId: mockUsers.alice.id,
      createdBy: mockUsers.alice.id,
    });
    expect(typeof apiKey.secret).toBe("string");

    const listed = await call("GET", "/user/api-keys", "alice");
    expect(listed.status).toBe(200);
    expect(listed.data.apiKeys).toHaveLength(1);
    expect(listed.data.apiKeys[0]).toMatchObject({
      id: apiKey.id,
      secretPrefix: apiKey.secret.slice(0, 8),
    });
    expect(JSON.stringify(listed.data)).not.toContain(apiKey.secret);
    expect(EventLogs.logEvent).toHaveBeenCalledWith(
      "api_key_created",
      expect.objectContaining({ owner: "alice" }),
      mockUsers.alice.id
    );
  });

  it("only lists the caller's own keys", async () => {
    await call("POST", "/user/api-keys/new", "alice", { name: "a" });
    await call("POST", "/user/api-keys/new", "bob", { name: "b" });

    const listed = await call("GET", "/user/api-keys", "bob");
    expect(listed.data.apiKeys.map((k) => k.name)).toEqual(["b"]);
  });

  it("revokes the caller's own key and refuses someone else's with 404", async () => {
    const own = (await call("POST", "/user/api-keys/new", "alice", {})).data
      .apiKey;
    const other = (await call("POST", "/user/api-keys/new", "bob", {})).data
      .apiKey;

    expect(
      (await call("DELETE", `/user/api-keys/${other.id}`, "alice")).status
    ).toBe(404);
    expect(prisma.__db.api_keys.map((k) => k.id)).toContain(other.id);

    expect(
      (await call("DELETE", `/user/api-keys/${own.id}`, "alice")).status
    ).toBe(200);
    expect(
      (await call("DELETE", `/user/api-keys/${own.id}`, "alice")).status
    ).toBe(404);
  });

  it("does not let an admin revoke other users' keys through the self-service route", async () => {
    const aliceKey = (await call("POST", "/user/api-keys/new", "alice", {}))
      .data.apiKey;
    expect(
      (await call("DELETE", `/user/api-keys/${aliceKey.id}`, "admin")).status
    ).toBe(404);
  });

  it("is not available in single-user mode", async () => {
    mockState.multiUser = false;
    expect((await call("GET", "/user/api-keys")).status).toBe(401);
    expect((await call("POST", "/user/api-keys/new", null, {})).status).toBe(
      401
    );
  });
});

describe("admin key management", () => {
  function insertLegacyKey() {
    const row = {
      id: prisma.__db.nextId++,
      name: "legacy-ops-key",
      secretHash: "h",
      secretPrefix: "ABCDEFG-",
      createdBy: mockUsers.admin.id,
      userId: mockUsers.admin.id,
      legacyDisabled: true,
      lastUsedAt: null,
      createdAt: new Date(),
      lastUpdatedAt: new Date(),
    };
    prisma.__db.api_keys.push(row);
    return row;
  }

  it("issues a key on behalf of a user", async () => {
    const res = await call("POST", "/admin/generate-api-key", "admin", {
      name: "for alice",
      userId: mockUsers.alice.id,
    });
    expect(res.status).toBe(200);
    expect(res.data.apiKey).toMatchObject({
      userId: mockUsers.alice.id,
      createdBy: mockUsers.admin.id,
    });
  });

  it("reassigns a legacy key to another user, enables it and logs the change", async () => {
    const legacy = insertLegacyKey();

    const res = await call(
      "POST",
      `/admin/api-keys/${legacy.id}/assign-owner`,
      "admin",
      {
        userId: mockUsers.alice.id,
      }
    );
    expect(res.status).toBe(200);
    expect(res.data.apiKey).toMatchObject({
      id: legacy.id,
      userId: mockUsers.alice.id,
      legacyDisabled: false,
    });
    expect(EventLogs.logEvent).toHaveBeenCalledWith(
      "api_key_owner_assigned",
      expect.objectContaining({
        keyId: legacy.id,
        previousOwner: "admin",
        owner: "alice",
        wasLegacyDisabled: true,
        assignedBy: "admin",
      }),
      mockUsers.admin.id
    );
  });

  it("rejects unknown keys and unknown users without changing anything", async () => {
    const legacy = insertLegacyKey();
    expect(
      (
        await call("POST", "/admin/api-keys/999/assign-owner", "admin", {
          userId: 2,
        })
      ).status
    ).toBe(404);
    expect(
      (
        await call(
          "POST",
          `/admin/api-keys/${legacy.id}/assign-owner`,
          "admin",
          { userId: 999 }
        )
      ).status
    ).toBe(400);
    expect(prisma.__db.api_keys[0]).toMatchObject({
      userId: 1,
      legacyDisabled: true,
    });
  });

  it("refuses non-admin users", async () => {
    const legacy = insertLegacyKey();
    const res = await call(
      "POST",
      `/admin/api-keys/${legacy.id}/assign-owner`,
      "alice",
      {
        userId: mockUsers.alice.id,
      }
    );
    expect(res.status).toBe(401);
    expect(prisma.__db.api_keys[0]).toMatchObject({
      userId: 1,
      legacyDisabled: true,
    });
    expect((await call("GET", "/admin/api-keys", "alice")).status).toBe(401);
  });
});

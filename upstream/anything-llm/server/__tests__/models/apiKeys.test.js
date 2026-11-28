/* eslint-env jest */
const crypto = require("crypto");

// ApiKey 所用 prisma model 的最小内存替身，使测试
// 能执行真实的 model 逻辑（哈希、归属、字段过滤）。
jest.mock("../../utils/prisma", () => {
  const mockDb = { api_keys: [], users: [], nextId: 1 };
  const matchValue = (actual, value) => {
    if (value && typeof value === "object" && !(value instanceof Date)) {
      if ("not" in value) return actual !== value.not;
      if ("lt" in value) return actual != null && actual < value.lt;
    }
    if (value instanceof Date) return actual?.getTime?.() === value.getTime();
    return actual === value;
  };
  const matches = (row, where = {}) =>
    Object.entries(where).every(([key, value]) =>
      key === "OR"
        ? value.some((clause) => matches(row, clause))
        : matchValue(row[key], value)
    );
  const pick = (row, select) => {
    if (!select) return { ...row };
    const out = {};
    for (const [key, value] of Object.entries(select)) {
      if (key === "user") {
        const user = mockDb.users.find((u) => u.id === row.userId) || null;
        out.user = user && value.select ? pick(user, value.select) : user;
      } else if (value) out[key] = row[key];
    }
    return out;
  };
  const withUser = (row, include) =>
    include?.user
      ? { ...row, user: mockDb.users.find((u) => u.id === row.userId) || null }
      : { ...row };

  return {
    __db: mockDb,
    users: {
      findUnique: jest.fn(
        async ({ where }) => mockDb.users.find((u) => u.id === where.id) || null
      ),
    },
    api_keys: {
      create: jest.fn(async ({ data, select }) => {
        const row = {
          id: mockDb.nextId++,
          secret: null,
          lastUsedAt: null,
          legacyDisabled: false,
          createdAt: new Date(),
          lastUpdatedAt: new Date(),
          ...data,
        };
        mockDb.api_keys.push(row);
        return pick(row, select);
      }),
      findUnique: jest.fn(async ({ where, include }) => {
        const row = mockDb.api_keys.find((r) => matches(r, where));
        return row ? withUser(row, include) : null;
      }),
      findFirst: jest.fn(async ({ where, select }) => {
        const row = mockDb.api_keys.find((r) => matches(r, where));
        return row ? pick(row, select) : null;
      }),
      findMany: jest.fn(async ({ where, select, orderBy } = {}) => {
        let rows = mockDb.api_keys.filter((r) => matches(r, where));
        if (orderBy?.createdAt === "desc")
          rows = [...rows].sort((a, b) => b.createdAt - a.createdAt);
        return rows.map((r) => pick(r, select));
      }),
      update: jest.fn(async ({ where, data, select }) => {
        const row = mockDb.api_keys.find((r) => matches(r, where));
        if (!row) throw new Error("Record to update not found.");
        Object.assign(row, data);
        return pick(row, select);
      }),
      // 与 SQLite 的单条 UPDATE 一样：条件在写入时求值，同一时刻只有满足条件的那次真正写入
      updateMany: jest.fn(async ({ where, data }) => {
        const rows = mockDb.api_keys.filter((r) => matches(r, where));
        for (const row of rows) Object.assign(row, data);
        return { count: rows.length };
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
    // 交互式事务：替身按顺序执行回调，回调里抛错则整体失败。
    $executeRawUnsafe: jest.fn(async () => 0),
    $transaction: jest.fn(async (fn) => fn(require("../../utils/prisma"))),
  };
});

const prisma = require("../../utils/prisma");
const { ApiKey } = require("../../models/apiKeys");

const sha256 = (value) =>
  crypto.createHash("sha256").update(value).digest("hex");
const ADMIN = { id: 1, username: "admin", role: "admin", suspended: 0 };
const ALICE = { id: 2, username: "alice", role: "default", suspended: 0 };
const BOB = { id: 3, username: "bob", role: "default", suspended: 0 };

function insertKey(fields) {
  const row = {
    id: prisma.__db.nextId++,
    name: null,
    secret: null,
    secretHash: null,
    secretPrefix: null,
    createdBy: null,
    userId: null,
    lastUsedAt: null,
    legacyDisabled: false,
    createdAt: new Date(),
    lastUpdatedAt: new Date(),
    ...fields,
  };
  prisma.__db.api_keys.push(row);
  return row;
}

beforeEach(() => {
  jest.clearAllMocks();
  prisma.__db.api_keys = [];
  prisma.__db.users = [{ ...ADMIN }, { ...ALICE }, { ...BOB }];
  prisma.__db.nextId = 1;
});

describe("ApiKey.create", () => {
  it("returns the plaintext secret once and stores only its hash and prefix", async () => {
    const { apiKey, error } = await ApiKey.create({
      name: "  alice-cli  ",
      userId: ALICE.id,
      createdBy: ADMIN.id,
    });

    expect(error).toBeNull();
    expect(typeof apiKey.secret).toBe("string");
    expect(apiKey).toMatchObject({
      name: "alice-cli",
      userId: ALICE.id,
      createdBy: ADMIN.id,
      secretPrefix: apiKey.secret.slice(0, 8),
    });
    expect(apiKey.secretHash).toBeUndefined();

    const [stored] = prisma.__db.api_keys;
    expect(stored.secret).toBeNull();
    expect(stored.secretHash).toBe(sha256(apiKey.secret));
    expect(JSON.stringify(stored)).not.toContain(apiKey.secret);
  });

  it("creates ownerless keys when no user is given (single-user mode)", async () => {
    const { apiKey } = await ApiKey.create({ name: null });
    expect(apiKey.userId).toBeNull();
    expect(apiKey.createdBy).toBeNull();
  });
});

describe("ApiKey.findBySecret", () => {
  it("resolves a key and its owner by comparing hashes only", async () => {
    const { apiKey } = await ApiKey.create({ userId: ALICE.id });

    const found = await ApiKey.findBySecret(apiKey.secret);
    expect(found).toMatchObject({ id: apiKey.id, userId: ALICE.id });
    expect(found.user).toMatchObject({ id: ALICE.id, username: "alice" });
    expect(prisma.api_keys.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { secretHash: sha256(apiKey.secret) } })
    );
  });

  it("returns null for an unknown secret", async () => {
    await ApiKey.create({ userId: ALICE.id });
    expect(await ApiKey.findBySecret("not-a-real-key")).toBeNull();
  });

  it.each([[undefined], [null], [""], [123]])(
    "returns null without querying for %p",
    async (secret) => {
      expect(await ApiKey.findBySecret(secret)).toBeNull();
      expect(prisma.api_keys.findUnique).not.toHaveBeenCalled();
    }
  );
});

describe("ApiKey.forUser", () => {
  it("lists only the user's own keys, newest first, without secret material", async () => {
    insertKey({
      name: "old",
      userId: ALICE.id,
      secretHash: "h1",
      createdAt: new Date(1000),
    });
    insertKey({ name: "bob", userId: BOB.id, secretHash: "h2" });
    insertKey({
      name: "new",
      userId: ALICE.id,
      secretHash: "h3",
      createdAt: new Date(2000),
    });

    const keys = await ApiKey.forUser(ALICE.id);
    expect(keys.map((k) => k.name)).toEqual(["new", "old"]);
    for (const key of keys) {
      expect(key.secretHash).toBeUndefined();
      expect(key.secret).toBeUndefined();
    }
  });
});

describe("ApiKey.revoke", () => {
  it("lets a user revoke their own key but not someone else's", async () => {
    const own = insertKey({ userId: ALICE.id });
    const other = insertKey({ userId: BOB.id });

    expect(await ApiKey.revoke(other.id, ALICE)).toEqual({
      success: false,
      error: "API key not found.",
      reason: "not_found",
    });
    expect(prisma.__db.api_keys.map((k) => k.id)).toContain(other.id);

    expect(await ApiKey.revoke(own.id, ALICE)).toEqual({
      success: true,
      error: null,
      reason: null,
    });
    expect(prisma.__db.api_keys.map((k) => k.id)).not.toContain(own.id);
  });

  it("lets an admin revoke any key", async () => {
    const key = insertKey({ userId: BOB.id });
    expect((await ApiKey.revoke(key.id, ADMIN)).success).toBe(true);
    expect(prisma.__db.api_keys).toHaveLength(0);
  });

  it("revokes any key when there is no acting user (single-user mode)", async () => {
    const key = insertKey({});
    expect((await ApiKey.revoke(key.id, null)).success).toBe(true);
  });
});

describe("ApiKey.assignOwner", () => {
  it("confirms the owner of a legacy key and re-enables it", async () => {
    const key = insertKey({
      userId: ADMIN.id,
      legacyDisabled: true,
      createdBy: ADMIN.id,
    });

    const { apiKey, error } = await ApiKey.assignOwner(key.id, ALICE.id);
    expect(error).toBeNull();
    expect(apiKey).toMatchObject({
      id: key.id,
      userId: ALICE.id,
      legacyDisabled: false,
    });
    expect(prisma.__db.api_keys[0]).toMatchObject({
      userId: ALICE.id,
      legacyDisabled: false,
    });
  });

  it("refuses unknown users and leaves the key untouched", async () => {
    const key = insertKey({ userId: ADMIN.id, legacyDisabled: true });

    const { apiKey, error } = await ApiKey.assignOwner(key.id, 999);
    expect(apiKey).toBeNull();
    expect(error).toBe("User not found.");
    expect(prisma.__db.api_keys[0]).toMatchObject({
      userId: ADMIN.id,
      legacyDisabled: true,
    });
  });
});

describe("ApiKey.touchLastUsed", () => {
  const now = new Date("2026-11-27T10:00:00Z");

  it("records the first use", async () => {
    const key = insertKey({ userId: ALICE.id });
    expect(await ApiKey.touchLastUsed(key, now)).toBe(true);
    expect(prisma.__db.api_keys[0].lastUsedAt).toEqual(now);
  });

  it("skips the write when the key was used within the last minute", async () => {
    const key = insertKey({
      userId: ALICE.id,
      lastUsedAt: new Date(now.getTime() - 30_000),
    });
    expect(await ApiKey.touchLastUsed(key, now)).toBe(false);
    expect(prisma.api_keys.update).not.toHaveBeenCalled();
    expect(prisma.api_keys.updateMany).not.toHaveBeenCalled();
  });

  it("writes again once the throttle window has passed", async () => {
    const key = insertKey({
      userId: ALICE.id,
      lastUsedAt: new Date(now.getTime() - 61_000),
    });
    expect(await ApiKey.touchLastUsed(key, now)).toBe(true);
  });

  // 并发请求各自读到的 lastUsedAt 都是旧值，内存里的节流判断全部放行：
  // 节流必须由写入语句的条件原子地完成，同一时刻只有一次真正写入。
  // 这次写入也不能是 Prisma 的 update()：它在 SQLite 上是先读后写的事务，
  // 并发时锁升级冲突会立即失败（spec-debug：并发 /v1 请求下 touchLastUsed 报错）。
  it("lets only one of many concurrent touches of a fresh key write, with a single statement", async () => {
    const key = insertKey({ userId: ALICE.id });
    const stale = { ...key };
    const results = await Promise.all(
      Array.from({ length: 8 }, () => ApiKey.touchLastUsed(stale, now))
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(prisma.api_keys.update).not.toHaveBeenCalled();
    expect(prisma.__db.api_keys[0].lastUsedAt).toEqual(now);
  });

  it("treats a key deleted in the meantime as nothing to record, not an error", async () => {
    const key = insertKey({ userId: ALICE.id });
    prisma.__db.api_keys.length = 0;
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await ApiKey.touchLastUsed(key, now)).toBe(false);
      expect(error).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });
});

describe("listings never expose secret material", () => {
  it("strips secrets from where(), get() and whereWithUser()", async () => {
    insertKey({
      userId: ALICE.id,
      createdBy: ADMIN.id,
      secret: "legacy-plain",
      secretHash: "h",
    });

    for (const key of [
      ...(await ApiKey.where({})),
      await ApiKey.get({ userId: ALICE.id }),
    ]) {
      expect(key.secret).toBeUndefined();
      expect(key.secretHash).toBeUndefined();
    }

    jest.doMock("../../models/user", () => ({
      User: {
        get: jest.fn(async ({ id }) => (id === ADMIN.id ? ADMIN : null)),
      },
    }));
    const [withUser] = await ApiKey.whereWithUser({});
    expect(withUser.secret).toBeUndefined();
    expect(withUser.secretHash).toBeUndefined();
    expect(withUser.user).toMatchObject({ id: ALICE.id, username: "alice" });
    expect(withUser.createdBy).toMatchObject({
      id: ADMIN.id,
      username: "admin",
    });
  });

  it("filterFields removes secret, hash and the joined user record", () => {
    expect(
      ApiKey.filterFields({
        id: 1,
        secret: "s",
        secretHash: "h",
        user: {},
        name: "k",
      })
    ).toEqual({ id: 1, name: "k" });
    expect(ApiKey.filterFields(null)).toBeNull();
  });
});

describe("ApiKey.create input bounds (identity-10)", () => {
  it("trims names and treats blank names as unnamed", async () => {
    const named = await ApiKey.create({ name: "  cli  ", userId: ALICE.id });
    expect(named.apiKey.name).toBe("cli");
    const blank = await ApiKey.create({ name: "   ", userId: ALICE.id });
    expect(blank.apiKey.name).toBeNull();
  });

  it("accepts 64 characters counted as characters, not bytes", async () => {
    const name = "研".repeat(64);
    const { apiKey, error } = await ApiKey.create({ name, userId: ALICE.id });
    expect(error).toBeNull();
    expect(apiKey.name).toBe(name);
  });

  it.each([
    ["65 characters", "x".repeat(65), /at most 64 characters/],
    ["control characters", "cli\u0007key", /control characters/],
    ["a non-text name", 12345, /must be text/],
  ])("rejects %s without touching the database", async (_label, name, msg) => {
    const result = await ApiKey.create({ name, userId: ALICE.id });
    expect(result).toEqual({
      apiKey: null,
      error: expect.stringMatching(msg),
      reason: "invalid_name",
    });
    expect(prisma.api_keys.create).not.toHaveBeenCalled();
  });

  it("allows at most 20 keys per owner and counts each owner separately", async () => {
    for (let i = 0; i < 20; i++) insertKey({ userId: ALICE.id });
    insertKey({ userId: BOB.id });

    const refused = await ApiKey.create({ name: "21st", userId: ALICE.id });
    expect(refused).toEqual({
      apiKey: null,
      error: expect.stringMatching(/at most 20 API keys/),
      reason: "too_many_keys",
    });
    expect(
      prisma.__db.api_keys.filter((k) => k.userId === ALICE.id)
    ).toHaveLength(20);

    const bob = await ApiKey.create({ name: "bob-2", userId: BOB.id });
    expect(bob.error).toBeNull();
  });

  it("applies the same limit to ownerless keys (single-user mode)", async () => {
    for (let i = 0; i < 20; i++) insertKey({ userId: null });
    const refused = await ApiKey.create({ name: "one-more" });
    expect(refused.reason).toBe("too_many_keys");
  });

  it("counts and inserts inside one transaction", async () => {
    await ApiKey.create({ name: "cli", userId: ALICE.id });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("database errors return a generic message, never the driver text", async () => {
    prisma.$transaction.mockRejectedValueOnce(
      new Error("Invalid `prisma.api_keys.create()` invocation: SQLITE_BUSY")
    );
    const result = await ApiKey.create({ name: "cli", userId: ALICE.id });
    expect(result).toEqual({
      apiKey: null,
      error: "Could not create the API key.",
      reason: "internal",
    });
  });
});

describe("ApiKey.revoke failure reasons (identity-4)", () => {
  it("database errors return reason internal with a generic message", async () => {
    const key = insertKey({ userId: ALICE.id });
    prisma.api_keys.deleteMany.mockRejectedValueOnce(
      new Error("SQLITE_BUSY: database is locked")
    );
    expect(await ApiKey.revoke(key.id, ADMIN)).toEqual({
      success: false,
      error: "Could not revoke the API key.",
      reason: "internal",
    });
    expect(prisma.__db.api_keys).toHaveLength(1);
  });
});

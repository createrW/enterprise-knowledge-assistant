/* eslint-env jest */
// 用户的 MCP 凭证加密存储，且仅在该用户自己的工具调用中以明文
// 读回；状态查询从不携带凭证。
process.env.SIG_KEY = "test-signing-key-for-mcp-credentials";
process.env.SIG_SALT = "test-signing-salt-for-mcp-credentials";

jest.mock("../../utils/prisma", () => {
  const rows = [];
  let nextId = 1;
  const key = ({ userId, serverName }) => `${userId}/${serverName}`;
  const matches = (row, where = {}) =>
    Object.entries(where).every(([field, value]) =>
      value && typeof value === "object" && "in" in value
        ? value.in.includes(row[field])
        : row[field] === value
    );
  const pick = (row, select) =>
    select
      ? Object.fromEntries(
          Object.keys(select).map((field) => [field, row[field]])
        )
      : { ...row };
  return {
    __rows: rows,
    user_mcp_credentials: {
      upsert: jest.fn(async ({ where, create, update }) => {
        const existing = rows.find(
          (r) => key(r) === key(where.userId_serverName)
        );
        if (existing) return Object.assign(existing, update);
        const row = {
          id: nextId++,
          createdAt: new Date(),
          lastUpdatedAt: new Date(),
          ...create,
        };
        rows.push(row);
        return row;
      }),
      findUnique: jest.fn(
        async ({ where }) =>
          rows.find((r) => key(r) === key(where.userId_serverName)) ?? null
      ),
      findMany: jest.fn(async ({ where = {}, select } = {}) =>
        rows.filter((r) => matches(r, where)).map((r) => pick(r, select))
      ),
      deleteMany: jest.fn(async ({ where }) => {
        const before = rows.length;
        for (let i = rows.length - 1; i >= 0; i--)
          if (matches(rows[i], where)) rows.splice(i, 1);
        return { count: before - rows.length };
      }),
    },
  };
});

const prisma = require("../../utils/prisma");
const { UserMcpCredential } = require("../../models/userMcpCredential");

// 地址指纹是 64 位小写十六进制（utils/MCP 的 serverUrlHashOf）。
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const bound = { serverUrlHash: HASH_A };

beforeEach(() => prisma.__rows.splice(0));

describe("UserMcpCredential", () => {
  it("stores credentials encrypted and reads back only the caller's own one", async () => {
    expect(
      await UserMcpCredential.set(2, "tickets", "  alice-token  ", bound)
    ).toEqual({ ok: true, error: null });
    expect(
      await UserMcpCredential.set(3, "tickets", "bob-token", bound)
    ).toEqual({
      ok: true,
      error: null,
    });

    const stored = JSON.stringify(prisma.__rows);
    expect(stored).not.toContain("alice-token");
    expect(stored).not.toContain("bob-token");
    expect(await UserMcpCredential.secretFor(2, "tickets")).toBe("alice-token");
    expect(await UserMcpCredential.secretFor(3, "tickets")).toBe("bob-token");
    expect(await UserMcpCredential.secretFor(2, "other-server")).toBeNull();
    expect(await UserMcpCredential.secretFor(null, "tickets")).toBeNull();
  });

  it("replaces a credential in place and deletes it", async () => {
    await UserMcpCredential.set(2, "tickets", "first", bound);
    await UserMcpCredential.set(2, "tickets", "second", bound);
    expect(prisma.__rows).toHaveLength(1);
    expect(await UserMcpCredential.secretFor(2, "tickets")).toBe("second");

    expect(await UserMcpCredential.remove(2, "tickets")).toBe(true);
    expect(await UserMcpCredential.remove(2, "tickets")).toBe(false);
    expect(await UserMcpCredential.secretFor(2, "tickets")).toBeNull();
  });

  it("reports whether credentials are configured, never their values", async () => {
    await UserMcpCredential.set(2, "tickets", "alice-token", bound);
    await UserMcpCredential.set(3, "tickets", "bob-token", bound);

    const mine = await UserMcpCredential.statusFor(2, ["tickets", "wiki"]);
    expect(
      mine.map(({ serverName, configured }) => [serverName, configured])
    ).toEqual([
      ["tickets", true],
      ["wiki", false],
    ]);
    const everyone = await UserMcpCredential.configuredAll();
    expect(
      everyone.map(({ userId, serverName }) => [userId, serverName])
    ).toEqual([
      [2, "tickets"],
      [3, "tickets"],
    ]);
    const reported = JSON.stringify([mine, everyone]);
    expect(reported).not.toMatch(/token|credential":/);
  });

  it.each([
    ["an empty credential", "   ", "A credential is required."],
    ["a non-string credential", 12345, "A credential is required."],
    ["an overlong credential", "x".repeat(4097), "The credential is too long."],
  ])("rejects %s", async (_label, value, error) => {
    expect(await UserMcpCredential.set(2, "tickets", value, bound)).toEqual({
      ok: false,
      error,
    });
    expect(prisma.__rows).toEqual([]);
  });
});

describe("UserMcpCredential input and lifecycle (tools-7, tools-14)", () => {
  it.each([
    ["a line break inside", "tok\nen-123"],
    ["a space inside", "tok en-123"],
    ["full-width characters", "ｔｏｋｅｎ１２３"],
    ["a tab", "tok\ten"],
  ])("refuses %s without echoing the value", async (_label, value) => {
    const { ok, error } = await UserMcpCredential.set(
      2,
      "tickets",
      value,
      bound
    );
    expect(ok).toBe(false);
    expect(error).toMatch(/visible ASCII/);
    expect(error).not.toContain(value.trim());
    expect(prisma.__rows).toHaveLength(0);
  });

  it("accepts a pasted token with a trailing newline", async () => {
    const { ok } = await UserMcpCredential.set(
      2,
      "tickets",
      "mcp-token-123\n",
      bound
    );
    expect(ok).toBe(true);
    expect(await UserMcpCredential.secretFor(2, "tickets")).toBe(
      "mcp-token-123"
    );
  });

  it("removes every user's credential for a deleted server", async () => {
    await UserMcpCredential.set(2, "tickets", "a-token", bound);
    await UserMcpCredential.set(3, "tickets", "b-token", bound);
    await UserMcpCredential.set(2, "wiki", "c-token", bound);
    expect(await UserMcpCredential.removeForServer("tickets")).toBe(2);
    expect(prisma.__rows.map((r) => r.serverName)).toEqual(["wiki"]);
  });

  it("does not hand out a credential saved before the server address changed", async () => {
    await UserMcpCredential.set(2, "tickets", "old-token", bound);
    prisma.__rows[0].lastUpdatedAt = new Date("2026-11-27T09:00:00Z");
    const resetAt = new Date("2026-11-27T10:00:00Z");

    expect(
      await UserMcpCredential.secretFor(2, "tickets", { notBefore: resetAt })
    ).toBeNull();
    const [status] = await UserMcpCredential.statusFor(
      2,
      ["tickets"],
      new Map([["tickets", resetAt]])
    );
    expect(status).toMatchObject({ configured: true, needsReconfirm: true });

    // 员工重新保存一次即恢复。
    await UserMcpCredential.set(2, "tickets", "old-token", bound);
    expect(
      await UserMcpCredential.secretFor(2, "tickets", { notBefore: resetAt })
    ).toBe("old-token");
  });
});

describe("UserMcpCredential address binding", () => {
  const rowOf = (userId, serverName = "tickets") =>
    prisma.__rows.find(
      (r) => r.userId === userId && r.serverName === serverName
    );
  const resolve = (userId, options, serverName = "tickets") =>
    UserMcpCredential.resolveForUse(userId, serverName, options);

  it.each([
    ["no binding at all", undefined],
    ["a null fingerprint", { serverUrlHash: null }],
    [
      "a fingerprint that is not 64 lowercase hex characters",
      { serverUrlHash: "abc" },
    ],
    ["an uppercase fingerprint", { serverUrlHash: "A".repeat(64) }],
  ])("refuses to save with %s and stores nothing", async (_label, binding) => {
    const result = await UserMcpCredential.set(2, "tickets", "tok", binding);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/address of the tool service is unknown/);
    expect(prisma.__rows).toEqual([]);
  });

  it("stores the fingerprint and replaces it, with the save time, when the credential is saved again", async () => {
    await UserMcpCredential.set(2, "tickets", "alice-token", bound);
    expect(rowOf(2).serverUrlHash).toBe(HASH_A);
    rowOf(2).lastUpdatedAt = new Date("2026-11-27T09:00:00Z");

    await UserMcpCredential.set(2, "tickets", "alice-token", {
      serverUrlHash: HASH_B,
    });
    expect(prisma.__rows).toHaveLength(1);
    expect(rowOf(2).serverUrlHash).toBe(HASH_B);
    expect(rowOf(2).lastUpdatedAt.getTime()).toBeGreaterThan(
      new Date("2026-11-27T09:00:00Z").getTime()
    );
  });

  describe("resolveForUse", () => {
    beforeEach(() => UserMcpCredential.set(2, "tickets", "alice-token", bound));

    it("hands out the credential only for the address it was confirmed for", async () => {
      expect(await resolve(2, { urlHash: HASH_A, notBefore: null })).toEqual({
        state: "valid",
        secret: "alice-token",
      });
      const other = await resolve(2, { urlHash: HASH_B, notBefore: null });
      expect(other).toEqual({ state: "needs_reconfirm" });
      expect(JSON.stringify(other)).not.toContain("alice-token");
    });

    it("treats data without an address, and an unknown current address, as needing confirmation", async () => {
      rowOf(2).serverUrlHash = null;
      expect(await resolve(2, { urlHash: HASH_A, notBefore: null })).toEqual({
        state: "needs_reconfirm",
      });
      // 两边都是 null 也不算对上。
      expect(await resolve(2, { urlHash: null, notBefore: null })).toEqual({
        state: "needs_reconfirm",
      });
      rowOf(2).serverUrlHash = HASH_A;
      expect(await resolve(2, { urlHash: null, notBefore: null })).toEqual({
        state: "needs_reconfirm",
      });
    });

    it("still applies the reset time at the same address", async () => {
      const resetAt = new Date("2026-11-27T10:00:00Z");
      rowOf(2).lastUpdatedAt = new Date("2026-11-27T09:00:00Z");
      expect(await resolve(2, { urlHash: HASH_A, notBefore: resetAt })).toEqual(
        {
          state: "needs_reconfirm",
        }
      );
      rowOf(2).lastUpdatedAt = resetAt;
      expect(
        (await resolve(2, { urlHash: HASH_A, notBefore: resetAt })).state
      ).toBe("valid");
    });

    it("reports missing for no credential, no user, and a credential that cannot be decrypted", async () => {
      expect(
        await resolve(2, { urlHash: HASH_A, notBefore: null }, "wiki")
      ).toEqual({
        state: "missing",
      });
      expect(await resolve(3, { urlHash: HASH_A, notBefore: null })).toEqual({
        state: "missing",
      });
      expect(await resolve(null, { urlHash: HASH_A, notBefore: null })).toEqual(
        {
          state: "missing",
        }
      );
      rowOf(2).credential = "not-a-ciphertext";
      expect(await resolve(2, { urlHash: HASH_A, notBefore: null })).toEqual({
        state: "missing",
      });
    });

    it("never reads another user's credential", async () => {
      await UserMcpCredential.set(3, "tickets", "bob-token", {
        serverUrlHash: HASH_B,
      });
      expect(await resolve(2, { urlHash: HASH_B, notBefore: null })).toEqual({
        state: "needs_reconfirm",
      });
      expect(await resolve(3, { urlHash: HASH_B, notBefore: null })).toEqual({
        state: "valid",
        secret: "bob-token",
      });
    });

    it.each([
      ["no options", undefined],
      ["only the address", { urlHash: HASH_A }],
      ["only the reset time", { notBefore: null }],
    ])(
      "throws when called with %s, so a forgotten check cannot pass silently",
      async (_label, options) => {
        await expect(
          UserMcpCredential.resolveForUse(2, "tickets", options)
        ).rejects.toThrow(TypeError);
      }
    );
  });

  it("reports credentials saved for another address, and legacy ones, as needing confirmation without exposing values", async () => {
    await UserMcpCredential.set(2, "tickets", "alice-token", bound);
    await UserMcpCredential.set(2, "wiki", "wiki-token", bound);
    await UserMcpCredential.set(2, "crm", "crm-token", bound);
    rowOf(2, "crm").serverUrlHash = null;

    const status = await UserMcpCredential.statusFor(
      2,
      ["tickets", "wiki", "crm", "unconfigured"],
      new Map(),
      new Map([
        ["tickets", HASH_A],
        ["wiki", HASH_B],
        ["crm", HASH_A],
        ["unconfigured", HASH_A],
      ])
    );
    expect(
      status.map(({ serverName, configured, needsReconfirm }) => [
        serverName,
        configured,
        needsReconfirm,
      ])
    ).toEqual([
      ["tickets", true, false],
      ["wiki", true, true],
      ["crm", true, true],
      ["unconfigured", false, false],
    ]);
    expect(JSON.stringify(status)).not.toMatch(/token/);
  });

  it("does not compare addresses for a server whose current address is not known", async () => {
    await UserMcpCredential.set(2, "tickets", "alice-token", bound);
    const [status] = await UserMcpCredential.statusFor(
      2,
      ["tickets"],
      new Map(),
      new Map()
    );
    expect(status).toMatchObject({ configured: true, needsReconfirm: false });
  });
});

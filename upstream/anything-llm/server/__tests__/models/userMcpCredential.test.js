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

beforeEach(() => prisma.__rows.splice(0));

describe("UserMcpCredential", () => {
  it("stores credentials encrypted and reads back only the caller's own one", async () => {
    expect(
      await UserMcpCredential.set(2, "tickets", "  alice-token  ")
    ).toEqual({ ok: true, error: null });
    expect(await UserMcpCredential.set(3, "tickets", "bob-token")).toEqual({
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
    await UserMcpCredential.set(2, "tickets", "first");
    await UserMcpCredential.set(2, "tickets", "second");
    expect(prisma.__rows).toHaveLength(1);
    expect(await UserMcpCredential.secretFor(2, "tickets")).toBe("second");

    expect(await UserMcpCredential.remove(2, "tickets")).toBe(true);
    expect(await UserMcpCredential.remove(2, "tickets")).toBe(false);
    expect(await UserMcpCredential.secretFor(2, "tickets")).toBeNull();
  });

  it("reports whether credentials are configured, never their values", async () => {
    await UserMcpCredential.set(2, "tickets", "alice-token");
    await UserMcpCredential.set(3, "tickets", "bob-token");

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
    expect(await UserMcpCredential.set(2, "tickets", value)).toEqual({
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
    const { ok, error } = await UserMcpCredential.set(2, "tickets", value);
    expect(ok).toBe(false);
    expect(error).toMatch(/visible ASCII/);
    expect(error).not.toContain(value.trim());
    expect(prisma.__rows).toHaveLength(0);
  });

  it("accepts a pasted token with a trailing newline", async () => {
    const { ok } = await UserMcpCredential.set(2, "tickets", "mcp-token-123\n");
    expect(ok).toBe(true);
    expect(await UserMcpCredential.secretFor(2, "tickets")).toBe(
      "mcp-token-123"
    );
  });

  it("removes every user's credential for a deleted server", async () => {
    await UserMcpCredential.set(2, "tickets", "a-token");
    await UserMcpCredential.set(3, "tickets", "b-token");
    await UserMcpCredential.set(2, "wiki", "c-token");
    expect(await UserMcpCredential.removeForServer("tickets")).toBe(2);
    expect(prisma.__rows.map((r) => r.serverName)).toEqual(["wiki"]);
  });

  it("does not hand out a credential saved before the server address changed", async () => {
    await UserMcpCredential.set(2, "tickets", "old-token");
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
    await UserMcpCredential.set(2, "tickets", "old-token");
    expect(
      await UserMcpCredential.secretFor(2, "tickets", { notBefore: resetAt })
    ).toBe("old-token");
  });
});

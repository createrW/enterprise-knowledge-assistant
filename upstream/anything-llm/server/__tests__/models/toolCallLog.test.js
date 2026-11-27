/* eslint-env jest */
// MCP 工具调用记录：存储的内容（脱敏后的参数、简短的
// 脱敏结果预览）以及谁可以读取哪些记录。
jest.mock("../../utils/prisma", () => {
  const rows = [];
  let nextId = 1;
  const matches = (row, where = {}) =>
    Object.entries(where).every(([field, value]) => row[field] === value);
  return {
    __rows: rows,
    tool_call_logs: {
      create: jest.fn(async ({ data }) => {
        if (data.serverName === "explode")
          throw new Error("database is locked");
        const row = {
          id: nextId++,
          createdAt: new Date(Date.now() + nextId),
          ...data,
        };
        rows.push(row);
        return row;
      }),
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

jest.mock("../../models/user", () => ({
  User: {
    where: jest.fn(async ({ id }) =>
      [
        { id: 2, username: "alice" },
        { id: 3, username: "bob" },
      ].filter((user) => id.in.includes(user.id))
    ),
  },
}));

const prisma = require("../../utils/prisma");
const { ToolCallLog } = require("../../models/toolCallLog");

beforeEach(() => prisma.__rows.splice(0));

describe("redaction", () => {
  it("masks sensitive argument names at any depth and keeps the rest", () => {
    expect(
      ToolCallLog.redact({
        ticketId: "TKT-RD-1042",
        keyword: "发布",
        apiToken: "tkt-123",
        Authorization: "Bearer abc",
        nested: { password: "p", api_key: "k", privateKey: "x", note: "ok" },
        list: [{ secret: "s" }, "plain"],
      })
    ).toEqual({
      ticketId: "TKT-RD-1042",
      keyword: "发布",
      apiToken: "********",
      Authorization: "********",
      nested: {
        password: "********",
        api_key: "********",
        privateKey: "********",
        note: "ok",
      },
      list: [{ secret: "********" }, "plain"],
    });
  });

  it("masks credentials written inside free-text values", () => {
    expect(
      ToolCallLog.redact({
        comment: "已跟进，临时口令 Bearer sk-live-123，回调 api_key=abc;",
        list: ["token: t-9 留存"],
      })
    ).toEqual({
      comment: "已跟进，临时口令 Bearer ********，回调 api_key=********;",
      list: ["token: ******** 留存"],
    });
  });

  it("truncates long strings and lists and cuts off deep structures", () => {
    const shown = ToolCallLog.redact({
      text: "x".repeat(300),
      items: Array.from({ length: 30 }, (_, i) => i),
      a: { b: { c: { d: { e: "deep" } } } },
    });
    expect(shown.text).toBe(`${"x".repeat(200)}…`);
    expect(shown.items).toHaveLength(20);
    expect(shown.a.b.c.d).toBe("[…]");
  });

  it("masks credentials for confirmation without truncating anything else", () => {
    const long = "x".repeat(300);
    const shown = ToolCallLog.maskSecrets({
      comment: `${long} Bearer sk-live-1`,
      recipients: Array.from({ length: 30 }, (_, i) => `u${i}@example.com`),
      a: { b: { c: { d: { e: "deep", apiKey: "k" } } } },
      token: "t-1",
    });
    expect(shown.comment).toBe(`${long} Bearer ********`);
    expect(shown.recipients).toHaveLength(30);
    expect(shown.a.b.c.d).toEqual({ e: "deep", apiKey: "********" });
    expect(shown.token).toBe("********");
  });

  it("previews results: JSON redacted like arguments, text with credentials masked, both truncated", () => {
    const json = {
      content: [
        {
          type: "text",
          text: JSON.stringify({ owner: "alice", token: "t-1" }),
        },
      ],
    };
    expect(ToolCallLog.previewOf(json)).toBe(
      '{"owner":"alice","token":"********"}'
    );
    const text = {
      content: [
        {
          type: "text",
          text: "called with Bearer sk-live-123 and api_key=abc",
        },
      ],
    };
    expect(ToolCallLog.previewOf(text)).toBe(
      "called with Bearer ******** and api_key=********"
    );
    const long = { content: [{ type: "text", text: "y".repeat(800) }] };
    expect(ToolCallLog.previewOf(long)).toHaveLength(501);
    expect(ToolCallLog.previewOf({ content: [] })).toBeNull();
    expect(ToolCallLog.previewOf(null)).toBeNull();
  });
});

describe("recording", () => {
  it("stores the redacted call with its outcome", async () => {
    await ToolCallLog.record({
      userId: 2,
      workspaceId: 7,
      channel: "api",
      serverName: "tickets",
      toolName: "ticket_comment",
      status: "approval_required",
      args: { ticketId: "TKT-RD-1042", accessToken: "tkt-secret" },
      error: "Tools that change data must be confirmed (Bearer tkt-secret).",
      apiKeyPrefix: "abcd1234",
    });
    const [row] = prisma.__rows;
    expect(row).toMatchObject({
      userId: 2,
      workspaceId: 7,
      channel: "api",
      status: "approval_required",
      approved: false,
      apiKeyPrefix: "abcd1234",
      durationMs: null,
    });
    expect(JSON.parse(row.arguments)).toEqual({
      ticketId: "TKT-RD-1042",
      accessToken: "********",
    });
    expect(row.error).toBe(
      "Tools that change data must be confirmed (Bearer ********)."
    );
    expect(JSON.stringify(row)).not.toContain("tkt-secret");
  });

  it("ignores unknown statuses and never throws", async () => {
    expect(
      await ToolCallLog.record({
        channel: "web",
        serverName: "s",
        toolName: "t",
        status: "running",
      })
    ).toBeNull();
    jest.spyOn(console, "error").mockImplementation(() => {});
    expect(
      await ToolCallLog.record({
        channel: "web",
        serverName: "explode",
        toolName: "t",
        status: "failed",
      })
    ).toBeNull();
    expect(prisma.__rows).toEqual([]);
  });
});

describe("reading", () => {
  beforeEach(async () => {
    for (const [userId, status] of [
      [2, "succeeded"],
      [3, "succeeded"],
      [2, "denied"],
      [3, "failed"],
    ])
      await ToolCallLog.record({
        userId,
        channel: "web",
        serverName: "tickets",
        toolName: "ticket_lookup",
        status,
      });
  });

  it("gives users only their own records, newest first", async () => {
    const { logs, total } = await ToolCallLog.list({
      user: { id: 2 },
      isAdmin: false,
      userId: 3,
    });
    expect(total).toBe(2);
    expect(logs.map((l) => [l.userId, l.status])).toEqual([
      [2, "denied"],
      [2, "succeeded"],
    ]);
  });

  it("lets administrators read everyone's records and filter by user and status", async () => {
    expect(
      (await ToolCallLog.list({ user: { id: 1 }, isAdmin: true })).total
    ).toBe(4);
    const bob = await ToolCallLog.list({
      user: { id: 1 },
      isAdmin: true,
      userId: "3",
    });
    expect(bob.logs.every((l) => l.userId === 3)).toBe(true);
    const failed = await ToolCallLog.list({
      user: { id: 1 },
      isAdmin: true,
      status: "failed",
    });
    expect(failed.logs.map((l) => l.userId)).toEqual([3]);
    const bogus = await ToolCallLog.list({
      user: { id: 1 },
      isAdmin: true,
      status: "nope",
    });
    expect(bogus.total).toBe(4);
  });

  it("pages by 50", async () => {
    for (let i = 0; i < 60; i++)
      await ToolCallLog.record({
        userId: 9,
        channel: "web",
        serverName: "s",
        toolName: "t",
        status: "succeeded",
      });
    const first = await ToolCallLog.list({ user: { id: 9 }, isAdmin: false });
    const second = await ToolCallLog.list({
      user: { id: 9 },
      isAdmin: false,
      page: "2",
    });
    expect([
      first.logs.length,
      second.logs.length,
      first.total,
      second.page,
      first.pageSize,
    ]).toEqual([50, 10, 60, 2, 50]);
  });

  it("answers a non-numeric user filter with an empty page without querying", async () => {
    prisma.tool_call_logs.count.mockClear();
    const page = await ToolCallLog.list({
      user: { id: 1 },
      isAdmin: true,
      userId: "abc",
      page: "2",
    });
    expect(page).toEqual({ logs: [], total: 0, page: 2, pageSize: 50 });
    // 超出安全整数范围的值同样不交给 Prisma（它会抛错）。
    expect(
      (
        await ToolCallLog.list({
          user: { id: 1 },
          isAdmin: true,
          userId: "1e20",
        })
      ).total
    ).toBe(0);
    expect(prisma.tool_call_logs.count).not.toHaveBeenCalled();
  });

  describe("as a caller", () => {
    const admin = { id: 1, username: "admin", role: "admin" };
    const alice = { id: 2, username: "alice", role: "default" };

    it("limits a regular user to their own records whatever the query asks for", async () => {
      const view = await ToolCallLog.listVisibleTo({
        user: alice,
        multiUser: true,
        query: { userId: "3", scope: "all" },
      });
      expect(view.scope).toBe("mine");
      expect(view.logs.map((l) => l.userId)).toEqual([2, 2]);
      expect(view.logs.every((l) => !("username" in l))).toBe(true);
      expect(view.statuses).toBe(ToolCallLog.statuses);
      expect(view.total).toBe(2);
    });

    it("shows administrators everyone's records with usernames, a user filter, and only their own on request", async () => {
      const all = await ToolCallLog.listVisibleTo({
        user: admin,
        multiUser: true,
      });
      expect(all.scope).toBe("all");
      expect(all.logs.map((l) => [l.userId, l.username])).toEqual([
        [3, "bob"],
        [2, "alice"],
        [3, "bob"],
        [2, "alice"],
      ]);

      const bob = await ToolCallLog.listVisibleTo({
        user: admin,
        multiUser: true,
        query: { userId: "3", status: "failed" },
      });
      expect(bob.logs.map((l) => [l.userId, l.status])).toEqual([
        [3, "failed"],
      ]);

      const own = await ToolCallLog.listVisibleTo({
        user: admin,
        multiUser: true,
        query: { scope: "mine" },
      });
      expect(own.scope).toBe("mine");
      expect(own.total).toBe(0);
    });

    it("lists nothing in multi-user mode when there is no caller", async () => {
      prisma.tool_call_logs.findMany.mockClear();
      const view = await ToolCallLog.listVisibleTo({
        user: null,
        multiUser: true,
        query: { userId: "2", scope: "all" },
      });
      expect(view).toEqual({
        logs: [],
        total: 0,
        page: 1,
        pageSize: 50,
        scope: "mine",
        statuses: ToolCallLog.statuses,
      });
      expect(prisma.tool_call_logs.findMany).not.toHaveBeenCalled();
    });

    it("shows everything without usernames in single-user mode, where there is no caller", async () => {
      const view = await ToolCallLog.listVisibleTo({
        user: null,
        multiUser: false,
      });
      expect(view.scope).toBe("all");
      expect(view.total).toBe(4);
      expect(view.logs.every((l) => !("username" in l))).toBe(true);
    });
  });
});

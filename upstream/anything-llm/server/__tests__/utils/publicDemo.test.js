const {
  SEED_BIO_PREFIX,
  EPHEMERAL_BIO_PREFIX,
  DEMO_PERSONAS,
  isPublicDemoEnabled,
  findDemoPersona,
  isEligibleDemoSeedUser,
  normalizeVisitorId,
  ephemeralUsernameFor,
  buildEphemeralBio,
  parseEphemeralBio,
  personaNameFromUser,
  cleanupExpiredEphemeralUsers,
  provisionEphemeralDemoSession,
  pickTargetWorkspaceSlug,
  presentDemoPersona,
} = require("../../utils/publicDemo");

describe("publicDemo security, feature-flag & visitor isolation invariants", () => {
  test("defaults to disabled unless CKB_PUBLIC_DEMO is explicitly 1 or true", () => {
    expect(isPublicDemoEnabled({})).toBe(false);
    expect(isPublicDemoEnabled({ CKB_PUBLIC_DEMO: "" })).toBe(false);
    expect(isPublicDemoEnabled({ CKB_PUBLIC_DEMO: "0" })).toBe(false);
    expect(isPublicDemoEnabled({ CKB_PUBLIC_DEMO: "false" })).toBe(false);
    expect(isPublicDemoEnabled({ CKB_PUBLIC_DEMO: "yes" })).toBe(false);
    expect(isPublicDemoEnabled({ CKB_PUBLIC_DEMO: "1" })).toBe(true);
    expect(isPublicDemoEnabled({ CKB_PUBLIC_DEMO: "true" })).toBe(true);
    expect(isPublicDemoEnabled({ CKB_PUBLIC_DEMO: " TRUE " })).toBe(true);
  });

  test("only allowlists the four non-admin seeded employee personas", () => {
    expect(DEMO_PERSONAS.map((p) => p.username)).toEqual([
      "alice",
      "bob",
      "carol",
      "dave",
    ]);
    expect(findDemoPersona("alice")?.username).toBe("alice");
    expect(findDemoPersona(" BOB ")?.username).toBe("bob");
    expect(findDemoPersona("admin")).toBeNull();
    expect(findDemoPersona("manager")).toBeNull();
    expect(findDemoPersona("constructor")).toBeNull();
    expect(findDemoPersona(null)).toBeNull();
  });

  test("strictly rejects admin, manager, suspended, or non-seed users", () => {
    const validSeedUser = {
      id: 2,
      username: "alice",
      role: "default",
      suspended: 0,
      bio: `${SEED_BIO_PREFIX} 演示账号`,
    };
    expect(isEligibleDemoSeedUser(validSeedUser)).toBe(true);
    expect(isEligibleDemoSeedUser({ ...validSeedUser, role: "admin" })).toBe(
      false
    );
    expect(isEligibleDemoSeedUser({ ...validSeedUser, role: "manager" })).toBe(
      false
    );
    expect(isEligibleDemoSeedUser({ ...validSeedUser, suspended: 1 })).toBe(
      false
    );
    expect(
      isEligibleDemoSeedUser({ ...validSeedUser, bio: "Real employee" })
    ).toBe(false);
    expect(isEligibleDemoSeedUser({ ...validSeedUser, bio: null })).toBe(false);
    expect(isEligibleDemoSeedUser(null)).toBe(false);
  });

  test("selects preferred department workspace slug and formats persona metadata", () => {
    const alice = findDemoPersona("alice");
    expect(
      pickTargetWorkspaceSlug(
        [{ slug: "abc-all" }, { slug: "rd" }],
        alice
      )
    ).toBe("rd");
    expect(pickTargetWorkspaceSlug([{ slug: "custom-ws" }], alice)).toBe(
      "custom-ws"
    );
    expect(pickTargetWorkspaceSlug([], alice)).toBeNull();

    const summary = presentDemoPersona(alice, [
      { slug: "rd" },
      { slug: "abc-rnd" },
    ]);
    expect(summary).toMatchObject({
      username: "alice",
      displayName: "Alice",
      workspaceCount: 2,
      targetWorkspace: "rd",
    });
  });

  test("derives distinct deterministic usernames for distinct visitors and resolves persona", () => {
    const v1 = normalizeVisitorId("visitor-1111-aaaa");
    const v2 = normalizeVisitorId("visitor-2222-bbbb");
    expect(v1.visitorId).toBe("visitor-1111-aaaa");
    expect(v1.visitorTag).not.toBe(v2.visitorTag);

    const u1 = ephemeralUsernameFor("alice", v1.visitorTag);
    const u2 = ephemeralUsernameFor("alice", v2.visitorTag);
    expect(u1).toMatch(/^demo_alice_[0-9a-f]{10}$/);
    expect(u1).not.toBe(u2);

    const bio = buildEphemeralBio("alice", 1700000000000);
    expect(parseEphemeralBio(bio)).toEqual({
      timestampMs: 1700000000000,
      persona: "alice",
    });
    expect(personaNameFromUser({ username: u1, bio })).toBe("alice");
  });

  test("cleans up expired ephemeral users and provisions isolated default-role sessions with template memberships/MCP creds", async () => {
    const state = {
      nextId: 10,
      users: [
        {
          id: 2,
          username: "alice",
          role: "default",
          suspended: 0,
          dailyMessageLimit: null,
          bio: `${SEED_BIO_PREFIX} alice`,
        },
        {
          id: 99,
          username: "demo_alice_deadbeef00",
          role: "default",
          suspended: 0,
          bio: `${EPHEMERAL_BIO_PREFIX}1000:alice]`,
          createdAt: new Date(1000),
        },
      ],
      workspace_users: [{ user_id: 2, workspace_id: 1 }],
      user_mcp_credentials: [
        {
          userId: 2,
          serverName: "tickets",
          credential: "enc-tok",
          serverUrlHash: "a".repeat(64),
        },
      ],
    };

    const mockPrisma = {
      users: {
        findMany: jest.fn(async () =>
          state.users.filter((u) => u.bio?.startsWith(EPHEMERAL_BIO_PREFIX))
        ),
        deleteMany: jest.fn(async ({ where }) => {
          const ids = new Set(where.id.in);
          state.users = state.users.filter((u) => !ids.has(u.id));
          return { count: ids.size };
        }),
        findUnique: jest.fn(
          async ({ where }) =>
            state.users.find((u) => u.username === where.username) || null
        ),
        create: jest.fn(async ({ data }) => {
          const row = { id: state.nextId++, createdAt: new Date(), ...data };
          state.users.push(row);
          return row;
        }),
        update: jest.fn(async ({ where, data }) => {
          const row = state.users.find((u) => u.id === where.id);
          Object.assign(row, data);
          return row;
        }),
      },
      workspace_users: {
        findMany: jest.fn(async ({ where }) =>
          state.workspace_users.filter((l) => l.user_id === where.user_id)
        ),
        createMany: jest.fn(async ({ data }) => {
          state.workspace_users.push(...data);
          return { count: data.length };
        }),
      },
      user_mcp_credentials: {
        findMany: jest.fn(async ({ where }) =>
          state.user_mcp_credentials.filter((c) => c.userId === where.userId)
        ),
        upsert: jest.fn(async ({ where, create }) => {
          const idx = state.user_mcp_credentials.findIndex(
            (c) =>
              c.userId === where.userId_serverName.userId &&
              c.serverName === where.userId_serverName.serverName
          );
          if (idx === -1) state.user_mcp_credentials.push(create);
          return create;
        }),
      },
    };

    const res = await provisionEphemeralDemoSession({
      persona: findDemoPersona("alice"),
      templateUser: state.users[0],
      visitorId: "visitor-isolated-abc",
      prisma: mockPrisma,
      bcryptHash: (s) => `hashed:${s}`,
      nowMs: 1_700_000_000_000,
      ttlMs: 7_200_000,
    });

    expect(state.users.some((u) => u.id === 99)).toBe(false);
    expect(res.demoPersona).toBe("alice");
    expect(res.user.role).toBe("default");
    expect(res.user.username).toMatch(/^demo_alice_[0-9a-f]{10}$/);
    expect(
      state.workspace_users.some(
        (l) => l.user_id === res.user.id && l.workspace_id === 1
      )
    ).toBe(true);
    expect(
      state.user_mcp_credentials.some(
        (c) => c.userId === res.user.id && c.serverName === "tickets"
      )
    ).toBe(true);
  });
});

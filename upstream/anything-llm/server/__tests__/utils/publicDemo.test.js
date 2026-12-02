const {
  SEED_BIO_PREFIX,
  DEMO_PERSONAS,
  isPublicDemoEnabled,
  findDemoPersona,
  isEligibleDemoSeedUser,
  pickTargetWorkspaceSlug,
  presentDemoPersona,
} = require("../../utils/publicDemo");

describe("publicDemo security & feature-flag invariants", () => {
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
});

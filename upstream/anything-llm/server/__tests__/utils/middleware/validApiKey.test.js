/* eslint-env jest */
jest.mock("../../../models/systemSettings", () => ({
  SystemSettings: { isMultiUserMode: jest.fn() },
}));
jest.mock("../../../models/apiKeys", () => ({
  ApiKey: {
    findBySecret: jest.fn(),
    touchLastUsed: jest.fn(),
    secretPrefix: jest.fn((secret) => String(secret).slice(0, 8)),
    filterFields: jest.fn((apiKey) => {
      const {
        secret: _secret,
        secretHash: _hash,
        user: _user,
        ...rest
      } = apiKey;
      return rest;
    }),
  },
}));

const { SystemSettings } = require("../../../models/systemSettings");
const { ApiKey } = require("../../../models/apiKeys");
const { validApiKey } = require("../../../utils/middleware/validApiKey");
const { wasUnknownApiKey } = require("../../../utils/security/rateLimits");

const ALICE = {
  id: 2,
  username: "alice",
  role: "default",
  suspended: 0,
  password: "$2a$10$hash",
};

function keyFixture(overrides = {}) {
  return {
    id: 10,
    name: "alice-cli",
    secretHash: "hash",
    secretPrefix: "ABCDEFG-",
    createdBy: 1,
    userId: ALICE.id,
    legacyDisabled: false,
    user: { ...ALICE },
    ...overrides,
  };
}

function setKey(apiKey) {
  ApiKey.findBySecret.mockResolvedValue(apiKey);
}

// 显式的 `{ authorization: undefined }` 必须作为缺失的请求头到达中间件，
// 因此只有在没有传入选项时才应用默认值。
function run(options = { authorization: "Bearer some-secret" }) {
  const { authorization } = options;
  const request = {
    header: jest.fn((name) =>
      name.toLowerCase() === "authorization" ? authorization : undefined
    ),
  };
  const response = {
    locals: {},
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };
  const next = jest.fn();
  return validApiKey(request, response, next).then(() => ({
    response,
    next,
  }));
}

describe("validApiKey middleware", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    SystemSettings.isMultiUserMode.mockResolvedValue(true);
  });

  describe("multi-user mode", () => {
    it("rejects a key that is not bound to any user with 401 and attaches no user", async () => {
      setKey(keyFixture({ userId: null, user: null }));
      const { response, next } = await run();

      expect(next).not.toHaveBeenCalled();
      expect(response.status).toHaveBeenCalledWith(401);
      expect(response.locals.user).toBeUndefined();
    });

    it("accepts a key bound to an active user and exposes that user without sensitive fields", async () => {
      setKey(keyFixture());
      const { response, next } = await run();

      expect(next).toHaveBeenCalledTimes(1);
      expect(response.status).not.toHaveBeenCalled();
      expect(response.locals.multiUserMode).toBe(true);
      expect(response.locals.user).toMatchObject({
        id: ALICE.id,
        username: "alice",
        role: "default",
      });
      expect(response.locals.user.password).toBeUndefined();
      expect(response.locals.apiKey).toMatchObject({ id: 10, userId: 2 });
      expect(response.locals.apiKey.secretHash).toBeUndefined();
      expect(ApiKey.touchLastUsed).toHaveBeenCalledWith(
        expect.objectContaining({ id: 10 })
      );
    });

    it("rejects the key of a suspended user with 401", async () => {
      setKey(keyFixture({ user: { ...ALICE, suspended: 1 } }));
      const { response, next } = await run();

      expect(next).not.toHaveBeenCalled();
      expect(response.status).toHaveBeenCalledWith(401);
      expect(response.locals.user).toBeUndefined();
      // 存在但不能使用的 key 不计入未知 key 的限流（KTD17）
      expect(wasUnknownApiKey(response)).toBe(false);
    });

    it("rejects a legacy key until an administrator confirms its owner", async () => {
      setKey(keyFixture({ legacyDisabled: true }));
      let result = await run();
      expect(result.next).not.toHaveBeenCalled();
      expect(result.response.status).toHaveBeenCalledWith(401);
      expect(wasUnknownApiKey(result.response)).toBe(false);

      setKey(keyFixture({ legacyDisabled: false }));
      result = await run();
      expect(result.next).toHaveBeenCalledTimes(1);
    });

    it("rejects unknown or revoked keys with 403, as before", async () => {
      setKey(null);
      const { response, next } = await run();

      expect(next).not.toHaveBeenCalled();
      expect(response.status).toHaveBeenCalledWith(403);
      expect(response.json).toHaveBeenCalledWith({
        error: "No valid api key found.",
      });
      // 只有未知 key 计入 /v1 的限流（KTD17）
      expect(wasUnknownApiKey(response)).toBe(true);
    });
  });

  describe("single-user mode", () => {
    beforeEach(() => SystemSettings.isMultiUserMode.mockResolvedValue(false));

    it("keeps accepting keys that are not bound to a user", async () => {
      setKey(keyFixture({ userId: null, user: null, createdBy: null }));
      const { response, next } = await run();

      expect(next).toHaveBeenCalledTimes(1);
      expect(response.locals.multiUserMode).toBe(false);
      expect(response.locals.user).toBeUndefined();
    });

    it("still rejects unknown keys with 403", async () => {
      setKey(null);
      const { response, next } = await run();

      expect(next).not.toHaveBeenCalled();
      expect(response.status).toHaveBeenCalledWith(403);
    });
  });

  describe("authorization header handling", () => {
    it.each([
      ["missing", undefined],
      ["empty bearer", "Bearer"],
      ["empty string", ""],
    ])("returns 403 when the header is %s", async (_label, authorization) => {
      setKey(keyFixture());
      const { response, next } = await run({ authorization });

      expect(next).not.toHaveBeenCalled();
      expect(response.status).toHaveBeenCalledWith(403);
      expect(ApiKey.findBySecret).not.toHaveBeenCalled();
    });
  });
});

describe("validApiKey rejection log (identity-13)", () => {
  let warn;
  beforeEach(() => {
    jest.clearAllMocks();
    SystemSettings.isMultiUserMode.mockResolvedValue(true);
    warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  const logged = () => warn.mock.calls.map((call) => call.join(" ")).join("\n");

  it("an unknown key logs its reason and prefix, never the whole key", async () => {
    setKey(null);
    await run({ authorization: "Bearer ZZZZZZZ-1234567-ABCDEFG-HIJKLMN" });
    expect(logged()).toMatch(/"reason":"unknown_key"/);
    expect(logged()).toMatch(/"keyPrefix":"ZZZZZZZ-"/);
    expect(logged()).not.toMatch(/1234567-ABCDEFG/);
  });

  it.each([
    ["key_without_owner", { userId: null, user: null }],
    ["owner_suspended", { user: { ...ALICE, suspended: 1 } }],
    ["legacy_key_unconfirmed", { legacyDisabled: true }],
  ])(
    "logs %s with the stored prefix and owner id",
    async (reason, overrides) => {
      setKey(keyFixture(overrides));
      await run();
      expect(logged()).toMatch(new RegExp(`"reason":"${reason}"`));
      expect(logged()).toMatch(/"keyPrefix":"ABCDEFG-"/);
    }
  );

  it("a missing key logs missing_key", async () => {
    await run({ authorization: undefined });
    expect(logged()).toMatch(/"reason":"missing_key"/);
  });

  it("an accepted key logs nothing", async () => {
    setKey(keyFixture());
    await run();
    expect(warn).not.toHaveBeenCalled();
  });
});

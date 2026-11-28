/* eslint-env jest */
// KTD4：读取“是否处于多用户模式”失败时，所有据此做鉴权判断的入口都拒绝请求，
// 不回落为单用户语义（单用户分支不要求用户身份，/v1 的访问级别全部放行）。
jest.mock("../../../models/systemSettings", () => ({
  SystemSettings: { isMultiUserMode: jest.fn() },
}));
jest.mock("../../../models/apiKeys", () => ({
  ApiKey: {
    findBySecret: jest.fn(),
    touchLastUsed: jest.fn(),
    filterFields: jest.fn((key) => key),
  },
}));
jest.mock("../../../models/browserExtensionApiKey", () => ({
  BrowserExtensionApiKey: { validate: jest.fn() },
}));
jest.mock("../../../models/mobileDevice", () => ({
  MobileDevice: { get: jest.fn(), tempToken: jest.fn() },
}));
jest.mock("../../../models/user", () => ({
  User: {
    get: jest.fn(),
    filterFields: jest.fn((user) => user),
  },
}));

const { SystemSettings } = require("../../../models/systemSettings");
const { ApiKey } = require("../../../models/apiKeys");
const {
  BrowserExtensionApiKey,
} = require("../../../models/browserExtensionApiKey");
const { MobileDevice } = require("../../../models/mobileDevice");
const { User } = require("../../../models/user");
const { validApiKey } = require("../../../utils/middleware/validApiKey");
const {
  validatedRequest,
} = require("../../../utils/middleware/validatedRequest");
const {
  ROLES,
  flexUserRoleValid,
  strictMultiUserRoleValid,
  isSingleUserMode,
} = require("../../../utils/middleware/multiUserProtected");
const {
  validBrowserExtensionApiKey,
} = require("../../../utils/middleware/validBrowserExtensionApiKey");
const {
  validRegistrationToken,
} = require("../../../endpoints/mobile/middleware");
const { socketMayJoin } = require("../../../utils/agents/socketAuth");

function mockResponse(locals = {}) {
  const response = {
    locals,
    headersSent: false,
    statusCode: 200,
    headers: {},
    body: undefined,
  };
  response.status = jest.fn((code) => {
    response.statusCode = code;
    return response;
  });
  response.json = jest.fn((body) => {
    response.body = body;
    response.headersSent = true;
    return response;
  });
  response.set = jest.fn((name, value) => {
    response.headers[name] = value;
    return response;
  });
  response.sendStatus = jest.fn((code) => {
    response.statusCode = code;
    response.headersSent = true;
    return { end: jest.fn() };
  });
  return response;
}

function mockRequest(authorization = "Bearer some-secret") {
  return {
    header: (name) =>
      name.toLowerCase() === "authorization" ? authorization : undefined,
    headers: { authorization },
  };
}

async function run(middleware, request = mockRequest(), locals = {}) {
  const response = mockResponse(locals);
  const next = jest.fn();
  await middleware(request, response, next);
  return { response, next };
}

function expectAuthUnavailable({ response, next }) {
  expect(next).not.toHaveBeenCalled();
  expect(response.statusCode).toBe(503);
  expect(response.body).toEqual({
    error: expect.stringMatching(/temporarily unavailable/),
    requestId: null,
  });
  expect(response.headers["Retry-After"]).toBe("5");
}

let consoleError;
beforeEach(() => {
  jest.clearAllMocks();
  SystemSettings.isMultiUserMode.mockRejectedValue(
    new Error("SQLITE_BUSY: database is locked")
  );
  consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => consoleError.mockRestore());

describe("multi-user mode read failure fails closed", () => {
  it("asks SystemSettings for a fail-closed read", async () => {
    await run(validApiKey);
    expect(SystemSettings.isMultiUserMode).toHaveBeenCalledWith({
      failClosed: true,
    });
  });

  it("/v1 API keys: 503, the key is never looked up", async () => {
    const result = await run(validApiKey);
    expectAuthUnavailable(result);
    expect(ApiKey.findBySecret).not.toHaveBeenCalled();
    expect(result.response.locals.multiUserMode).toBeUndefined();
  });

  it("web sessions: 503 instead of the single-user passthrough", async () => {
    // 单用户分支在没有 AUTH_TOKEN 时直接放行，正是读取失败时不能落入的分支。
    const saved = process.env.AUTH_TOKEN;
    delete process.env.AUTH_TOKEN;
    try {
      expectAuthUnavailable(await run(validatedRequest));
    } finally {
      if (saved !== undefined) process.env.AUTH_TOKEN = saved;
    }
  });

  it.each([
    ["strictMultiUserRoleValid", strictMultiUserRoleValid([ROLES.admin])],
    ["flexUserRoleValid", flexUserRoleValid([ROLES.admin])],
    ["isSingleUserMode", isSingleUserMode],
  ])("%s: 503 when it has to read the mode itself", async (_name, mw) => {
    expectAuthUnavailable(await run(mw));
  });

  it("role middleware reuses the mode already resolved by validatedRequest", async () => {
    const admin = { id: 1, role: ROLES.admin };
    const { response, next } = await run(
      flexUserRoleValid([ROLES.admin]),
      mockRequest(),
      { multiUserMode: true, user: admin }
    );
    expect(next).toHaveBeenCalledTimes(1);
    expect(response.statusCode).toBe(200);
    expect(SystemSettings.isMultiUserMode).not.toHaveBeenCalled();
  });

  it("browser extension keys: 503, the key is never validated", async () => {
    const result = await run(validBrowserExtensionApiKey);
    expectAuthUnavailable(result);
    expect(BrowserExtensionApiKey.validate).not.toHaveBeenCalled();
  });

  it("mobile registration tokens: 503 and the one-time token is not consumed", async () => {
    const result = await run(validRegistrationToken);
    expectAuthUnavailable(result);
    expect(MobileDevice.tempToken).not.toHaveBeenCalled();
    expect(User.get).not.toHaveBeenCalled();
  });

  it("agent websocket handshake is refused", async () => {
    const upgrade = {
      headers: { "sec-websocket-protocol": "anythingllm.jwt, some.jwt" },
    };
    await expect(socketMayJoin(upgrade, { user_id: 2 })).resolves.toBe(false);
    expect(User.get).not.toHaveBeenCalled();
  });
});

describe("successful reads keep the existing behaviour", () => {
  it("single-user mode still accepts any valid key", async () => {
    SystemSettings.isMultiUserMode.mockResolvedValue(false);
    ApiKey.findBySecret.mockResolvedValue({ id: 1, userId: null });
    const { response, next } = await run(validApiKey);
    expect(next).toHaveBeenCalledTimes(1);
    expect(response.locals.multiUserMode).toBe(false);
  });

  it("unexpected errors after the mode read go to the error handler, not a hung request", async () => {
    SystemSettings.isMultiUserMode.mockResolvedValue(true);
    const failure = new Error("unexpected");
    ApiKey.findBySecret.mockRejectedValue(failure);
    const { response, next } = await run(validApiKey);
    expect(next).toHaveBeenCalledWith(failure);
    expect(response.headersSent).toBe(false);
  });
});

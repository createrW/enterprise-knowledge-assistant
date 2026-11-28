/* eslint-env jest */
const crypto = require("crypto");

jest.mock("../../../utils/prisma", () => {
  const mockDb = { api_keys: [] };
  const matches = (row, where = {}) =>
    Object.entries(where).every(([key, value]) =>
      value && typeof value === "object" && "not" in value
        ? row[key] !== value.not
        : row[key] === value
    );
  const prisma = {
    __db: mockDb,
    api_keys: {
      findMany: jest.fn(async ({ where, select }) =>
        mockDb.api_keys
          .filter((r) => matches(r, where))
          .map((r) =>
            Object.fromEntries(Object.keys(select).map((k) => [k, r[k]]))
          )
      ),
      // 与真实 prisma 查询一样延迟执行：仅在事务运行时才应用。
      update: jest.fn(({ where, data }) => ({ where, data })),
    },
    $executeRawUnsafe: jest.fn(async () => 0),
    $transaction: jest.fn(async (operations) => {
      // 全有或全无：先校验每一行都存在，再应用任何变更。
      const rows = operations.map(({ where }) =>
        mockDb.api_keys.find((r) => r.id === where.id)
      );
      if (rows.some((r) => !r)) throw new Error("Record to update not found.");
      operations.forEach(({ data }, i) => Object.assign(rows[i], data));
      return rows;
    }),
  };
  return prisma;
});

const prisma = require("../../../utils/prisma");
const upgradeLegacyApiKeys = require("../../../utils/boot/upgradeLegacyApiKeys");

const sha256 = (value) =>
  crypto.createHash("sha256").update(value).digest("hex");

describe("upgradeLegacyApiKeys", () => {
  let logSpy;
  let errorSpy;
  beforeEach(() => {
    jest.clearAllMocks();
    logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    prisma.__db.api_keys = [
      {
        id: 1,
        secret: "AAAAAAA-BBBBBBB-CCCCCCC-DDDDDDD",
        secretHash: null,
        secretPrefix: null,
      },
      {
        id: 2,
        secret: "EEEEEEE-FFFFFFF-GGGGGGG-HHHHHHH",
        secretHash: null,
        secretPrefix: null,
      },
      {
        id: 3,
        secret: null,
        secretHash: "already-hashed",
        secretPrefix: "IIIIIII-",
      },
    ];
  });
  afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it("hashes every plaintext secret, records its prefix and clears the plaintext in one transaction", async () => {
    const upgraded = await upgradeLegacyApiKeys();

    expect(upgraded).toBe(2);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.__db.api_keys).toEqual([
      {
        id: 1,
        secret: null,
        secretHash: sha256("AAAAAAA-BBBBBBB-CCCCCCC-DDDDDDD"),
        secretPrefix: "AAAAAAA-",
      },
      {
        id: 2,
        secret: null,
        secretHash: sha256("EEEEEEE-FFFFFFF-GGGGGGG-HHHHHHH"),
        secretPrefix: "EEEEEEE-",
      },
      {
        id: 3,
        secret: null,
        secretHash: "already-hashed",
        secretPrefix: "IIIIIII-",
      },
    ]);
  });

  it("does nothing on later boots once no plaintext secrets remain", async () => {
    await upgradeLegacyApiKeys();
    jest.clearAllMocks();
    const snapshot = JSON.stringify(prisma.__db.api_keys);

    expect(await upgradeLegacyApiKeys()).toBe(0);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(JSON.stringify(prisma.__db.api_keys)).toBe(snapshot);
  });

  it("leaves every key unchanged and rethrows when the transaction fails", async () => {
    prisma.$transaction.mockRejectedValueOnce(new Error("database is locked"));
    const snapshot = JSON.stringify(prisma.__db.api_keys);

    // 失败要让启动任务知道（重试 3 次后以非零码退出），不再静默返回 0（KTD15）
    await expect(upgradeLegacyApiKeys()).rejects.toThrow("database is locked");
    expect(JSON.stringify(prisma.__db.api_keys)).toBe(snapshot);
    expect(errorSpy).toHaveBeenCalled();
  });
});

describe("upgradeLegacyApiKeys clears plaintext from free pages (migrations-1)", () => {
  let errorSpy;
  let logSpy;
  beforeEach(() => {
    jest.clearAllMocks();
    logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    prisma.__db.api_keys = [
      {
        id: 1,
        secret: "AAAAAAA-BBBBBBB-CCCCCCC-DDDDDDD",
        secretHash: null,
        secretPrefix: null,
      },
    ];
  });
  afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it("runs VACUUM once after upgrading at least one key", async () => {
    expect(await upgradeLegacyApiKeys({ vacuumRetryDelayMs: 0 })).toBe(1);
    expect(prisma.$executeRawUnsafe).toHaveBeenCalledTimes(1);
    expect(prisma.$executeRawUnsafe).toHaveBeenCalledWith("VACUUM");
  });

  it("does not VACUUM when there is nothing to upgrade", async () => {
    prisma.__db.api_keys = [];
    expect(await upgradeLegacyApiKeys({ vacuumRetryDelayMs: 0 })).toBe(0);
    expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
  });

  it("does not VACUUM when the upgrade transaction fails", async () => {
    prisma.$transaction.mockRejectedValueOnce(new Error("database is locked"));
    await expect(
      upgradeLegacyApiKeys({ vacuumRetryDelayMs: 0 })
    ).rejects.toThrow("database is locked");
    expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
    expect(errorSpy.mock.calls.flat().join(" ")).toMatch(/stay unusable/);
  });

  it("retries a busy VACUUM and still reports the upgraded keys when it keeps failing", async () => {
    prisma.$executeRawUnsafe.mockRejectedValue(new Error("SQLITE_BUSY"));
    expect(await upgradeLegacyApiKeys({ vacuumRetryDelayMs: 0 })).toBe(1);
    expect(prisma.$executeRawUnsafe).toHaveBeenCalledTimes(3);
    expect(errorSpy.mock.calls.flat().join(" ")).toMatch(/VACUUM failed/);
    prisma.$executeRawUnsafe.mockReset();
    prisma.$executeRawUnsafe.mockResolvedValue(0);
  });
});

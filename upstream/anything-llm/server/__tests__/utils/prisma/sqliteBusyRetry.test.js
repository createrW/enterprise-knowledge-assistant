/* eslint-env jest */
// SQLite 锁冲突的有界重试（spec-debug：并发 /v1 请求下 touchLastUsed 报
// "Timed out during query execution"；索引 worker 的 document_vectors.deleteMany 同样失败）。
// Prisma 在 SQLite 上的 update / deleteMany 是先读后写的 DEFERRED 事务，并发写入时锁升级冲突
// 立即失败；失败的隐式事务整体回滚，所以只对事务之外的单个写操作重试。
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const {
  isSqliteBusyError,
  sqliteBusyRetry,
  installSqliteBusyRetry,
} = require("../../../utils/prisma/sqliteBusyRetry");

const SERVER_DIR = path.resolve(__dirname, "../../..");
const busy = () =>
  new Error(
    "Invalid `prisma.api_keys.update()` invocation:\nError occurred during query execution:\nConnectorError(ConnectorError { user_facing_error: None, kind: ConnectionError(Timed out during query execution.), transient: false })"
  );
const params = (overrides = {}) => ({
  model: "api_keys",
  action: "update",
  args: {},
  runInTransaction: false,
  ...overrides,
});
const noSleep = jest.fn(async () => {});

beforeEach(() => noSleep.mockClear());

describe("isSqliteBusyError", () => {
  it("recognises the lock-conflict failures Prisma reports for SQLite", () => {
    expect(isSqliteBusyError(busy())).toBe(true);
    expect(
      isSqliteBusyError(new Error("SQLITE_BUSY: database is locked"))
    ).toBe(true);
    expect(isSqliteBusyError(new Error("Record to update not found."))).toBe(
      false
    );
    expect(isSqliteBusyError(new Error("Unique constraint failed"))).toBe(
      false
    );
    expect(isSqliteBusyError(null)).toBe(false);
  });
});

describe("sqliteBusyRetry middleware", () => {
  it("retries a write that hit a lock conflict until it succeeds", async () => {
    const next = jest
      .fn()
      .mockRejectedValueOnce(busy())
      .mockRejectedValueOnce(busy())
      .mockResolvedValueOnce({ count: 1 });
    const onRetry = jest.fn();
    const middleware = sqliteBusyRetry({
      sleep: noSleep,
      random: () => 0,
      onRetry,
    });
    await expect(middleware(params(), next)).resolves.toEqual({ count: 1 });
    expect(next).toHaveBeenCalledTimes(3);
    expect(
      onRetry.mock.calls.map(([info]) => [info.attempt, info.delayMs])
    ).toEqual([
      [1, 25],
      [2, 50],
    ]);
  });

  it("gives up after the configured number of attempts and rethrows the conflict", async () => {
    const next = jest.fn().mockRejectedValue(busy());
    const middleware = sqliteBusyRetry({ attempts: 3, sleep: noSleep });
    await expect(middleware(params(), next)).rejects.toThrow(
      /Timed out during query execution/
    );
    expect(next).toHaveBeenCalledTimes(3);
  });

  it("caps the backoff and keeps the jitter below one base delay", async () => {
    const next = jest.fn().mockRejectedValue(busy());
    const onRetry = jest.fn();
    const middleware = sqliteBusyRetry({
      attempts: 8,
      sleep: noSleep,
      random: () => 0.999,
      onRetry,
    });
    await expect(middleware(params(), next)).rejects.toThrow();
    const delays = onRetry.mock.calls.map(([info]) => info.delayMs);
    expect(Math.max(...delays)).toBeLessThanOrEqual(400 + 24);
    expect(delays[0]).toBe(25 + 24);
  });

  // 同一条报错也可能来自等满忙等待（实测约 5.3 秒）的锁等待超时：已经等了很久，再重试只会
  // 把请求成倍挂起。重试只在总时间预算内进行（spec-code-review 发现 #1）。
  it("does not retry a conflict that already used up the time budget, like a 5 s lock-wait timeout", async () => {
    let clock = 0;
    const next = jest.fn(async () => {
      clock += 5_300;
      throw busy();
    });
    const middleware = sqliteBusyRetry({ sleep: noSleep, now: () => clock });
    await expect(middleware(params(), next)).rejects.toThrow(
      /Timed out during query execution/
    );
    expect(next).toHaveBeenCalledTimes(1);
    expect(noSleep).not.toHaveBeenCalled();
  });

  it("stops retrying once the next wait would exceed the time budget", async () => {
    let clock = 0;
    const next = jest.fn(async () => {
      clock += 10;
      throw busy();
    });
    const sleep = jest.fn(async (ms) => {
      clock += ms;
    });
    const middleware = sqliteBusyRetry({
      attempts: 50,
      sleep,
      random: () => 0,
      now: () => clock,
      maxElapsedMs: 300,
    });
    await expect(middleware(params(), next)).rejects.toThrow();
    // 25 + 50 + 100 = 175 毫秒的等待加上每次尝试的 10 毫秒仍在 300 毫秒内；再等 200 毫秒就超出
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([25, 50, 100]);
    expect(next).toHaveBeenCalledTimes(4);
    expect(clock).toBeLessThanOrEqual(300);
  });

  it("does not retry other errors", async () => {
    const next = jest
      .fn()
      .mockRejectedValue(new Error("Unique constraint failed"));
    await expect(
      sqliteBusyRetry({ sleep: noSleep })(params(), next)
    ).rejects.toThrow("Unique constraint failed");
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("does not retry inside a transaction, reads, or raw queries", async () => {
    const middleware = sqliteBusyRetry({ sleep: noSleep });
    for (const p of [
      params({ runInTransaction: true }),
      params({ action: "findMany" }),
      params({ model: undefined, action: "executeRaw" }),
    ]) {
      const next = jest.fn().mockRejectedValue(busy());
      await expect(middleware(p, next)).rejects.toThrow();
      expect(next).toHaveBeenCalledTimes(1);
    }
    expect(noSleep).not.toHaveBeenCalled();
  });

  it("is installed only on SQLite clients", () => {
    const sqlite = { _activeProvider: "sqlite", $use: jest.fn() };
    const postgres = { _activeProvider: "postgresql", $use: jest.fn() };
    expect(installSqliteBusyRetry(sqlite)).toBe(true);
    expect(sqlite.$use).toHaveBeenCalledTimes(1);
    expect(installSqliteBusyRetry(postgres)).toBe(false);
    expect(postgres.$use).not.toHaveBeenCalled();
    expect(installSqliteBusyRetry(null)).toBe(false);
  });
});

// 在真实 SQLite 上验证：多个连接并发写同一行、或删除与插入交错时，装了重试的客户端没有失败。
// 不装重试时同样的负载约一半到九成失败（见提交说明中的对比），这里只断言修复后的行为。
describe("concurrent writes on a real SQLite database", () => {
  let dir;
  let clients;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-busy-"));
    fs.cpSync(path.join(SERVER_DIR, "prisma"), path.join(dir, "prisma"), {
      recursive: true,
    });
    const schema = path.join(dir, "prisma", "schema.prisma");
    fs.writeFileSync(
      schema,
      fs
        .readFileSync(schema, "utf8")
        .replace(
          "file:../storage/anythingllm.db",
          `file:${path.join(dir, "test.db")}`
        )
    );
    const migrate = spawnSync(
      process.execPath,
      [
        require.resolve("prisma/build/index.js"),
        "migrate",
        "deploy",
        "--schema",
        schema,
      ],
      { cwd: SERVER_DIR, encoding: "utf8", timeout: 60_000 }
    );
    if (migrate.status !== 0)
      throw new Error(`migrate deploy failed: ${migrate.stderr}`);
    const { PrismaClient } = require("@prisma/client");
    clients = Array.from({ length: 6 }, () => {
      const client = new PrismaClient({
        datasources: { db: { url: `file:${path.join(dir, "test.db")}` } },
      });
      client.__retryInstalled = installSqliteBusyRetry(client);
      return client;
    });
  }, 90_000);

  afterAll(async () => {
    await Promise.all((clients || []).map((client) => client.$disconnect()));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // $use 在 Prisma 6 中被移除：升级后这里会失败，提醒把中间件迁移为 client extension，
  // 否则 installSqliteBusyRetry 找不到 $use 就不安装，保护会悄悄消失
  it("installs on a real SQLite PrismaClient", () => {
    expect(clients.map((client) => client.__retryInstalled)).toEqual(
      Array(6).fill(true)
    );
  });

  // 重试只在事务之外进行，依赖 Prisma 把事务中的语句标记为 runInTransaction
  it("sees statements of interactive and batch transactions as runInTransaction", async () => {
    const { PrismaClient } = require("@prisma/client");
    const probe = new PrismaClient({
      datasources: { db: { url: `file:${path.join(dir, "test.db")}` } },
    });
    const seen = [];
    probe.$use(async (params, next) => {
      if (params.action === "update") seen.push(params.runInTransaction);
      return next(params);
    });
    try {
      const key = await probe.api_keys.create({
        data: { name: "itx", secretHash: "busy-itx" },
      });
      await probe.$transaction(async (tx) => {
        await tx.api_keys.update({
          where: { id: key.id },
          data: { name: "a" },
        });
      });
      await probe.$transaction([
        probe.api_keys.update({ where: { id: key.id }, data: { name: "b" } }),
      ]);
      await probe.api_keys.update({
        where: { id: key.id },
        data: { name: "c" },
      });
      expect(seen).toEqual([true, true, false]);
    } finally {
      await probe.$disconnect();
    }
  });

  it("concurrent update() of the same row from several connections all succeed", async () => {
    const [main] = clients;
    for (let round = 0; round < 10; round += 1) {
      const key = await main.api_keys.create({
        data: { name: "busy", secretHash: `busy-update-${round}` },
      });
      const results = await Promise.allSettled(
        clients.map((client) =>
          client.api_keys.update({
            where: { id: key.id },
            data: { lastUsedAt: new Date() },
          })
        )
      );
      expect(results.filter((r) => r.status === "rejected")).toEqual([]);
    }
  }, 60_000);

  // touchLastUsed 的写法：节流条件写在 WHERE 里的单条 updateMany。并发时只有一个连接真正写入，
  // 其余更新 0 行，且都不失败（测试缺口：此前只在内存替身中验证）。
  it("a conditional updateMany lets exactly one of many concurrent writers win", async () => {
    const [main] = clients;
    for (let round = 0; round < 10; round += 1) {
      const key = await main.api_keys.create({
        data: { name: "busy", secretHash: `busy-throttle-${round}` },
      });
      const now = new Date();
      const results = await Promise.allSettled(
        clients.map((client) =>
          client.api_keys.updateMany({
            where: {
              id: key.id,
              OR: [
                { lastUsedAt: null },
                { lastUsedAt: { lt: new Date(now.getTime() - 60_000) } },
              ],
            },
            data: { lastUsedAt: now },
          })
        )
      );
      expect(results.filter((r) => r.status === "rejected")).toEqual([]);
      expect(results.reduce((sum, r) => sum + r.value.count, 0)).toBe(1);
    }
  }, 60_000);

  it("deleteMany() interleaved with inserts from other connections all succeed", async () => {
    const [main] = clients;
    for (let round = 0; round < 10; round += 1) {
      const docs = [0, 1, 2].map((i) => `busy-doc-${round}-${i}`);
      for (const docId of docs)
        await main.$transaction(
          Array.from({ length: 10 }, (_, j) =>
            main.document_vectors.create({
              data: { docId, vectorId: `${docId}-${j}` },
            })
          )
        );
      const results = await Promise.allSettled([
        ...docs.map((docId, i) =>
          clients[i].document_vectors.deleteMany({ where: { docId } })
        ),
        ...[3, 4, 5].map((i) =>
          clients[i].document_vectors.create({
            data: {
              docId: `busy-new-${round}-${i}`,
              vectorId: `busy-new-${round}-${i}`,
            },
          })
        ),
      ]);
      expect(results.filter((r) => r.status === "rejected")).toEqual([]);
      for (const docId of docs)
        expect(await main.document_vectors.count({ where: { docId } })).toBe(0);
    }
  }, 60_000);
});

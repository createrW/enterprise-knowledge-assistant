/* eslint-env jest */
// U11（KTD15）：单实例租约。两个“实例”是连到同一个真实 SQLite 库的两个 PrismaClient，
// 与生产中两个容器共用一个存储卷的情形一致；时钟可注入，过期与续约不需要真的等待。
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const {
  InstanceLease,
  LeaseHeldError,
  LEASE_EXIT_CODE,
} = require("../../../utils/boot/instanceLease");
const {
  installSqliteBusyRetry,
} = require("../../../utils/prisma/sqliteBusyRetry");

const SERVER_DIR = path.resolve(__dirname, "../../..");
const quietLogger = () => ({
  log: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
});

describe("instance lease on a real SQLite database", () => {
  let dir;
  let clients;
  let clock;
  const now = () => clock;

  function lease(client, overrides = {}) {
    return new InstanceLease({
      prisma: client,
      ttlMs: 60_000,
      renewEveryMs: 20_000,
      pollMs: 2_000,
      startedAt: new Date(clock),
      now,
      sleep: async (ms) => {
        clock += ms;
      },
      logger: quietLogger(),
      ...overrides,
    });
  }

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "instance-lease-"));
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
    clients = Array.from({ length: 4 }, () => {
      const client = new PrismaClient({
        datasources: { db: { url: `file:${path.join(dir, "test.db")}` } },
      });
      installSqliteBusyRetry(client);
      return client;
    });
  }, 90_000);

  afterAll(async () => {
    await Promise.all((clients || []).map((client) => client.$disconnect()));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    clock = Date.parse("2026-11-28T12:00:00Z");
    await clients[0].instance_leases.deleteMany({});
  });

  it("lets exactly one of several instances acquire the lease at the same time", async () => {
    const leases = clients.map((client) => lease(client));
    const results = await Promise.all(leases.map((l) => l.tryAcquire()));
    expect(results.filter((r) => r.acquired)).toHaveLength(1);
    const winner = leases[results.findIndex((r) => r.acquired)];
    for (const result of results.filter((r) => !r.acquired))
      expect(result.holder.holderId).toBe(winner.holderId);
    expect(leases.filter((l) => l.isHeld())).toEqual([winner]);
    expect(await clients[0].instance_leases.count()).toBe(1);
  });

  it("makes a second instance give up with exit code 75 and name the holder", async () => {
    const first = lease(clients[0], { hostname: "ckb-first" });
    await first.acquire();
    const logger = quietLogger();
    // 第二个实例等待期间，第一个实例照常每 20 秒续约（假时钟下由 sleep 驱动）
    let lastRenewal = clock;
    const second = lease(clients[1], {
      logger,
      sleep: async (ms) => {
        clock += ms;
        if (clock - lastRenewal >= 20_000) {
          expect(await first.renewOnce()).toBe("renewed");
          lastRenewal = clock;
        }
      },
    });
    const started = clock;

    const error = await second.acquire().catch((e) => e);
    expect(error).toBeInstanceOf(LeaseHeldError);
    expect(error.exitCode).toBe(LEASE_EXIT_CODE);
    expect(LEASE_EXIT_CODE).toBe(75);
    // 等待了 TTL 加 10 秒，日志与错误里有持有者的实例 ID、主机名、启动时间与最后心跳
    expect(clock - started).toBeGreaterThanOrEqual(70_000);
    expect(error.message).toContain(first.holderId);
    expect(error.message).toContain("ckb-first");
    expect(error.message).toMatch(/started 2026-11-28T12:00:00/);
    const row = await clients[0].instance_leases.findUnique({
      where: { name: "primary" },
    });
    expect(row.heartbeatAt.getTime()).toBeGreaterThan(started);
    expect(error.message).toContain(
      `last heartbeat ${row.heartbeatAt.toISOString()} (10s ago)`
    );
    expect(logger.warn.mock.calls.flat().join(" ")).toContain(first.holderId);
    expect(second.isHeld()).toBe(false);
    // 第一个实例不受影响
    expect(first.isHeld()).toBe(true);
    expect(row.holderId).toBe(first.holderId);
  });

  it("hands the lease over immediately once the holder releases it", async () => {
    const first = lease(clients[0]);
    await first.acquire();
    expect(await first.release()).toBe(true);
    expect(first.isHeld()).toBe(false);
    const second = lease(clients[1]);
    const started = clock;
    await second.acquire();
    expect(clock).toBe(started);
    expect(second.isHeld()).toBe(true);
  });

  it("lets a new instance take over after a crashed holder's lease expires", async () => {
    const crashed = lease(clients[0]);
    await crashed.acquire();
    // 崩溃：既不续约也不释放
    const logger = quietLogger();
    const next = lease(clients[1], { logger });
    clock += 30_000;
    expect((await next.tryAcquire()).acquired).toBe(false);
    const started = clock;
    await next.acquire();
    // 在旧租约到期（取得后 60 秒）时接管，等待没有超过上限
    expect(clock).toBeGreaterThanOrEqual(started + 30_000);
    expect(clock - started).toBeLessThan(70_000);
    expect(next.isHeld()).toBe(true);
    expect(logger.warn.mock.calls.flat().join(" ")).toMatch(
      new RegExp(`took over an expired instance lease from instance ${crashed.holderId}`)
    );
  });

  it("renews with a holder-equals-me condition and extends the expiry", async () => {
    const holder = lease(clients[0]);
    await holder.acquire();
    clock += 20_000;
    expect(await holder.renewOnce()).toBe("renewed");
    const row = await clients[0].instance_leases.findUnique({
      where: { name: "primary" },
    });
    expect(row.heartbeatAt.getTime()).toBe(clock);
    expect(row.expiresAt.getTime()).toBe(clock + 60_000);
    // 按本机时钟仍有效（续约后的 59 秒）
    clock += 59_000;
    expect(holder.isHeld()).toBe(true);
    clock += 2_000;
    expect(holder.isHeld()).toBe(false);
  });

  it("treats a renewal that updates no row as a lost lease and calls onLost once", async () => {
    const holder = lease(clients[0]);
    await holder.acquire();
    const onLost = jest.fn();
    holder.startRenewal({ onLost });
    // 本实例被冻结超过 TTL，另一个实例在此期间接管
    clock += 61_000;
    const other = lease(clients[1]);
    await other.acquire();

    expect(await holder.renewOnce()).toBe("lost");
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(onLost.mock.calls[0][0].reason).toMatch(/no longer belongs/);
    expect(holder.isHeld()).toBe(false);
    expect(await holder.renewOnce()).toBe("idle");
    // 失去租约的实例释放时不会删掉新持有者的记录
    expect(await holder.release()).toBe(false);
    expect(other.isHeld()).toBe(true);
    expect(await clients[0].instance_leases.count()).toBe(1);
  });
});

describe("instance lease renewal failures", () => {
  let clock;
  function fakeLease(updateMany) {
    const prisma = {
      instance_leases: { updateMany, deleteMany: jest.fn() },
    };
    const lease = new InstanceLease({
      prisma,
      ttlMs: 60_000,
      renewEveryMs: 20_000,
      now: () => clock,
      logger: quietLogger(),
    });
    return lease;
  }

  /** 让租约处于“刚取得”的状态，不经过数据库。 */
  async function acquiredLease(updateMany) {
    const lease = fakeLease(updateMany);
    jest
      .spyOn(require("../../../utils/prisma/writeTransaction"), "writeTransaction")
      .mockImplementation(async (fn) =>
        fn({
          instance_leases: {
            findUnique: async () => null,
            create: async () => ({}),
          },
        })
      );
    await lease.tryAcquire();
    return lease;
  }

  beforeEach(() => {
    clock = Date.parse("2026-11-28T12:00:00Z");
  });
  afterEach(() => jest.restoreAllMocks());

  it("retries within the remaining TTL when renewal throws, then succeeds without losing the lease", async () => {
    const updateMany = jest
      .fn()
      .mockRejectedValueOnce(new Error("SQLITE_BUSY: database is locked"))
      .mockResolvedValueOnce({ count: 1 });
    const lease = await acquiredLease(updateMany);
    const onLost = jest.fn();
    lease.startRenewal({ onLost });

    clock += 20_000;
    expect(await lease.renewOnce()).toBe("retry");
    expect(lease.isHeld()).toBe(true);
    clock += 2_000;
    expect(await lease.renewOnce()).toBe("renewed");
    expect(onLost).not.toHaveBeenCalled();
    expect(lease.isHeld()).toBe(true);
    lease.release();
  });

  it("gives up before the lease expires when renewal keeps throwing", async () => {
    const updateMany = jest.fn().mockRejectedValue(new Error("disk I/O error"));
    const lease = await acquiredLease(updateMany);
    const onLost = jest.fn();
    lease.startRenewal({ onLost });

    clock += 20_000;
    expect(await lease.renewOnce()).toBe("retry");
    clock += 20_000; // 距离到期 20 秒：仍不少于一个续约周期
    expect(await lease.renewOnce()).toBe("retry");
    clock += 1_000; // 距离到期 19 秒，少于一个续约周期
    expect(await lease.renewOnce()).toBe("lost");
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(onLost.mock.calls[0][0].reason).toMatch(/disk I\/O error/);
    expect(lease.isHeld()).toBe(false);
  });

  it("renews from its own timer every renewal interval", async () => {
    jest.useFakeTimers();
    try {
      const updateMany = jest.fn().mockResolvedValue({ count: 1 });
      const lease = await acquiredLease(updateMany);
      lease.startRenewal();
      await jest.advanceTimersByTimeAsync(19_999);
      expect(updateMany).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(updateMany).toHaveBeenCalledTimes(1);
      expect(updateMany.mock.calls[0][0].where).toEqual({
        name: "primary",
        holderId: lease.holderId,
      });
      await jest.advanceTimersByTimeAsync(40_000);
      expect(updateMany).toHaveBeenCalledTimes(3);
      await lease.release();
      await jest.advanceTimersByTimeAsync(60_000);
      expect(updateMany).toHaveBeenCalledTimes(3);
    } finally {
      jest.useRealTimers();
    }
  });

  it("clamps a renewal interval that is too close to the TTL", () => {
    const logger = quietLogger();
    const lease = new InstanceLease({
      prisma: {},
      ttlMs: 30_000,
      renewEveryMs: 20_000,
      logger,
    });
    expect(lease.renewEveryMs).toBe(10_000);
    expect(logger.warn).toHaveBeenCalled();
  });
});

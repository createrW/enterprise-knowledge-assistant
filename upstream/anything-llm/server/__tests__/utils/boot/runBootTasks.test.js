/* eslint-env jest */
// U11（KTD15）：启动任务在监听之前按固定顺序执行（用替身记录调用顺序）；关键任务失败时以明确的
// 退出码退出、不开始监听；预热任务失败只记录；未持有租约或启动任务未完成时就绪检查返回 503。
const { EventEmitter } = require("events");

const mockOrder = [];
const mockFailures = {};
function mockStep(name) {
  return async () => {
    mockOrder.push(name);
    if (mockFailures[name]) throw new Error(mockFailures[name]);
  };
}

jest.mock("../../../utils/boot/upgradeLegacyApiKeys", () =>
  jest.fn(mockStep("legacy keys"))
);
jest.mock("../../../utils/boot/migrateWebBrowsingToDefault", () =>
  jest.fn(mockStep("web browsing"))
);
jest.mock("../../../utils/boot/markOnboarded", () =>
  jest.fn(mockStep("onboarded"))
);
jest.mock("../../../utils/comKey", () => ({
  CommunicationKey: jest.fn(() => mockOrder.push("communication key")),
}));
jest.mock("../../../utils/EncryptionManager", () => ({
  EncryptionManager: jest.fn(() => mockOrder.push("encryption manager")),
}));
jest.mock("../../../utils/BackgroundWorkers", () => ({
  BackgroundService: class {
    static _instance = null;
    boot() {
      return mockStep("background jobs")();
    }
  },
}));
jest.mock("../../../utils/telemetry", () => jest.fn(mockStep("telemetry")));
jest.mock("../../../utils/boot/eagerLoadContextWindows", () =>
  jest.fn(mockStep("context windows"))
);
jest.mock("../../../utils/PushNotifications", () => ({
  PushNotifications: {
    setupPushNotificationService: jest.fn(mockStep("push notifications")),
  },
}));
jest.mock("../../../utils/telegramBot", () => ({
  TelegramBotService: { bootIfActive: jest.fn(mockStep("telegram bot")) },
}));
jest.mock("../../../models/telemetry", () => ({
  Telemetry: { flush: jest.fn(async () => {}) },
}));

const upgradeLegacyApiKeys = require("../../../utils/boot/upgradeLegacyApiKeys");
const { bootServer } = require("../../../utils/boot");
const {
  runBootTasks,
  registerBootProbes,
  BootTaskError,
} = require("../../../utils/boot/runBootTasks");
const { LeaseHeldError } = require("../../../utils/boot/instanceLease");
const {
  evaluateReadiness,
  readinessHandler,
} = require("../../../utils/observability/readiness");

function fakeLease({ acquireError } = {}) {
  let held = false;
  const lease = {
    acquire: jest.fn(async () => {
      mockOrder.push("lease acquire");
      if (acquireError) throw acquireError;
      held = true;
    }),
    startRenewal: jest.fn(({ onLost } = {}) => {
      mockOrder.push("lease renewal");
      lease.onLost = onLost;
    }),
    isHeld: () => held,
    release: jest.fn(async () => {
      mockOrder.push("lease release");
      const was = held;
      held = false;
      return was;
    }),
  };
  return lease;
}

function fakeWorker() {
  return {
    setClaimGuard: jest.fn(),
    start: jest.fn(mockStep("worker start")),
    stop: jest.fn(async ({ timeoutMs } = {}) => {
      mockOrder.push(`worker stop ${timeoutMs}`);
      return { drained: true, jobId: null };
    }),
  };
}

function fakeServer({ listenError } = {}) {
  const server = new EventEmitter();
  server.listening = false;
  server.listen = jest.fn((port) => {
    mockOrder.push(`listen ${port}`);
    setImmediate(() => {
      if (listenError) return server.emit("error", listenError);
      server.listening = true;
      server.emit("listening");
    });
    return server;
  });
  server.close = jest.fn((callback) => {
    server.listening = false;
    callback?.();
  });
  server.closeIdleConnections = jest.fn();
  server.closeAllConnections = jest.fn();
  return server;
}

const quietLogger = () => ({
  log: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
});
// 让启动与停止流程中排队的异步步骤都执行完
async function flush() {
  for (let i = 0; i < 10; i += 1)
    await new Promise((resolve) => setImmediate(resolve));
}

async function boot({ lease = fakeLease(), server = fakeServer() } = {}) {
  const worker = fakeWorker();
  const exit = jest.fn();
  const logger = quietLogger();
  const processRef = new EventEmitter();
  const result = await bootServer({}, server, {
    port: 3001,
    lease,
    worker,
    exit,
    logger,
    processRef,
    sleep: async () => {},
  });
  await flush();
  return { ...result, lease, worker, server, exit, logger, processRef };
}

beforeEach(() => {
  mockOrder.length = 0;
  for (const key of Object.keys(mockFailures)) delete mockFailures[key];
  jest.clearAllMocks();
});

describe("bootServer", () => {
  it("runs the startup tasks in order and listens only after the lease is held and the worker started", async () => {
    let readinessDuringBoot = null;
    upgradeLegacyApiKeys.mockImplementationOnce(async () => {
      mockOrder.push("legacy keys");
      readinessDuringBoot = await evaluateReadiness();
    });
    const { started, worker, lease, exit } = await boot();

    expect(started).toBe(true);
    expect(exit).not.toHaveBeenCalled();
    const listenAt = mockOrder.indexOf("listen 3001");
    expect(mockOrder.slice(0, listenAt + 1)).toEqual([
      "lease acquire",
      "lease renewal",
      "legacy keys",
      "web browsing",
      "onboarded",
      "communication key",
      "encryption manager",
      "background jobs",
      "worker start",
      "listen 3001",
    ]);
    // 预热任务在监听之后
    expect(mockOrder.slice(listenAt + 1)).toEqual([
      "telemetry",
      "context windows",
      "push notifications",
      "telegram bot",
    ]);
    // worker 只在本实例持有租约时认领任务
    const guard = worker.setClaimGuard.mock.calls[0][0];
    expect(guard()).toBe(true);
    lease.release();
    expect(guard()).toBe(false);
    // 启动期间：租约已取得，但启动任务未完成
    expect(readinessDuringBoot.checks).toEqual({ lease: true, boot: false });
    expect(readinessDuringBoot.ready).toBe(false);
  });

  it("is ready once started and not ready while shutting down", async () => {
    const { processRef } = await boot();
    expect(await evaluateReadiness()).toEqual({
      ready: true,
      checks: { lease: true, boot: true },
    });
    processRef.emit("SIGTERM");
    expect((await evaluateReadiness()).checks.boot).toBe(false);
  });

  it("exits non-zero without listening when the legacy key upgrade fails 3 times", async () => {
    mockFailures["legacy keys"] = "database is locked";
    const { started, server, exit, worker, logger } = await boot();

    expect(started).toBe(false);
    expect(upgradeLegacyApiKeys).toHaveBeenCalledTimes(3);
    expect(server.listen).not.toHaveBeenCalled();
    expect(worker.start).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(1);
    // 已取得的租约在退出前释放，重启后的进程不必等租约过期
    expect(mockOrder).toContain("lease release");
    expect(logger.error.mock.calls.flat().join(" ")).toMatch(
      /legacy API key upgrade.*database is locked.*code 1/
    );
  });

  it("exits with 75 and names the holder when the lease stays held", async () => {
    const holder = {
      holderId: "holder-1234",
      hostname: "ckb-other",
      startedAt: new Date("2026-11-28T10:00:00Z"),
      heartbeatAt: new Date("2026-11-28T10:05:00Z"),
      expiresAt: new Date("2026-11-28T10:06:00Z"),
    };
    const lease = fakeLease({
      acquireError: new LeaseHeldError(holder, 70_000),
    });
    const { started, server, exit, logger } = await boot({ lease });

    expect(started).toBe(false);
    expect(server.listen).not.toHaveBeenCalled();
    expect(upgradeLegacyApiKeys).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(75);
    expect(logger.error.mock.calls.flat().join(" ")).toMatch(
      /holder-1234 on ckb-other.*last heartbeat 2026-11-28T10:05:00/
    );
  });

  it("exits with 1 when the port cannot be bound", async () => {
    const error = Object.assign(new Error("listen EADDRINUSE"), {
      code: "EADDRINUSE",
    });
    const { started, exit } = await boot({
      server: fakeServer({ listenError: error }),
    });
    expect(started).toBe(false);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("keeps starting when a non-critical task or a warm-up task fails", async () => {
    mockFailures.onboarded = "settings table busy";
    mockFailures.telemetry = "telemetry endpoint unreachable";
    const { started, exit, logger } = await boot();
    expect(started).toBe(true);
    expect(exit).not.toHaveBeenCalled();
    const errors = logger.error.mock.calls.flat().join(" ");
    expect(errors).toMatch(/onboarding marker failed and was skipped/);
    expect(errors).toMatch(/telemetry failed and was skipped/);
  });

  it("does not listen when a stop signal arrives during startup", async () => {
    const processRef = new EventEmitter();
    upgradeLegacyApiKeys.mockImplementationOnce(async () => {
      mockOrder.push("legacy keys");
      processRef.emit("SIGTERM");
    });
    const server = fakeServer();
    const exit = jest.fn();
    const { started } = await bootServer({}, server, {
      lease: fakeLease(),
      worker: fakeWorker(),
      exit,
      logger: quietLogger(),
      processRef,
      sleep: async () => {},
    });
    await flush();
    expect(started).toBe(false);
    expect(server.listen).not.toHaveBeenCalled();
    expect(mockOrder).not.toContain("worker start");
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("stops without waiting for the indexing attempt and exits 75 when the lease is lost", async () => {
    const { lease, exit } = await boot();
    mockOrder.length = 0;
    lease.onLost({ reason: "taken over" });
    await flush();
    expect(mockOrder).toContain("worker stop 0");
    expect(mockOrder).not.toContain("lease release");
    expect(exit).toHaveBeenCalledWith(75);
    expect((await evaluateReadiness()).ready).toBe(false);
  });
});

describe("runBootTasks", () => {
  it("retries a task up to its attempts and reports the task's exit code", async () => {
    const run = jest.fn().mockRejectedValue(new Error("config missing"));
    const sleep = jest.fn(async () => {});
    const error = await runBootTasks(
      [{ name: "secrets", attempts: 2, exitCode: 78, run }],
      { logger: quietLogger(), sleep }
    ).catch((e) => e);
    expect(error).toBeInstanceOf(BootTaskError);
    expect(error.exitCode).toBe(78);
    expect(error.task).toBe("secrets");
    expect(run).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("stops before the next task when shouldStop turns true", async () => {
    const second = jest.fn();
    let stop = false;
    const outcome = await runBootTasks(
      [
        { name: "first", run: () => (stop = true) },
        { name: "second", run: second },
      ],
      { logger: quietLogger(), shouldStop: () => stop }
    );
    expect(outcome).toEqual({
      completed: ["first"],
      skipped: [],
      aborted: true,
    });
    expect(second).not.toHaveBeenCalled();
  });
});

describe("boot readiness probes", () => {
  async function ready() {
    const res = { status: jest.fn(() => res), json: jest.fn() };
    await readinessHandler({}, res);
    return { status: res.status.mock.calls[0][0], body: res.json.mock.calls[0][0] };
  }

  it("returns 503 while the lease is not held or startup has not completed", async () => {
    let held = false;
    let completed = false;
    const unregister = registerBootProbes({
      lease: { isHeld: () => held },
      isBootCompleted: () => completed,
      isShuttingDown: () => false,
    });
    try {
      expect(await ready()).toEqual({
        status: 503,
        body: { ready: false, checks: { lease: false, boot: false } },
      });
      held = true;
      expect((await ready()).status).toBe(503);
      completed = true;
      expect(await ready()).toEqual({
        status: 200,
        body: { ready: true, checks: { lease: true, boot: true } },
      });
      held = false;
      expect((await ready()).body.checks.lease).toBe(false);
    } finally {
      unregister();
    }
  });
});

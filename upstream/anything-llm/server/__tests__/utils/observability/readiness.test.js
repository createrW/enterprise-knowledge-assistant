/* eslint-env jest */
// U10（KTD8）：就绪检查由可注册的探针组成，任何一项失败、抛错或超时都返回 503；
// 响应只有布尔值；索引 worker 的心跳超过 3 个轮询周期即不就绪；ckb_ready 随检查结果变化。
jest.mock("../../../utils/prisma", () => ({ $queryRaw: jest.fn() }));
jest.mock("../../../utils/helpers", () => ({ getVectorDbClass: jest.fn() }));

const express = require("express");
const prisma = require("../../../utils/prisma");
const { getVectorDbClass } = require("../../../utils/helpers");
const {
  registerProbe,
  evaluateReadiness,
  readinessHandler,
  registerDefaultProbes,
} = require("../../../utils/observability/readiness");
const { registry } = require("../../../utils/observability/metrics");
const { DocumentIndexWorker } = require("../../../utils/DocumentIndexWorker");

async function ready() {
  const app = express();
  app.get("/api/ready", readinessHandler);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const res = await fetch(
      `http://127.0.0.1:${server.address().port}/api/ready`
    );
    return { status: res.status, body: await res.json() };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function readyGauge() {
  const { values } = await registry.getSingleMetric("ckb_ready").get();
  return values[0]?.value;
}

describe("readiness probes", () => {
  let worker;
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.$queryRaw.mockResolvedValue([{ 1: 1 }]);
    getVectorDbClass.mockReturnValue({
      heartbeat: jest.fn(async () => ({ heartbeat: 1 })),
    });
    worker = new DocumentIndexWorker({ pollIntervalMs: 1_000 });
    jest.spyOn(DocumentIndexWorker, "instance").mockReturnValue(worker);
    Object.assign(worker, {
      running: true,
      loopSettled: false,
      lastHeartbeatAt: Date.now(),
    });
    registerDefaultProbes();
  });
  afterEach(() => jest.restoreAllMocks());

  it("is ready with 200 and only booleans when the database, vector store and worker are fine", async () => {
    const { status, body } = await ready();
    expect(status).toBe(200);
    expect(body).toEqual({
      ready: true,
      checks: { database: true, vectorDb: true, indexWorker: true },
    });
    expect(await readyGauge()).toBe(1);
  });

  it("returns 503 when the database cannot be queried, without exposing the error", async () => {
    prisma.$queryRaw.mockRejectedValue(
      new Error("SQLITE_CANTOPEN: /app/server/storage/anythingllm.db")
    );
    const { status, body } = await ready();
    expect(status).toBe(503);
    expect(body.checks.database).toBe(false);
    expect(JSON.stringify(body)).not.toMatch(/SQLITE|storage/);
    expect(await readyGauge()).toBe(0);
  });

  it("returns 503 when the worker's heartbeat is older than 3 polling cycles", async () => {
    worker.lastHeartbeatAt = Date.now() - 3_500;
    expect((await ready()).body.checks.indexWorker).toBe(false);
    worker.lastHeartbeatAt = Date.now() - 2_000;
    expect((await ready()).body.checks.indexWorker).toBe(true);
    // 循环已经退出时，即使最近有过心跳也不就绪
    worker.loopSettled = true;
    expect((await ready()).status).toBe(503);
  });

  it("returns 503 when a registered probe fails, throws or hangs past its timeout", async () => {
    const unregister = registerProbe("stub", () => false);
    try {
      expect((await ready()).status).toBe(503);
      registerProbe("stub", () => {
        throw new Error("no");
      });
      expect((await evaluateReadiness()).checks.stub).toBe(false);
      registerProbe("stub", () => new Promise(() => {}));
      const started = Date.now();
      expect((await evaluateReadiness({ timeoutMs: 50 })).checks.stub).toBe(
        false
      );
      expect(Date.now() - started).toBeLessThan(1_000);
      registerProbe("stub", () => true);
      expect((await ready()).status).toBe(200);
    } finally {
      unregister();
    }
  });

  it("runs concurrent checks once", async () => {
    await Promise.all([
      evaluateReadiness(),
      evaluateReadiness(),
      evaluateReadiness(),
    ]);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });
});

describe("index worker heartbeat", () => {
  afterEach(() => jest.useRealTimers());

  it("keeps beating from its own timer while a long attempt is running", async () => {
    jest.useFakeTimers();
    const worker = new DocumentIndexWorker({ pollIntervalMs: 1_000 });
    const { DocumentIndexJob } = require("../../../models/documentIndexJob");
    jest
      .spyOn(DocumentIndexJob, "requeueInterrupted")
      .mockResolvedValue({ requeued: 0, failed: 0 });
    jest.spyOn(DocumentIndexJob, "cleanupTerminal").mockResolvedValue(0);
    // 第一次认领拿到一个永远不结束的尝试，模拟长时间的入库
    jest
      .spyOn(DocumentIndexJob, "claimNext")
      .mockResolvedValueOnce({
        id: 1,
        operation: "embed",
        attempts: 1,
        workspaceId: 1,
      })
      .mockResolvedValue(null);
    jest.spyOn(worker, "runJob").mockReturnValue(new Promise(() => {}));

    await worker.start();
    const started = Date.now();
    for (let i = 0; i < 30; i += 1) {
      await jest.advanceTimersByTimeAsync(1_000);
      expect(worker.isAlive()).toBe(true);
    }
    expect(Date.now() - started).toBeGreaterThanOrEqual(30_000);
    expect(worker.runJob).toHaveBeenCalledTimes(1);
    worker.running = false;
    clearInterval(worker.heartbeatTimer);
    clearInterval(worker.cleanupTimer);
    jest.restoreAllMocks();
  });
});

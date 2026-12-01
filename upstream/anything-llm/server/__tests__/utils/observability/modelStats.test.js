/* eslint-env jest */
jest.mock("../../../models/systemSettings", () => ({
  SystemSettings: {
    get: jest.fn(),
    isMultiUserMode: jest.fn(),
  },
}));
jest.mock("../../../models/user", () => ({
  User: { get: jest.fn() },
}));

const os = require("os");
const client = require("prom-client");

process.env.STORAGE_DIR = process.env.STORAGE_DIR || os.tmpdir();

const {
  histogramQuantile,
  collectModelStats,
} = require("../../../utils/observability/modelStats");
const { adminEndpoints } = require("../../../endpoints/admin");

describe("histogramQuantile", () => {
  it("returns null for empty or zero-count buckets and invalid quantiles", () => {
    expect(histogramQuantile([], 0.5)).toBeNull();
    expect(
      histogramQuantile(
        [
          { le: 0.1, count: 0 },
          { le: "+Inf", count: 0 },
        ],
        0.95
      )
    ).toBeNull();
    expect(histogramQuantile([{ le: "+Inf", count: 5 }], 0.5)).toBeNull();
    expect(histogramQuantile([{ le: 0.5, count: 5 }], -0.1)).toBeNull();
    expect(histogramQuantile([{ le: 0.5, count: 5 }], 1.2)).toBeNull();
  });

  it("linearly interpolates quantiles inside buckets and handles unsorted input", () => {
    const buckets = [
      { le: 1.0, count: 10 },
      { le: 0.1, count: 2 },
      { le: 0.5, count: 6 },
      { le: "+Inf", count: 10 },
    ];
    // rank=5 falls in (0.1, 0.5] from count 2 to 6 -> 0.1 + 0.4 * (3/4) = 0.4
    expect(histogramQuantile(buckets, 0.5)).toBeCloseTo(0.4, 6);
    // rank=9.5 falls in (0.5, 1.0] from count 6 to 10 -> 0.5 + 0.5 * (3.5/4) = 0.9375
    expect(histogramQuantile(buckets, 0.95)).toBeCloseTo(0.9375, 6);
  });

  it("returns previous finite bound when quantile falls in +Inf or flat bucket", () => {
    const infBuckets = [
      { le: 0.2, count: 3 },
      { le: 1.0, count: 5 },
      { le: "+Inf", count: 10 },
    ];
    expect(histogramQuantile(infBuckets, 0.95)).toBe(1.0);

    const flatBuckets = [
      { le: 0.2, count: 4 },
      { le: 0.5, count: 4 },
      { le: 1.0, count: 8 },
      { le: "+Inf", count: 8 },
    ];
    // rank=4 hits le=0.2 exactly (0 + 0.2*(4/4) = 0.2); rank=4.1 hits le=1.0 prev=0.5
    expect(histogramQuantile(flatBuckets, 0.5)).toBeCloseTo(0.2, 6);
    expect(histogramQuantile(flatBuckets, 0.5125)).toBeCloseTo(0.5125, 6);
  });
});

describe("collectModelStats", () => {
  it("returns empty models array when registry has no LLM metrics", async () => {
    const emptyRegistry = new client.Registry();
    const res = await collectModelStats(emptyRegistry, {});
    expect(res.since).toBe("process_start");
    expect(typeof res.generatedAt).toBe("string");
    expect(res.models).toEqual([]);
  });

  it("aggregates counters, quantiles, errorRate and provider labels per model", async () => {
    const reg = new client.Registry();
    const reqs = new client.Counter({
      name: "ckb_llm_requests_total",
      help: "req",
      labelNames: ["provider", "model", "outcome"],
      registers: [reg],
    });
    const dur = new client.Histogram({
      name: "ckb_llm_request_duration_seconds",
      help: "dur",
      labelNames: ["provider", "model"],
      buckets: [0.5, 1, 2],
      registers: [reg],
    });
    const ttft = new client.Histogram({
      name: "ckb_llm_ttft_seconds",
      help: "ttft",
      labelNames: ["provider", "model"],
      buckets: [0.1, 0.3, 0.6],
      registers: [reg],
    });
    const tokens = new client.Counter({
      name: "ckb_llm_tokens_total",
      help: "tok",
      labelNames: ["provider", "model", "direction"],
      registers: [reg],
    });

    reqs.inc({ provider: "anthropic", model: "claude-sonnet-4-6", outcome: "success" }, 3);
    reqs.inc({ provider: "anthropic", model: "claude-sonnet-4-6", outcome: "timeout" }, 1);
    dur.observe({ provider: "anthropic", model: "claude-sonnet-4-6" }, 0.4);
    dur.observe({ provider: "anthropic", model: "claude-sonnet-4-6" }, 0.8);
    ttft.observe({ provider: "anthropic", model: "claude-sonnet-4-6" }, 0.25);
    tokens.inc({ provider: "anthropic", model: "claude-sonnet-4-6", direction: "input" }, 120);
    tokens.inc({ provider: "anthropic", model: "claude-sonnet-4-6", direction: "output" }, 45);

    reqs.inc({ provider: "generic-openai", model: "ckb-alpha", outcome: "success" }, 2);

    const out = await collectModelStats(reg, {
      CKB_MODEL_LABELS: JSON.stringify({
        anthropic: "Claude Official",
        "generic-openai": "Self-Hosted Alpha",
      }),
    });

    expect(out.models).toHaveLength(2);
    expect(out.models[0]).toMatchObject({
      provider: "anthropic",
      label: "Claude Official",
      model: "claude-sonnet-4-6",
      requests: { success: 3, error: 0, timeout: 1, aborted: 0, total: 4 },
      errorRate: 0.25,
      tokens: { input: 120, output: 45 },
    });
    expect(out.models[0].latencyMs.count).toBe(2);
    expect(out.models[0].latencyMs.p50).toBeCloseTo(500, 1);
    expect(out.models[0].ttftMs.count).toBe(1);
    expect(out.models[0].ttftMs.p95).toBeGreaterThan(100);
    expect(out.models[1]).toMatchObject({
      provider: "generic-openai",
      label: "Self-Hosted Alpha",
      model: "ckb-alpha",
      errorRate: 0,
      ttftMs: { p50: null, p95: null, p99: null, count: 0 },
    });
  });
});

describe("GET /admin/model-stats authorization and handler", () => {
  function captureRoute() {
    const routes = [];
    const fakeApp = {
      get: (path, ...rest) => routes.push({ method: "GET", path, rest }),
      post: (path, ...rest) => routes.push({ method: "POST", path, rest }),
      delete: (path, ...rest) => routes.push({ method: "DELETE", path, rest }),
    };
    adminEndpoints(fakeApp);
    const hit = routes.find((r) => r.method === "GET" && r.path === "/admin/model-stats");
    expect(hit).toBeDefined();
    const middlewares = Array.isArray(hit.rest[0]) ? hit.rest[0] : hit.rest.slice(0, -1);
    const handler = hit.rest[hit.rest.length - 1];
    return { middlewares, handler };
  }

  function makeRes(locals = {}) {
    const res = {
      locals,
      statusCode: null,
      body: null,
      ended: false,
      status(code) {
        this.statusCode = code;
        return this;
      },
      sendStatus(code) {
        this.statusCode = code;
        this.ended = true;
        return this;
      },
      json(data) {
        this.body = data;
        this.ended = true;
        return this;
      },
      end() {
        this.ended = true;
        return this;
      },
    };
    return res;
  }

  it("allows admin in multi-user mode and rejects non-admin users", async () => {
    const { SystemSettings } = require("../../../models/systemSettings");
    SystemSettings.isMultiUserMode.mockResolvedValue(true);
    const { middlewares, handler } = captureRoute();
    const roleMw = middlewares[middlewares.length - 1];

    // 普通用户被拒绝（401）
    const denyRes = makeRes({ multiUserMode: true, user: { id: 2, role: "default" } });
    const nextDenied = jest.fn();
    await roleMw({}, denyRes, nextDenied);
    expect(nextDenied).not.toHaveBeenCalled();
    expect(denyRes.statusCode).toBe(401);

    // 管理员放行并调用 handler 返回 200
    const adminRes = makeRes({ multiUserMode: true, user: { id: 1, role: "admin" } });
    const nextAdmin = jest.fn();
    await roleMw({}, adminRes, nextAdmin);
    expect(nextAdmin).toHaveBeenCalledTimes(1);

    await handler({}, adminRes);
    expect(adminRes.statusCode).toBe(200);
    expect(adminRes.body).toHaveProperty("since", "process_start");
    expect(Array.isArray(adminRes.body.models)).toBe(true);
  });
});

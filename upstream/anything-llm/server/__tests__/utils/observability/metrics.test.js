/* eslint-env jest */
// U10（KTD6）：指标目录中的序列、标签规整、抓取端点的令牌校验、索引积压、
// 对话路径的模型调用计数（成功、超时、中止、流式出错与客户端断开）、认证失败与越权拒绝。
jest.mock("../../../utils/prisma", () => ({
  document_index_jobs: {
    groupBy: jest.fn(),
    findFirst: jest.fn(),
  },
}));

const { EventEmitter } = require("events");
const prisma = require("../../../utils/prisma");
const metrics = require("../../../utils/observability/metrics");
const {
  instrumentChatConnector,
  classifyLlmError,
} = require("../../../utils/observability/llmCalls");
const { DocumentIndexJob } = require("../../../models/documentIndexJob");
const { logApiAuthRejection } = require("../../../utils/security/auditActor");
const { installProcessGuards } = require("../../../utils/boot/processGuards");

const { registry } = metrics;

/** 某个序列的当前值（计数器或仪表），按标签匹配；直方图取 _count。 */
async function sample(name, labels = {}, suffix = "") {
  const { values } = await registry.getSingleMetric(name).get();
  const match = values.find(
    (v) =>
      (!suffix || v.metricName === `${name}${suffix}`) &&
      Object.entries(labels).every(([key, value]) => v.labels[key] === value)
  );
  return match?.value ?? 0;
}

describe("labels", () => {
  it("strips control characters, truncates long values and falls back when empty", () => {
    expect(metrics.label("gpt\n4\u0000o")).toBe("gpt4o");
    expect(metrics.label("x".repeat(100))).toHaveLength(64);
    expect(metrics.label("")).toBe("unknown");
    expect(metrics.label(null, "unmatched")).toBe("unmatched");
  });

  it("maps status codes to classes", () => {
    expect(metrics.statusClass(204)).toBe("2xx");
    expect(metrics.statusClass(404)).toBe("4xx");
    expect(metrics.statusClass(503)).toBe("5xx");
    expect(metrics.statusClass(undefined)).toBe("unknown");
  });
});

describe("HTTP, authorization and authentication series", () => {
  it("counts requests by route template and status class with a latency sample", async () => {
    const labels = { method: "POST", route: "/api/workspace/:slug/chat" };
    const before = await sample("ckb_http_requests_total", {
      ...labels,
      status_class: "2xx",
    });
    const histBefore = await sample(
      "ckb_http_request_duration_seconds",
      labels,
      "_count"
    );
    metrics.recordHttpRequest({
      ...labels,
      status: 200,
      durationSeconds: 0.12,
    });
    expect(
      await sample("ckb_http_requests_total", {
        ...labels,
        status_class: "2xx",
      })
    ).toBe(before + 1);
    expect(
      await sample("ckb_http_request_duration_seconds", labels, "_count")
    ).toBe(histBefore + 1);
  });

  it("counts rejected API keys as authentication failures and admin_required as an authorization denial", async () => {
    const unknown = await sample("ckb_auth_failures_total", {
      kind: "api_key",
      reason: "unknown_key",
    });
    const admin = await sample("ckb_authz_denials_total", {
      surface: "v1",
      reason: "admin_required",
    });
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      logApiAuthRejection("unknown_key", {
        method: "GET",
        originalUrl: "/api/v1/auth",
      });
      logApiAuthRejection(
        "admin_required",
        { method: "POST", originalUrl: "/api/v1/admin/x" },
        { userId: 42 }
      );
    } finally {
      warn.mockRestore();
    }
    expect(
      await sample("ckb_auth_failures_total", {
        kind: "api_key",
        reason: "unknown_key",
      })
    ).toBe(unknown + 1);
    expect(
      await sample("ckb_authz_denials_total", {
        surface: "v1",
        reason: "admin_required",
      })
    ).toBe(admin + 1);
    // 标签只有入口与原因，不含用户标识
    const { values } = await registry
      .getSingleMetric("ckb_authz_denials_total")
      .get();
    for (const v of values)
      expect(Object.keys(v.labels).sort()).toEqual(["reason", "surface"]);
  });

  it("counts unhandled rejections caught by the process guards", async () => {
    const before = await sample("ckb_unhandled_errors_total", {
      kind: "rejection",
    });
    const processRef = new EventEmitter();
    installProcessGuards({ processRef, logger: { error: jest.fn() } });
    processRef.emit("unhandledRejection", new Error("boom"));
    expect(
      await sample("ckb_unhandled_errors_total", { kind: "rejection" })
    ).toBe(before + 1);
  });
});

describe("index job backlog", () => {
  beforeEach(() => jest.clearAllMocks());

  it("reports queued jobs per status and how long the oldest runnable job has waited", async () => {
    prisma.document_index_jobs.groupBy.mockResolvedValue([
      { status: "queued", _count: { _all: 3 } },
      { status: "processing", _count: { _all: 1 } },
    ]);
    prisma.document_index_jobs.findFirst.mockResolvedValue({
      nextRunAt: new Date(Date.now() - 5_000),
    });
    metrics.setIndexJobSource(() => DocumentIndexJob.queueStats());

    expect(await sample("ckb_index_jobs", { status: "queued" })).toBe(3);
    expect(await sample("ckb_index_jobs", { status: "processing" })).toBe(1);
    expect(await sample("ckb_index_jobs", { status: "failed" })).toBe(0);
    const oldest = await sample("ckb_index_job_oldest_queued_seconds");
    expect(oldest).toBeGreaterThan(4);
    expect(oldest).toBeLessThan(60);
    // 只看已到执行时间的排队任务：退避中的重试不算积压
    expect(prisma.document_index_jobs.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "queued",
          nextRunAt: expect.any(Object),
        }),
        orderBy: { nextRunAt: "asc" },
      })
    );
  });

  it("reports 0 seconds when nothing is waiting", async () => {
    prisma.document_index_jobs.groupBy.mockResolvedValue([]);
    prisma.document_index_jobs.findFirst.mockResolvedValue(null);
    metrics.setIndexJobSource(() => DocumentIndexJob.queueStats());
    expect(await sample("ckb_index_job_oldest_queued_seconds")).toBe(0);
    expect(await sample("ckb_index_jobs", { status: "queued" })).toBe(0);
  });
});

describe("model calls on the chat paths", () => {
  const labels = { provider: "generic-openai", model: "ckb-alpha" };
  const count = (outcome) =>
    sample("ckb_llm_requests_total", { ...labels, outcome });

  it("counts a successful call with its latency and tokens", async () => {
    const success = await count("success");
    const latency = await sample(
      "ckb_llm_request_duration_seconds",
      labels,
      "_count"
    );
    const input = await sample("ckb_llm_tokens_total", {
      ...labels,
      direction: "input",
    });
    const connector = instrumentChatConnector(
      {
        model: "ckb-alpha",
        getChatCompletion: async () => ({
          textResponse: "ok",
          metrics: { prompt_tokens: 12, completion_tokens: 5 },
        }),
      },
      labels
    );
    await connector.getChatCompletion([]);
    expect(await count("success")).toBe(success + 1);
    expect(
      await sample("ckb_llm_request_duration_seconds", labels, "_count")
    ).toBe(latency + 1);
    expect(
      await sample("ckb_llm_tokens_total", { ...labels, direction: "input" })
    ).toBe(input + 12);
  });

  it("classifies a timeout and an abort and rethrows the original error", async () => {
    const timeouts = await count("timeout");
    const aborted = await count("aborted");
    const timeoutError = Object.assign(new Error("Request timed out."), {
      name: "APIConnectionTimeoutError",
    });
    const abortError = Object.assign(new Error("Request was aborted."), {
      name: "APIUserAbortError",
    });
    for (const error of [timeoutError, abortError]) {
      const connector = instrumentChatConnector(
        { getChatCompletion: async () => Promise.reject(error) },
        labels
      );
      await expect(connector.getChatCompletion([])).rejects.toBe(error);
    }
    expect(await count("timeout")).toBe(timeouts + 1);
    expect(await count("aborted")).toBe(aborted + 1);
    expect(classifyLlmError(new Error("socket hang up"))).toBe("error");
  });

  /** 像上游的 handleDefaultStreamResponseV2：出错或客户端断开时写 abort 帧后正常返回。 */
  function streamingConnector(chunks, { failAfter = null } = {}) {
    return instrumentChatConnector(
      {
        streamGetChatCompletion: async () => ({
          metrics: { prompt_tokens: 3, completion_tokens: 0 },
          async *[Symbol.asyncIterator]() {
            for (const [index, chunk] of chunks.entries()) {
              if (failAfter !== null && index === failAfter)
                throw new Error("upstream stream broke");
              yield chunk;
            }
          },
        }),
        handleStream: async (response, stream) => {
          let text = "";
          try {
            for await (const chunk of stream) {
              text += chunk;
              if (response.closeAfterFirst) response.emit("close");
            }
          } catch {
            return text;
          }
          stream.metrics.completion_tokens = text.length;
          return text;
        },
      },
      labels
    );
  }

  it("judges a streamed call by how the stream ended, not by handleStream returning", async () => {
    const success = await count("success");
    const errors = await count("error");
    const aborted = await count("aborted");

    const ok = streamingConnector(["a", "b"]);
    await ok.handleStream(
      new EventEmitter(),
      await ok.streamGetChatCompletion([])
    );
    expect(await count("success")).toBe(success + 1);

    const broken = streamingConnector(["a", "b", "c"], { failAfter: 1 });
    await broken.handleStream(
      new EventEmitter(),
      await broken.streamGetChatCompletion([])
    );
    expect(await count("error")).toBe(errors + 1);

    const left = streamingConnector(["a", "b"]);
    const response = Object.assign(new EventEmitter(), {
      closeAfterFirst: true,
    });
    await left.handleStream(response, await left.streamGetChatCompletion([]));
    expect(await count("aborted")).toBe(aborted + 1);
  });

  it("wraps a connector only once", async () => {
    const success = await count("success");
    const connector = {
      getChatCompletion: async () => ({ metrics: {} }),
    };
    instrumentChatConnector(connector, labels);
    instrumentChatConnector(connector, labels);
    await connector.getChatCompletion([]);
    expect(await count("success")).toBe(success + 1);
  });

  it("records ckb_llm_ttft_seconds once for asyncIterator and EventEmitter streams, but never for sync calls", async () => {
    const syncBefore = await sample("ckb_llm_ttft_seconds", labels, "_count");
    const syncConn = instrumentChatConnector(
      { getChatCompletion: async () => ({ textResponse: "ok", metrics: {} }) },
      labels
    );
    await syncConn.getChatCompletion([]);
    expect(await sample("ckb_llm_ttft_seconds", labels, "_count")).toBe(
      syncBefore
    );

    // 1) asyncIterator 流（OpenAI / generic-openai / litellm）
    const iterConn = streamingConnector(["hello", " world"]);
    await iterConn.handleStream(
      new EventEmitter(),
      await iterConn.streamGetChatCompletion([])
    );
    expect(await sample("ckb_llm_ttft_seconds", labels, "_count")).toBe(
      syncBefore + 1
    );

    // 2) EventEmitter streamEvent 流（Anthropic MessageStream）
    const claudeLabels = {
      provider: "anthropic",
      model: "claude-sonnet-4-6",
    };
    const claudeBefore = await sample(
      "ckb_llm_ttft_seconds",
      claudeLabels,
      "_count"
    );
    const eeConn = instrumentChatConnector(
      {
        streamGetChatCompletion: async () =>
          Object.assign(new EventEmitter(), { metrics: {} }),
        handleStream: async (_response, stream) => {
          stream.emit("streamEvent", { type: "message_start" });
          stream.emit("streamEvent", {
            type: "content_block_delta",
            delta: { type: "text_delta", text: "hi" },
          });
          stream.emit("streamEvent", {
            type: "content_block_delta",
            delta: { type: "text_delta", text: "!" },
          });
          stream.emit("streamEvent", { type: "message_stop" });
          return "hi!";
        },
      },
      claudeLabels
    );
    await eeConn.handleStream(
      new EventEmitter(),
      await eeConn.streamGetChatCompletion([])
    );
    expect(await sample("ckb_llm_ttft_seconds", claudeLabels, "_count")).toBe(
      claudeBefore + 1
    );
  });
});

describe("metrics endpoint", () => {
  async function serve(token) {
    const server = metrics.startMetricsServer({
      port: 0,
      token,
      host: "127.0.0.1",
    });
    await new Promise((resolve) => server.once("listening", resolve));
    return { server, base: `http://127.0.0.1:${server.address().port}` };
  }

  it("requires the Bearer token when one is configured", async () => {
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    const { server, base } = await serve("metrics-secret-value");
    try {
      expect((await fetch(`${base}/metrics`)).status).toBe(401);
      expect(
        (
          await fetch(`${base}/metrics`, {
            headers: { authorization: "Bearer wrong" },
          })
        ).status
      ).toBe(401);
      const ok = await fetch(`${base}/metrics`, {
        headers: { authorization: "Bearer metrics-secret-value" },
      });
      expect(ok.status).toBe(200);
      const body = await ok.text();
      expect(body).toMatch(/^# HELP ckb_http_requests_total /m);
      expect(body).toMatch(/^process_cpu_user_seconds_total /m);
      expect((await fetch(`${base}/other`)).status).toBe(404);
      expect((await fetch(`${base}/metrics`, { method: "POST" })).status).toBe(
        404
      );
    } finally {
      server.close();
      log.mockRestore();
    }
  });

  it("is open inside the private network when no token is configured, and can be turned off", async () => {
    const log = jest.spyOn(console, "log").mockImplementation(() => {});
    const { server, base } = await serve(null);
    try {
      expect((await fetch(`${base}/metrics`)).status).toBe(200);
    } finally {
      server.close();
      log.mockRestore();
    }
    expect(metrics.startMetricsServer({ port: "off" })).toBeNull();
  });
});

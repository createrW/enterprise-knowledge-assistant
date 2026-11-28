/* eslint-env jest */
// U10（KTD7）：未设置导出端点时不创建 SDK；设置后一次请求产生 HTTP 根 span 与检索、模型调用
// 两个子 span，父子关系正确；入站 traceparent 被沿用；请求上下文带上追踪 ID（日志据此输出 trace_id）。
// 用 SDK 自带的内存导出器代替 OTLP 导出。
const api = require("@opentelemetry/api");
const {
  InMemorySpanExporter,
  SimpleSpanProcessor,
} = require("@opentelemetry/sdk-trace-base");
const express = require("express");

afterAll(() => {
  api.trace.disable();
  api.context.disable();
  api.propagation.disable();
});

describe("without an exporter endpoint", () => {
  it("does not create the SDK and spans are no-ops", async () => {
    jest.isolateModules(() => {
      const tracing = require("../../../utils/observability/tracing");
      expect(tracing.initTracing({ env: {} })).toBeNull();
      expect(tracing.isTracingEnabled()).toBe(false);
      expect(tracing.startHttpSpan({ method: "GET", headers: {} })).toBeNull();
      expect(tracing.startSpan("x")).toBeNull();
    });
  });
});

describe("with an exporter", () => {
  const exporter = new InMemorySpanExporter();
  let tracing;
  let requestIdMiddleware;
  let currentContext;

  beforeAll(() => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    tracing = require("../../../utils/observability/tracing");
    tracing.initTracing({
      env: { OTEL_SERVICE_NAME: "ckb-test" },
      spanProcessors: [new SimpleSpanProcessor(exporter)],
    });
    ({
      requestIdMiddleware,
    } = require("../../../utils/observability/requestId"));
    ({
      currentContext,
    } = require("../../../utils/observability/requestContext"));
  });
  afterAll(async () => {
    await tracing.shutdownTracing();
    console.log.mockRestore();
  });
  beforeEach(() => exporter.reset());

  async function request(headers = {}) {
    const app = express();
    app.use(requestIdMiddleware);
    const router = express.Router();
    router.get("/chat/:slug", async (_req, res) => {
      const traceId = currentContext().traceId;
      await tracing.withSpan(
        "retrieval",
        { "ckb.retrieval.mode": "vector" },
        async () => {}
      );
      const llm = tracing.startSpan("llm.chat", {
        "gen_ai.request.model": "ckb-alpha",
      });
      await new Promise((resolve) => setTimeout(resolve, 5));
      tracing.endSpan(llm);
      res.json({ traceId });
    });
    app.use("/api", router);
    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    try {
      const res = await fetch(
        `http://127.0.0.1:${server.address().port}/api/chat/rd`,
        { headers }
      );
      const body = await res.json();
      await new Promise((resolve) => setImmediate(resolve));
      return body;
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  const parentId = (span) =>
    span.parentSpanContext?.spanId ?? span.parentSpanId;

  it("creates an HTTP root span with retrieval and model-call children", async () => {
    const { traceId } = await request();
    const spans = exporter.getFinishedSpans();
    const root = spans.find((s) => s.kind === api.SpanKind.SERVER);
    const retrieval = spans.find((s) => s.name === "retrieval");
    const llm = spans.find((s) => s.name === "llm.chat");
    expect(root && retrieval && llm).toBeTruthy();
    expect(root.name).toBe("HTTP GET /api/chat/:slug");
    expect(root.attributes["http.route"]).toBe("/api/chat/:slug");
    expect(root.attributes["http.response.status_code"]).toBe(200);
    expect(parentId(retrieval)).toBe(root.spanContext().spanId);
    expect(parentId(llm)).toBe(root.spanContext().spanId);
    expect(new Set(spans.map((s) => s.spanContext().traceId)).size).toBe(1);
    // 请求上下文（日志的 trace_id）与 span 是同一个追踪
    expect(traceId).toBe(root.spanContext().traceId);
    expect(root.resource.attributes["service.name"]).toBe("ckb-test");
  });

  it("continues an inbound W3C traceparent", async () => {
    const inboundTrace = "4bf92f3577b34da6a3ce929d0e0e4736";
    const inboundSpan = "00f067aa0ba902b7";
    const { traceId } = await request({
      traceparent: `00-${inboundTrace}-${inboundSpan}-01`,
    });
    const root = exporter
      .getFinishedSpans()
      .find((s) => s.kind === api.SpanKind.SERVER);
    expect(root.spanContext().traceId).toBe(inboundTrace);
    expect(parentId(root)).toBe(inboundSpan);
    expect(traceId).toBe(inboundTrace);
  });

  it("records a failure inside withSpan and rethrows it", async () => {
    await expect(
      tracing.withSpan("tool.call", {}, async () => {
        throw new Error("tool broke");
      })
    ).rejects.toThrow("tool broke");
    const span = exporter
      .getFinishedSpans()
      .find((s) => s.name === "tool.call");
    expect(span.status.code).toBe(api.SpanStatusCode.ERROR);
    expect(span.events.some((e) => e.name === "exception")).toBe(true);
  });
});

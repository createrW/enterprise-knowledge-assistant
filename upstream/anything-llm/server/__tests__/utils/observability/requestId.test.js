/* eslint-env jest */
// KTD5：每个请求由服务端生成关联 ID，写入响应头与上下文；调用方传入的 ID 只作为
// client_request_id，格式不合法时丢弃。上下文经过 body-parser 与 multer 之后仍可读，
// 并发请求互不串扰；错误响应带关联 ID；JSON 日志模式下每个 /api 请求写一条访问日志。
jest.mock("../../../utils/logger", () => {
  const actual = jest.requireActual("../../../utils/logger");
  return Object.assign(jest.fn(), actual, { logStructured: jest.fn() });
});

const express = require("express");
const bodyParser = require("body-parser");
const multer = require("multer");
const { logStructured } = require("../../../utils/logger");
const {
  requestIdMiddleware,
  clientRequestIdFrom,
  entryOf,
} = require("../../../utils/observability/requestId");
const {
  currentRequestId,
} = require("../../../utils/observability/requestContext");
const {
  asyncRoute,
  httpErrorHandler,
  HttpError,
} = require("../../../utils/http/asyncRoute");

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function buildApp() {
  const app = express();
  app.use(requestIdMiddleware);
  app.use(bodyParser.json());
  const router = express.Router();
  const echo = (_request, response) =>
    response.json({ seen: currentRequestId() });
  router.get("/ping", echo);
  router.post("/echo", echo);
  router.post(
    "/upload",
    multer({ storage: multer.memoryStorage() }).single("file"),
    echo
  );
  router.get(
    "/slow/:ms",
    asyncRoute(async (request, response) => {
      await new Promise((resolve) =>
        setTimeout(resolve, Number(request.params.ms))
      );
      response.json({ seen: currentRequestId() });
    })
  );
  router.get(
    "/boom",
    asyncRoute(async () => {
      throw new HttpError(422, "bad input");
    })
  );
  app.use("/api", router);
  app.use(httpErrorHandler);
  return app;
}

let server;
let base;
beforeAll(async () => {
  server = await new Promise((resolve) => {
    const s = buildApp().listen(0, "127.0.0.1", () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise((resolve) => server.close(resolve)));
afterEach(() => {
  delete process.env.LOG_FORMAT;
  logStructured.mockClear();
});

describe("request id middleware", () => {
  it("gives a request without an inbound id a fresh UUID in the header and the context", async () => {
    const res = await fetch(`${base}/api/echo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const id = res.headers.get("x-request-id");
    expect(id).toMatch(UUID);
    expect((await res.json()).seen).toBe(id);
    expect(res.headers.get("x-client-request-id")).toBeNull();
  });

  it("echoes a well-formed inbound id as X-Client-Request-Id but never uses it as the request id", async () => {
    const inbound = "gateway-req.123_ABC";
    const res = await fetch(`${base}/api/ping`, {
      headers: { "x-request-id": inbound },
    });
    expect(res.headers.get("x-client-request-id")).toBe(inbound);
    expect(res.headers.get("x-request-id")).toMatch(UUID);
    expect(res.headers.get("x-request-id")).not.toBe(inbound);
  });

  it("drops inbound ids that are too long, too short, or contain unsafe characters", async () => {
    for (const bad of [
      "abc\ndefghij",
      "line\r\nbreak-1",
      "short",
      "x".repeat(129),
      "has space 1234",
      "a, b-12345678",
      'quote"12345',
      ["gateway-req-1"],
      undefined,
    ])
      expect(clientRequestIdFrom(bad)).toBeNull();
    for (const good of ["abcdefgh", "a".repeat(128), "req.1_2-3"])
      expect(clientRequestIdFrom(good)).toBe(good);

    const res = await fetch(`${base}/api/ping`, {
      headers: { "x-request-id": "x".repeat(200) },
    });
    expect(res.headers.get("x-client-request-id")).toBeNull();
    expect(res.headers.get("x-request-id")).toMatch(UUID);
  });

  it("keeps concurrent requests apart", async () => {
    const delays = [40, 5, 25, 1, 15, 30, 10, 2, 35, 20];
    const responses = await Promise.all(
      delays.map((ms) => fetch(`${base}/api/slow/${ms}`))
    );
    const pairs = await Promise.all(
      responses.map(async (res) => [
        res.headers.get("x-request-id"),
        (await res.json()).seen,
      ])
    );
    for (const [header, seen] of pairs) expect(seen).toBe(header);
    expect(new Set(pairs.map(([header]) => header)).size).toBe(delays.length);
  });

  it("keeps the context after a multipart upload is parsed", async () => {
    const form = new FormData();
    form.append("file", new Blob(["y".repeat(200_000)]), "f.txt");
    const res = await fetch(`${base}/api/upload`, {
      method: "POST",
      body: form,
    });
    expect((await res.json()).seen).toBe(res.headers.get("x-request-id"));
  });

  it("puts the request id into error responses", async () => {
    const res = await fetch(`${base}/api/boom`);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      error: "bad input",
      requestId: res.headers.get("x-request-id"),
    });
  });

  it("derives the entry from the path", () => {
    expect(entryOf({ originalUrl: "/api/v1/workspaces?x=1" })).toBe("api");
    expect(entryOf({ originalUrl: "/api/v1" })).toBe("api");
    expect(entryOf({ originalUrl: "/api/embed/abc/stream-chat" })).toBe(
      "embed"
    );
    expect(entryOf({ originalUrl: "/api/agent-invocation/u/.websocket" })).toBe(
      "agent_ws"
    );
    expect(entryOf({ originalUrl: "/api/v10-lookalike" })).toBe("web");
    expect(entryOf({ url: "/api/system" })).toBe("web");
  });
});

describe("access log", () => {
  it("writes one line per /api request with the route template, status and duration in JSON mode", async () => {
    process.env.LOG_FORMAT = "json";
    const res = await fetch(`${base}/api/slow/3`);
    await res.json();
    await new Promise((resolve) => setImmediate(resolve));
    expect(logStructured).toHaveBeenCalledTimes(1);
    const [level, message, fields, context] = logStructured.mock.calls[0];
    expect([level, message]).toEqual(["info", "http_request"]);
    expect(fields).toMatchObject({
      method: "GET",
      route: "/api/slow/:ms",
      status: 200,
      entry: "web",
      user_id: null,
      aborted: false,
    });
    expect(Number.isInteger(fields.duration_ms)).toBe(true);
    expect(context.requestId).toBe(res.headers.get("x-request-id"));
    expect(JSON.stringify(fields)).not.toContain("/slow/3");
  });

  it("logs failed requests with their status and skips the liveness probe", async () => {
    process.env.LOG_FORMAT = "json";
    await (await fetch(`${base}/api/boom`)).json();
    await (await fetch(`${base}/api/ping`)).json();
    await new Promise((resolve) => setImmediate(resolve));
    expect(logStructured).toHaveBeenCalledTimes(1);
    expect(logStructured.mock.calls[0][2]).toMatchObject({
      route: "/api/boom",
      status: 422,
    });
  });

  it("writes no access log outside of JSON mode", async () => {
    await (await fetch(`${base}/api/slow/1`)).json();
    await new Promise((resolve) => setImmediate(resolve));
    expect(logStructured).not.toHaveBeenCalled();
  });
});

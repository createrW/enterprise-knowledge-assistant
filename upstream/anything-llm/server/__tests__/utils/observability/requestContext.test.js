/* eslint-env jest */
// KTD5：请求上下文在并发的异步调用链中各自独立；关联 ID 不可修改；
// 事件发射器绑定后，监听器读到绑定时的上下文（流事件由连接层触发，不绑定就读不到）。
const { EventEmitter } = require("events");
const {
  createRequestContext,
  currentContext,
  currentRequestId,
  runWithContext,
  annotateContext,
  bindEmitterToContext,
} = require("../../../utils/observability/requestContext");

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe("request context", () => {
  it("is empty outside of a request", () => {
    expect(currentContext()).toBeNull();
    expect(currentRequestId()).toBeNull();
  });

  it("creates a UUID request id and keeps the caller supplied id separately", () => {
    const context = createRequestContext({
      entry: "api",
      clientRequestId: "gateway-123",
    });
    expect(context.requestId).toMatch(UUID);
    expect(context).toMatchObject({
      entry: "api",
      clientRequestId: "gateway-123",
      traceId: null,
      userId: null,
      keyPrefix: null,
    });
    expect(createRequestContext().requestId).not.toBe(context.requestId);
    expect(createRequestContext().entry).toBe("internal");
  });

  it("keeps concurrent requests apart across timers, promises and awaits", async () => {
    const mismatches = [];
    const handle = (context, delays) =>
      runWithContext(context, async () => {
        for (const ms of delays) {
          await sleep(ms);
          if (currentRequestId() !== context.requestId)
            mismatches.push(context.requestId);
          await Promise.resolve();
          await new Promise((resolve) => setImmediate(resolve));
          if (currentRequestId() !== context.requestId)
            mismatches.push(context.requestId);
        }
        return currentRequestId();
      });
    const a = createRequestContext();
    const b = createRequestContext();
    const c = createRequestContext();
    const results = await Promise.all([
      handle(a, [15, 1, 10]),
      handle(b, [1, 12, 2]),
      handle(c, [5, 5, 5]),
    ]);
    expect(results).toEqual([a.requestId, b.requestId, c.requestId]);
    expect(mismatches).toEqual([]);
    expect(currentRequestId()).toBeNull();
  });

  it("annotates only the known fields and never the request id", () => {
    const context = createRequestContext();
    const { requestId } = context;
    runWithContext(context, () =>
      annotateContext({
        userId: 7,
        keyPrefix: "ab12cd",
        requestId: "forged",
        clientRequestId: "forged-too",
        other: 1,
      })
    );
    expect(context).toMatchObject({
      requestId,
      clientRequestId: null,
      userId: 7,
      keyPrefix: "ab12cd",
    });
    expect(context).not.toHaveProperty("other");
    // 不在请求中时什么也不做
    expect(() => annotateContext({ userId: 1 })).not.toThrow();
  });

  it("an unbound emitter's listeners run in the emitter's context, not the request's", () => {
    const emitter = new EventEmitter();
    let observed = "unset";
    runWithContext(createRequestContext(), () =>
      emitter.on("data", () => {
        observed = currentRequestId();
      })
    );
    emitter.emit("data");
    expect(observed).toBeNull();
  });

  it("runs listeners of a bound emitter in the context it was bound in", async () => {
    const emitter = new EventEmitter();
    const context = createRequestContext();
    let observed = "unset";
    emitter.on("data", () => {
      observed = currentRequestId();
    });
    runWithContext(context, () => bindEmitterToContext(emitter));
    await sleep(1);
    // 像 socket 一样在任何请求之外触发
    emitter.emit("data");
    expect(observed).toBe(context.requestId);

    // 重复绑定保持第一次的上下文
    runWithContext(createRequestContext(), () => bindEmitterToContext(emitter));
    emitter.emit("data");
    expect(observed).toBe(context.requestId);
    expect(bindEmitterToContext(null)).toBeNull();
  });
});

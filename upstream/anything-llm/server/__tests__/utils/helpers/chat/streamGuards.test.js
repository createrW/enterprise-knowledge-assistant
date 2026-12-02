/* eslint-env jest */
const { EventEmitter } = require("events");
const {
  startSseHeartbeat,
  createTtftGuard,
  classifyStreamError,
  sseHeartbeatIntervalMs,
  llmTtftTimeoutMs,
} = require("../../../../utils/helpers/chat/streamGuards");

describe("streamGuards", () => {
  it("parses env intervals with safe defaults and explicit disable support", () => {
    expect(sseHeartbeatIntervalMs({})).toBe(15_000);
    expect(sseHeartbeatIntervalMs({ SSE_HEARTBEAT_INTERVAL_MS: "5000" })).toBe(5000);
    expect(sseHeartbeatIntervalMs({ SSE_HEARTBEAT_INTERVAL_MS: "0" })).toBe(0);

    expect(llmTtftTimeoutMs({})).toBe(20_000);
    expect(llmTtftTimeoutMs({ LLM_TTFT_TIMEOUT_MS: "1200" })).toBe(1200);
    expect(llmTtftTimeoutMs({ LLM_TTFT_TIMEOUT_MS: "off" })).toBe(0);
  });

  it("writes : keepalive comment frames and cleans up on stop/close", async () => {
    const res = new EventEmitter();
    const writes = [];
    let flushes = 0;
    res.writableEnded = false;
    res.destroyed = false;
    res.write = (chunk) => writes.push(chunk);
    res.flush = () => {
      flushes += 1;
    };

    const stop = startSseHeartbeat(res, 25);
    await new Promise((r) => setTimeout(r, 90));
    stop();
    const countAfterStop = writes.length;
    expect(countAfterStop).toBeGreaterThanOrEqual(2);
    expect(writes.every((w) => w === ": keepalive\n\n")).toBe(true);
    expect(flushes).toBe(countAfterStop);

    await new Promise((r) => setTimeout(r, 50));
    expect(writes.length).toBe(countAfterStop);
  });

  it("triggers ttft_timeout before first token and aborts bound connector", async () => {
    const connector = {
      openai: {
        chat: {
          completions: {
            create: jest.fn(),
          },
        },
      },
    };
    const res = new EventEmitter();
    const guard = createTtftGuard({ response: res, connector, timeoutMs: 40 });
    const neverResolves = new Promise(() => {});

    await expect(guard.race(neverResolves)).rejects.toMatchObject({
      code: "ERR_TTFT_TIMEOUT",
      errorKind: "ttft_timeout",
    });
    expect(guard.isTimedOut()).toBe(true);
    expect(connector.abortSignal.aborted).toBe(true);
    expect(classifyStreamError(new Error("aborted"), guard).errorKind).toBe(
      "ttft_timeout"
    );
    guard.clear();
  });

  it("cancels TTFT timeout once the first token arrives", async () => {
    const res = new EventEmitter();
    const connector = {};
    const guard = createTtftGuard({ response: res, connector, timeoutMs: 50 });
    guard.markFirstToken();
    await new Promise((r) => setTimeout(r, 80));

    expect(guard.isTimedOut()).toBe(false);
    expect(guard.hasFirstToken()).toBe(true);
    expect(connector.abortSignal.aborted).toBe(false);
    expect(classifyStreamError(new Error("boom"), guard)).toEqual({
      errorKind: "upstream_error",
      message: "boom",
    });
  });
});

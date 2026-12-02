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
    jest.useFakeTimers();
    try {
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
      await jest.advanceTimersByTimeAsync(75);
      stop();
      const countAfterStop = writes.length;
      expect(countAfterStop).toBe(3);
      expect(writes.every((w) => w === ": keepalive\n\n")).toBe(true);
      expect(flushes).toBe(countAfterStop);

      await jest.advanceTimersByTimeAsync(100);
      expect(writes.length).toBe(countAfterStop);
    } finally {
      jest.useRealTimers();
    }
  });

  it("triggers ttft_timeout before first token and aborts bound connector", async () => {
    jest.useFakeTimers();
    try {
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

      const rejection = expect(guard.race(neverResolves)).rejects.toMatchObject({
        code: "ERR_TTFT_TIMEOUT",
        errorKind: "ttft_timeout",
      });
      await jest.advanceTimersByTimeAsync(45);
      await rejection;

      expect(guard.isTimedOut()).toBe(true);
      expect(connector.abortSignal.aborted).toBe(true);
      expect(classifyStreamError(new Error("aborted"), guard).errorKind).toBe(
        "ttft_timeout"
      );
      guard.clear();
    } finally {
      jest.useRealTimers();
    }
  });

  it("cancels TTFT timeout once the first token arrives", async () => {
    jest.useFakeTimers();
    try {
      const res = new EventEmitter();
      const connector = {};
      const guard = createTtftGuard({ response: res, connector, timeoutMs: 50 });
      guard.markFirstToken();
      await jest.advanceTimersByTimeAsync(80);

      expect(guard.isTimedOut()).toBe(false);
      expect(guard.hasFirstToken()).toBe(true);
      expect(connector.abortSignal.aborted).toBe(false);
      expect(classifyStreamError(new Error("boom"), guard)).toEqual({
        errorKind: "upstream_error",
        message: "boom",
      });
    } finally {
      jest.useRealTimers();
    }
  });
});

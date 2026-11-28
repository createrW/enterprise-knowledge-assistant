/* eslint-env jest */
const {
  withNamespaceLock,
} = require("../../../utils/DocumentIndexWorker/namespaceLock");

const tick = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("withNamespaceLock", () => {
  it("runs writers of the same namespace one after another, in call order", async () => {
    const events = [];
    const gate = deferred();
    const first = withNamespaceLock("ns", async () => {
      events.push("first:start");
      await gate.promise;
      events.push("first:end");
      return 1;
    });
    const second = withNamespaceLock("ns", async () => {
      events.push("second:start");
      return 2;
    });
    await tick();
    expect(events).toEqual(["first:start"]);
    gate.resolve();
    expect(await Promise.all([first, second])).toEqual([1, 2]);
    expect(events).toEqual(["first:start", "first:end", "second:start"]);
  });

  it("lets different namespaces run concurrently", async () => {
    const gate = deferred();
    let otherRan = false;
    const blocked = withNamespaceLock("a", () => gate.promise);
    await withNamespaceLock("b", async () => {
      otherRan = true;
    });
    expect(otherRan).toBe(true);
    gate.resolve();
    await blocked;
  });

  it("still runs the next writer and releases the lock when a writer rejects", async () => {
    const failing = withNamespaceLock("ns", async () => {
      throw new Error("boom");
    });
    const next = withNamespaceLock("ns", async () => "ok");
    await expect(failing).rejects.toThrow("boom");
    await expect(next).resolves.toBe("ok");
    // 锁已释放：之后的调用不需要等待任何前序写入。
    await expect(withNamespaceLock("ns", async () => "later")).resolves.toBe(
      "later"
    );
  });

  it("does not wait for a finished queue, and a late writer still queues behind a running one", async () => {
    await withNamespaceLock("ns", async () => {});
    const events = [];
    const gate = deferred();
    const running = withNamespaceLock("ns", async () => {
      await gate.promise;
      events.push("running");
    });
    const late = withNamespaceLock("ns", async () => events.push("late"));
    await tick();
    expect(events).toEqual([]);
    gate.resolve();
    await Promise.all([running, late]);
    expect(events).toEqual(["running", "late"]);
    // 队尾被清理后，同一命名空间的新写入立即执行。
    let ran = false;
    await withNamespaceLock("ns", async () => {
      ran = true;
    });
    expect(ran).toBe(true);
  });

  it("treats non-string namespaces by their string form", async () => {
    const events = [];
    const gate = deferred();
    const first = withNamespaceLock(1, async () => {
      await gate.promise;
      events.push("first");
    });
    const second = withNamespaceLock("1", async () => events.push("second"));
    await tick();
    expect(events).toEqual([]);
    gate.resolve();
    await Promise.all([first, second]);
    expect(events).toEqual(["first", "second"]);
  });
});

describe("withNamespaceLock wait limit (indexing-4)", () => {
  const {
    NamespaceLockTimeoutError,
  } = require("../../../utils/DocumentIndexWorker/namespaceLock");

  it("gives up waiting after the timeout without running the writer", async () => {
    const gate = deferred();
    const holder = withNamespaceLock("slow", () => gate.promise);
    const waiter = jest.fn();
    await expect(
      withNamespaceLock("slow", waiter, { timeoutMs: 20 })
    ).rejects.toBeInstanceOf(NamespaceLockTimeoutError);
    expect(waiter).not.toHaveBeenCalled();
    gate.resolve();
    await holder;
  });

  it("a timed-out waiter does not block, or overtake, the writers after it", async () => {
    const events = [];
    const gate = deferred();
    const holder = withNamespaceLock("ns-t", async () => {
      events.push("holder:start");
      await gate.promise;
      events.push("holder:end");
    });
    const timedOut = withNamespaceLock(
      "ns-t",
      async () => events.push("never"),
      {
        timeoutMs: 10,
      }
    ).catch((error) => events.push(error.name));
    await timedOut;
    const later = withNamespaceLock("ns-t", async () => events.push("later"));
    await tick();
    // 前一个写入者还没结束，后来者不能抢先运行。
    expect(events).toEqual(["holder:start", "NamespaceLockTimeoutError"]);
    gate.resolve();
    await Promise.all([holder, later]);
    expect(events).toEqual([
      "holder:start",
      "NamespaceLockTimeoutError",
      "holder:end",
      "later",
    ]);
  });
});

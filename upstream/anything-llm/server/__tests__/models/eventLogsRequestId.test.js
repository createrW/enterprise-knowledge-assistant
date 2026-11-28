/* eslint-env jest */
// KTD5：审计事件的元数据带上写入它的请求的关联 ID（服务端生成的那个），
// 从不带调用方传入的 X-Request-Id；不在请求中时元数据保持原样。
jest.mock("../../utils/prisma", () => ({
  event_logs: { create: jest.fn(async ({ data }) => ({ id: 1, ...data })) },
}));

const prisma = require("../../utils/prisma");
const { EventLogs } = require("../../models/eventLogs");
const {
  createRequestContext,
  runWithContext,
} = require("../../utils/observability/requestContext");

const storedMetadata = () => {
  const { metadata } = prisma.event_logs.create.mock.calls.at(-1)[0].data;
  return metadata === null ? null : JSON.parse(metadata);
};

beforeEach(() => prisma.event_logs.create.mockClear());

describe("EventLogs.logEvent request id", () => {
  it("adds the request id of the request the event was written in", async () => {
    const context = createRequestContext({
      clientRequestId: "client-supplied-id",
    });
    await runWithContext(context, () =>
      EventLogs.logEvent("api_key_created", { name: "ci" }, 1)
    );
    expect(storedMetadata()).toEqual({
      name: "ci",
      requestId: context.requestId,
    });
    expect(JSON.stringify(storedMetadata())).not.toContain(
      "client-supplied-id"
    );
  });

  it("records the request id even when the event has no metadata", async () => {
    const context = createRequestContext();
    await runWithContext(context, () => EventLogs.logEvent("login", null, 1));
    expect(storedMetadata()).toEqual({ requestId: context.requestId });
  });

  it("keeps a request id the caller already wrote", async () => {
    await runWithContext(createRequestContext(), () =>
      EventLogs.logEvent("api_admin_request", { requestId: "kept" })
    );
    expect(storedMetadata()).toEqual({ requestId: "kept" });
  });

  it("leaves the metadata unchanged outside of a request", async () => {
    await EventLogs.logEvent("boot", { a: 1 });
    expect(storedMetadata()).toEqual({ a: 1 });
    await EventLogs.logEvent("boot", null);
    expect(storedMetadata()).toBeNull();
  });
});

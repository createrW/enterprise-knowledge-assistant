/* eslint-env jest */
const {
  ErrorKind,
  PERMANENT_KINDS,
  classifyEmbedderError,
} = require("../../../utils/DocumentIndexWorker/errorClassification");

describe("classifyEmbedderError", () => {
  it.each([
    [400, ErrorKind.embedderConfig],
    [401, ErrorKind.embedderConfig],
    [403, ErrorKind.embedderConfig],
    [404, ErrorKind.embedderConfig],
    [422, ErrorKind.embedderConfig],
  ])("status %i is a permanent embedder_config error", (status, kind) => {
    expect(classifyEmbedderError({ status })).toEqual({
      kind,
      retryable: false,
    });
  });

  it("status 429 is retryable (rate limited)", () => {
    expect(classifyEmbedderError({ status: 429 })).toEqual({
      kind: ErrorKind.embedderRateLimited,
      retryable: true,
    });
  });

  it.each([500, 502, 503, 504])(
    "status %i is a retryable embedder_server_error",
    (status) => {
      expect(classifyEmbedderError({ status })).toEqual({
        kind: ErrorKind.embedderServerError,
        retryable: true,
      });
    }
  );

  it("no status (connection/DNS/timeout failures) is retryable as network", () => {
    expect(classifyEmbedderError({})).toEqual({
      kind: ErrorKind.network,
      retryable: true,
    });
    expect(classifyEmbedderError()).toEqual({
      kind: ErrorKind.network,
      retryable: true,
    });
  });

  it("a non-numeric status falls back to network classification", () => {
    expect(classifyEmbedderError({ status: "500" })).toEqual({
      kind: ErrorKind.network,
      retryable: true,
    });
  });

  it("PERMANENT_KINDS matches exactly the kinds classifyEmbedderError marks non-retryable", () => {
    expect(PERMANENT_KINDS.has(ErrorKind.embedderConfig)).toBe(true);
    expect(PERMANENT_KINDS.has(ErrorKind.missingSource)).toBe(true);
    for (const kind of Object.values(ErrorKind)) {
      if (kind === ErrorKind.embedderConfig || kind === ErrorKind.missingSource)
        continue;
      expect(PERMANENT_KINDS.has(kind)).toBe(false);
    }
  });
});

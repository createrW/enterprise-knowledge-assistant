/* eslint-env jest */
// tools-12：统一脱敏覆盖常见的令牌形态，正常文本不被误遮。
const {
  redact,
  redactText,
  maskSecrets,
  MASK,
} = require("../../../utils/security/redact");

const JWT =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpZCI6MiwidXNlcm5hbWUiOiJhbGljZSJ9.c2lnbmF0dXJlLXZhbHVlLWhlcmU";

describe("redactText", () => {
  it.each([
    ["a JWT", `session ${JWT} expired`, JWT],
    [
      "an sk- key",
      "used sk-proj-AbCdEfGhIjKlMnOpQrStUv for the call",
      "sk-proj-AbCdEfGhIjKlMnOpQrStUv",
    ],
    ["api_key=", "GET /v1/x?api_key=abc123secret&page=2", "abc123secret"],
    ["token: in JSON", '{"token": "tok_live_998877"}', "tok_live_998877"],
    [
      "a Bearer header",
      "Authorization: Bearer mcp-token-alice-1234",
      "mcp-token-alice-1234",
    ],
    ["password=", "login failed for password=hunter2", "hunter2"],
  ])("masks %s", (_label, text, secret) => {
    const out = redactText(text);
    expect(out).not.toContain(secret);
    expect(out).toContain(MASK);
  });

  it.each([
    "工单 T-1024 已关闭，负责人 alice",
    "The token count for this answer was 512",
    "Tokens: 12, cost: 0.0003",
    "see https://example.com/docs?page=2&lang=zh",
  ])("leaves ordinary text alone: %s", (text) => {
    expect(redactText(text)).toBe(text);
  });

  it("keeps the query parameters around a masked key", () => {
    expect(redactText("a?api_key=s3cr3t&page=2")).toBe(
      `a?api_key=${MASK}&page=2`
    );
  });
});

describe("redact and maskSecrets", () => {
  it("masks sensitive keys at any depth and truncates long values for storage", () => {
    const stored = redact({
      query: "x".repeat(500),
      nested: { apiKey: "k", list: [{ password: "p" }] },
    });
    expect(stored.nested.apiKey).toBe(MASK);
    expect(stored.nested.list[0].password).toBe(MASK);
    expect(stored.query.length).toBeLessThanOrEqual(201);
  });

  it("does not truncate what the user confirms, but still masks credentials", () => {
    const shown = maskSecrets({ body: "y".repeat(500), token: "t" });
    expect(shown.body).toHaveLength(500);
    expect(shown.token).toBe(MASK);
  });
});

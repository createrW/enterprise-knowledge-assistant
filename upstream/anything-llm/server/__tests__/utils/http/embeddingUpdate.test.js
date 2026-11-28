/* eslint-env jest */
// identity-8 / indexing-5：update-embeddings 的 adds 与 deletes 有类型、数量与长度边界。
const { parseEmbeddingUpdate } = require("../../../utils/http/embeddingUpdate");

const parse = (body) => parseEmbeddingUpdate({ body });

describe("parseEmbeddingUpdate", () => {
  it("accepts arrays of document paths and drops duplicates within the request", () => {
    expect(
      parse({ adds: ["a.json", "a.json", "b.json"], deletes: ["c.json"] })
    ).toEqual({ adds: ["a.json", "b.json"], deletes: ["c.json"], error: null });
  });

  it("treats missing lists as empty", () => {
    expect(parse({})).toEqual({ adds: [], deletes: [], error: null });
  });

  it("parses a text/plain JSON body like the rest of the API", () => {
    expect(parse(JSON.stringify({ adds: ["a.json"] })).adds).toEqual([
      "a.json",
    ]);
  });

  it.each([
    ["a string instead of an array", { adds: "a.json" }, /must be an array/],
    [
      "more than 500 items",
      { deletes: Array(501).fill("x.json") },
      /at most 500/,
    ],
    [
      "an item longer than 1024 characters",
      { adds: ["x".repeat(1025)] },
      /at most 1024/,
    ],
    ["an empty item", { adds: [""] }, /non-empty string/],
    ["a non-string item", { adds: [{ path: "a.json" }] }, /non-empty string/],
    ["a body that is not an object", ["a.json"], /JSON object/],
    ["a body that is not JSON", "{bad", /JSON object/],
  ])("rejects %s", (_label, body, message) => {
    expect(parse(body).error).toMatch(message);
  });

  it("accepts exactly 500 items of exactly 1024 characters", () => {
    const item = "x".repeat(1024);
    const { error, adds } = parse({ adds: Array(500).fill(item) });
    expect(error).toBeNull();
    expect(adds).toEqual([item]);
  });
});

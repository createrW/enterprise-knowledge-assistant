import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { probeAppModel, probeDirectTarget } from "./probe-models.mjs";

function listen(handler) {
  const srv = http.createServer(handler);
  return new Promise((resolve) => srv.listen(0, "127.0.0.1", () => resolve(srv)));
}

test("probeDirectTarget measures TTFT for healthy OpenAI SSE and fails on stalled upstream", async () => {
  const srv = await listen((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      if (body.model === "stalled") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(": keepalive\n\n");
        return; // deliberately emit no token
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "OK" } }] })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });

  try {
    const baseUrl = `http://127.0.0.1:${srv.address().port}/v1`;
    const okRes = await probeDirectTarget({
      provider: "generic-openai",
      model: "healthy",
      baseUrl,
      timeoutMs: 500,
    });
    assert.equal(okRes.ok, true);
    assert.ok(okRes.ttftMs < 500);

    const stallRes = await probeDirectTarget({
      provider: "generic-openai",
      model: "stalled",
      baseUrl,
      timeoutMs: 120,
    });
    assert.equal(stallRes.ok, false);
    assert.match(stallRes.error, /TTFT timeout/);
  } finally {
    srv.close();
  }
});

test("probeAppModel parses errorKind on abort chunks from stream-chat", async () => {
  const srv = await listen((_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(
      `data: ${JSON.stringify({
        type: "abort",
        errorKind: "ttft_timeout",
        error: "Upstream model timed out before first token (20s).",
        close: true,
      })}\n\n`
    );
    res.end();
  });

  try {
    const baseUrl = `http://127.0.0.1:${srv.address().port}`;
    const res = await probeAppModel({
      baseUrl,
      apiKey: "test-key",
      workspace: "rd",
      modelChoice: { provider: "generic-openai", model: "bad-model" },
      timeoutMs: 500,
    });
    assert.equal(res.ok, false);
    assert.match(res.error, /ttft_timeout:/);
  } finally {
    srv.close();
  }
});

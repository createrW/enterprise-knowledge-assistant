#!/usr/bin/env node
// 对工作区白名单模型（或直接配置的 OpenAI / Anthropic 端点）发送最小流式请求，
// 校验每个模型的连通性与首字延迟（TTFT），供定时巡检或上线前验证使用（不打印任何密钥）。
import { pathToFileURL } from "node:url";

function parseArgs(argv) {
  const opts = {
    mode: "app", // "app"（经 /api/v1/workspace/:slug/models + stream-chat）| "direct"（直连端点）
    baseUrl: process.env.CKB_BASE_URL || "http://127.0.0.1:13005",
    apiKey: process.env.CKB_PROBE_API_KEY || "",
    workspaces: (process.env.CKB_PROBE_WORKSPACES || "rd,finance")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    timeoutMs: Number(process.env.CKB_PROBE_TIMEOUT_MS || 20_000),
    json: false,
    targetsJson: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--mode") opts.mode = argv[++i];
    else if (arg === "--base-url") opts.baseUrl = argv[++i];
    else if (arg === "--api-key") opts.apiKey = argv[++i];
    else if (arg === "--workspaces")
      opts.workspaces = argv[++i]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    else if (arg === "--timeout-ms") opts.timeoutMs = Number(argv[++i]);
    else if (arg === "--targets-json") opts.targetsJson = argv[++i];
    else if (arg === "--json") opts.json = true;
    else if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "Usage: node scripts/probe-models.mjs [options]",
          "",
          "Options:",
          "  --mode app|direct         app: probe allowlisted workspace models via /v1; direct: probe raw provider endpoints",
          "  --base-url <url>          AnythingLLM base URL (default: CKB_BASE_URL or http://127.0.0.1:13005)",
          "  --api-key <key>           User-scoped API key for app mode (or set CKB_PROBE_API_KEY)",
          "  --workspaces <a,b>        Comma-separated workspace slugs (default: rd,finance)",
          "  --targets-json <json>     Direct mode targets JSON array: [{provider,model,baseUrl,apiKey}]",
          "  --timeout-ms <ms>         First-token deadline in ms (default: 20000)",
          "  --json                    Emit JSON report only",
        ].join("\n")
      );
      process.exit(0);
    }
  }
  opts.baseUrl = opts.baseUrl.replace(/\/$/, "");
  return opts;
}

async function readStreamForFirstToken(response, timeoutMs, parseLine) {
  const startedAt = Date.now();
  if (!response.body) throw new Error("Empty response body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";

  try {
    for (;;) {
      const remaining = timeoutMs - (Date.now() - startedAt);
      if (remaining <= 0) throw new Error(`TTFT timeout (${timeoutMs}ms)`);
      const { done, value } = await Promise.race([
        reader.read(),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error(`TTFT timeout (${timeoutMs}ms)`)), remaining)
        ),
      ]);
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const event = parseLine(line.trim());
        if (!event) continue;
        if (event.error) {
          throw new Error(
            event.errorKind ? `${event.errorKind}: ${event.error}` : event.error
          );
        }
        if (event.token) {
          return { ttftMs: Date.now() - startedAt };
        }
      }
    }
    throw new Error("Stream ended before emitting a token");
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function probeAppModel({ baseUrl, apiKey, workspace, modelChoice, timeoutMs }) {
  const t0 = Date.now();
  try {
    const res = await fetch(`${baseUrl}/api/v1/workspace/${workspace}/stream-chat`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        message: "Reply with OK.",
        mode: "chat",
        model: { provider: modelChoice.provider, model: modelChoice.model },
      }),
      signal: AbortSignal.timeout(timeoutMs + 2000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return {
        scope: workspace,
        provider: modelChoice.provider,
        model: modelChoice.model,
        ok: false,
        status: res.status,
        ttftMs: Date.now() - t0,
        error: body.slice(0, 200) || `HTTP ${res.status}`,
      };
    }

    const { ttftMs } = await readStreamForFirstToken(res, timeoutMs, (line) => {
      if (!line.startsWith("data:")) return null;
      const raw = line.slice(5).trim();
      if (!raw || raw === "[DONE]") return null;
      try {
        const obj = JSON.parse(raw);
        if (obj.type === "abort" || obj.error) {
          return { error: obj.error || "aborted", errorKind: obj.errorKind || null };
        }
        if (obj.type === "textResponseChunk" && obj.textResponse) {
          return { token: obj.textResponse };
        }
      } catch {}
      return null;
    });
    return {
      scope: workspace,
      provider: modelChoice.provider,
      model: modelChoice.model,
      ok: true,
      status: 200,
      ttftMs,
      error: null,
    };
  } catch (err) {
    return {
      scope: workspace,
      provider: modelChoice.provider,
      model: modelChoice.model,
      ok: false,
      status: null,
      ttftMs: Date.now() - t0,
      error: err?.message || String(err),
    };
  }
}

export async function probeDirectTarget({ provider, model, baseUrl, apiKey = "", timeoutMs }) {
  const t0 = Date.now();
  const cleanBase = String(baseUrl || "").replace(/\/$/, "");
  try {
    if (provider === "anthropic") {
      const endpoint = cleanBase.endsWith("/v1")
        ? `${cleanBase}/messages`
        : `${cleanBase}/v1/messages`;
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "anthropic-version": "2023-06-01",
          ...(apiKey ? { "x-api-key": apiKey } : {}),
        },
        body: JSON.stringify({
          model,
          max_tokens: 4,
          stream: true,
          messages: [{ role: "user", content: "OK" }],
        }),
        signal: AbortSignal.timeout(timeoutMs + 2000),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        return {
          scope: "direct",
          provider,
          model,
          ok: false,
          status: res.status,
          ttftMs: Date.now() - t0,
          error: body.slice(0, 200) || `HTTP ${res.status}`,
        };
      }
      const { ttftMs } = await readStreamForFirstToken(res, timeoutMs, (line) => {
        if (!line.startsWith("data:")) return null;
        try {
          const obj = JSON.parse(line.slice(5).trim());
          if (obj.type === "error") return { error: obj.error?.message || "anthropic_error" };
          if (obj.type === "content_block_delta" && obj.delta?.text) {
            return { token: obj.delta.text };
          }
        } catch {}
        return null;
      });
      return { scope: "direct", provider, model, ok: true, status: 200, ttftMs, error: null };
    }

    const endpoint = cleanBase.endsWith("/v1")
      ? `${cleanBase}/chat/completions`
      : `${cleanBase}/v1/chat/completions`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        model,
        max_tokens: 4,
        stream: true,
        messages: [{ role: "user", content: "OK" }],
      }),
      signal: AbortSignal.timeout(timeoutMs + 2000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return {
        scope: "direct",
        provider,
        model,
        ok: false,
        status: res.status,
        ttftMs: Date.now() - t0,
        error: body.slice(0, 200) || `HTTP ${res.status}`,
      };
    }
    const { ttftMs } = await readStreamForFirstToken(res, timeoutMs, (line) => {
      if (!line.startsWith("data:")) return null;
      const raw = line.slice(5).trim();
      if (!raw || raw === "[DONE]") return null;
      try {
        const obj = JSON.parse(raw);
        if (obj.error) return { error: obj.error?.message || JSON.stringify(obj.error) };
        const delta = obj.choices?.[0]?.delta?.content || obj.choices?.[0]?.delta?.reasoning_content;
        if (delta) return { token: delta };
      } catch {}
      return null;
    });
    return { scope: "direct", provider, model, ok: true, status: 200, ttftMs, error: null };
  } catch (err) {
    return {
      scope: "direct",
      provider,
      model,
      ok: false,
      status: null,
      ttftMs: Date.now() - t0,
      error: err?.message || String(err),
    };
  }
}

export async function runProbe(opts) {
  const results = [];
  if (opts.mode === "direct") {
    const targets = opts.targetsJson ? JSON.parse(opts.targetsJson) : [];
    for (const target of targets) {
      results.push(await probeDirectTarget({ ...target, timeoutMs: opts.timeoutMs }));
    }
    return results;
  }

  if (!opts.apiKey) {
    throw new Error("--api-key (or CKB_PROBE_API_KEY) is required in app mode");
  }

  const seen = new Set();
  for (const slug of opts.workspaces) {
    const modelsRes = await fetch(`${opts.baseUrl}/api/v1/workspace/${slug}/models`, {
      headers: { authorization: `Bearer ${opts.apiKey}` },
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
    if (!modelsRes.ok) {
      results.push({
        scope: slug,
        provider: "*",
        model: "*",
        ok: false,
        status: modelsRes.status,
        ttftMs: null,
        error: `Failed to list workspace models: HTTP ${modelsRes.status}`,
      });
      continue;
    }
    const { models = [] } = await modelsRes.json();
    for (const m of models) {
      const key = `${slug}:${m.provider}:${m.model}`;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push(
        await probeAppModel({
          baseUrl: opts.baseUrl,
          apiKey: opts.apiKey,
          workspace: slug,
          modelChoice: m,
          timeoutMs: opts.timeoutMs,
        })
      );
    }
  }
  return results;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const results = await runProbe(opts);
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;

  if (opts.json) {
    console.log(JSON.stringify({ checkedAt: new Date().toISOString(), passed, failed, results }, null, 2));
  } else {
    for (const r of results) {
      const tag = r.ok ? "OK  " : "FAIL";
      const ttft = r.ttftMs != null ? `${r.ttftMs}ms` : "-";
      console.log(
        `${tag} [${r.scope}] ${r.provider}/${r.model} ttft=${ttft}${r.error ? ` err=${r.error}` : ""}`
      );
    }
    console.log(`Summary: ${passed}/${results.length} available, ${failed} failed.`);
  }
  process.exit(failed > 0 || results.length === 0 ? 1 : 0);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err?.message || err);
    process.exit(2);
  });
}

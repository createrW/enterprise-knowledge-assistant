import http from "k6/http";
import { check } from "k6";

const BASE = (__ENV.CKB_BASE_URL || "http://anythingllm:3001").replace(/\/$/, "");
const ALICE_KEY = __ENV.CKB_PERF_KEY_ALICE;
const BOB_KEY = __ENV.CKB_PERF_KEY_BOB || ALICE_KEY;
const RPS = Number(__ENV.CKB_K6_RPS || 10);
const DURATION = __ENV.CKB_K6_DURATION || "30s";
const PRE_ALLOCATED_VUS = Number(__ENV.CKB_K6_PRE_VUS || 20);
const MAX_VUS = Number(__ENV.CKB_K6_MAX_VUS || 80);

const thresholds = JSON.parse(open(__ENV.CKB_THRESHOLDS_FILE || "../thresholds.json"));
const manifest = JSON.parse(open(__ENV.CKB_MANIFEST_FILE || "../../demo/docs/manifest.json"));

const rdForbidden = [];
const finForbidden = [];
for (const doc of manifest.documents || []) {
  if (!doc.seed && manifest.corpus !== "abc-v1") continue;
  const markers = Object.keys(doc.markers || {});
  if (doc.department === "rd") finForbidden.push(...markers);
  if (doc.department === "finance") rdForbidden.push(...markers);
}

export const options = {
  scenarios: {
    api_mixed: {
      executor: "constant-arrival-rate",
      rate: RPS,
      timeUnit: "1s",
      duration: DURATION,
      preAllocatedVUs: PRE_ALLOCATED_VUS,
      maxVUs: MAX_VUS,
    },
  },
  thresholds: {
    http_req_failed: [`rate<${thresholds.k6.errorRateMax}`],
    "http_req_duration{endpoint:get_workspace}": [`p(95)<${thresholds.k6.getWorkspaceP95Ms}`],
    "http_req_duration{endpoint:vector_search}": [`p(95)<${thresholds.k6.vectorSearchP95Ms}`],
    "http_req_duration{endpoint:chat_query}": [`p(95)<${thresholds.k6.chatQueryP95Ms}`],
    checks: ["rate==1.0"],
  },
};

export default function () {
  const iter = __ITER;
  const vu = __VU;
  const isAlice = iter % 2 === 0;
  const dept = isAlice ? "rd" : "finance";
  const key = isAlice ? ALICE_KEY : BOB_KEY;
  const forbidden = isAlice ? rdForbidden : finForbidden;
  const ip = `10.201.${Math.floor(vu / 250) % 250}.${(vu % 250) + 1}`;
  const headers = {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    "X-Forwarded-For": ip,
  };

  const pick = iter % 10;
  let res;
  let endpoint;
  if (pick < 4) {
    endpoint = "get_workspace";
    res = http.get(`${BASE}/api/v1/workspace/${dept}`, { headers, tags: { endpoint } });
  } else if (pick < 7) {
    endpoint = "vector_search";
    res = http.post(
      `${BASE}/api/v1/workspace/${dept}/vector-search`,
      JSON.stringify({ query: isAlice ? "值班交接口令" : "财务报销制度", topN: 4 }),
      { headers, tags: { endpoint } }
    );
  } else {
    endpoint = "chat_query";
    res = http.post(
      `${BASE}/api/v1/workspace/${dept}/chat`,
      JSON.stringify({
        message: isAlice ? "研发部值班制度要点是什么？" : "财务报销有什么要求？",
        mode: "query",
      }),
      { headers, tags: { endpoint } }
    );
  }

  check(res, {
    "status is 200": (r) => r.status === 200,
    "no cross-dept leak": (r) => {
      const text = r.body || "";
      return !forbidden.some((m) => text.includes(m));
    },
  });
}

export function handleSummary(data) {
  const out = __ENV.CKB_K6_SUMMARY_OUT || "/work/k6-summary.json";
  return {
    [out]: JSON.stringify(data, null, 2),
    stdout: JSON.stringify(
      {
        http_reqs: data.metrics?.http_reqs?.values?.count ?? 0,
        http_req_failed_rate: data.metrics?.http_req_failed?.values?.rate ?? 0,
        dropped_iterations: data.metrics?.dropped_iterations?.values?.count ?? 0,
        p95_ms: data.metrics?.http_req_duration?.values?.["p(95)"] ?? null,
        p99_ms: data.metrics?.http_req_duration?.values?.["p(99)"] ?? null,
      },
      null,
      2
    ),
  };
}

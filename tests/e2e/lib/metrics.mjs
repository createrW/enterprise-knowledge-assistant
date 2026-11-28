// 抓取与解析内部指标端点（KTD6）的测试辅助函数，供多个端到端用例共用。
import assert from "node:assert/strict";
import { request } from "../../../scripts/lib/http.mjs";

export const METRICS_URL = process.env.CKB_METRICS_URL || "http://anythingllm:9464/metrics";

/** 抓取内部指标端点（只在内网可达），返回原始文本。 */
export async function scrape(token = process.env.CKB_METRICS_TOKEN) {
  if (!token) throw new Error("缺少 CKB_METRICS_TOKEN：请通过 env/bin/e2e 运行");
  const res = await request(METRICS_URL, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(res.status, 200, res.text.slice(0, 200));
  return res.text;
}

/** 文本格式中某个序列的值：按名称与标签子集匹配，多条匹配时求和。 */
export function seriesValue(text, name, labels = {}) {
  let total = 0;
  for (const line of text.split("\n")) {
    if (!line.startsWith(`${name}{`) && !line.startsWith(`${name} `)) continue;
    const labelPart = line.startsWith(`${name}{`) ? line.slice(name.length + 1, line.indexOf("}")) : "";
    const actual = Object.fromEntries(
      [...labelPart.matchAll(/([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g)].map((m) => [m[1], m[2]])
    );
    if (Object.entries(labels).every(([key, value]) => actual[key] === value))
      total += Number(line.slice(line.lastIndexOf(" ") + 1));
  }
  return total;
}

/** 某个指标所有序列使用的标签名。 */
export function labelNames(text, name) {
  const names = new Set();
  for (const line of text.split("\n"))
    if (line.startsWith(`${name}{`))
      for (const m of line.slice(name.length + 1, line.indexOf("}")).matchAll(/([a-zA-Z_][a-zA-Z0-9_]*)="/g)) names.add(m[1]);
  return [...names].sort();
}

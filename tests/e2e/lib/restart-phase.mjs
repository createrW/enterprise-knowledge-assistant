// 重启恢复测试的两个阶段（在 devbox 中运行，由 tests/e2e/restart-recovery.sh 调用）：
//   prepare <状态文件>：在对照工作区正常嵌入一份长文档，得到预期 chunk 数；
//                       在目标工作区让嵌入变慢并入队同样内容的文档，等任务进入 processing
//   verify  <状态文件>：（容器已重启）清除故障，等任务完成，核对 chunk 数一致且无重复，最后清理
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import {
  api,
  login,
  USERS,
  nonce,
  adminGenerateApiKey,
  adminDeleteApiKey,
  createWorkspace,
  deleteWorkspace,
  createRawDocument,
  waitForJob,
  mockFaults,
  clearMockFaults,
} from "./client.mjs";

const [phase, stateFile] = process.argv.slice(2);
if (!["prepare", "verify"].includes(phase) || !stateFile) {
  console.error("用法：restart-phase.mjs prepare|verify <状态文件>");
  process.exit(2);
}

// 足够长，切分出多个 chunk（chunk 上限 1000 字符）
const TEXT = Array.from(
  { length: 14 },
  (_, i) => `第 ${i + 1} 段：重启恢复测试文本。${"值班交接、故障升级与复盘流程说明。".repeat(10)}`
).join("\n");

async function embed(token, slug, docpath) {
  const res = await api("POST", `/workspace/${slug}/update-embeddings`, {
    token,
    json: { adds: [docpath], deletes: [] },
  });
  if (res.status !== 200) throw new Error(`入队失败：${res.status} ${res.text}`);
  return res.data.jobs[0];
}

async function chunks(apiKey, slug) {
  const res = await api("POST", `/v1/workspace/${slug}/vector-search`, {
    apiKey,
    json: { query: "值班交接", topN: 200, scoreThreshold: 0 },
  });
  if (res.status !== 200) throw new Error(`检索失败：${res.status} ${res.text}`);
  return res.data.results.map((r) => r.text);
}

const adminToken = await login(USERS.admin);

if (phase === "prepare") {
  await clearMockFaults("a");
  const key = await adminGenerateApiKey(adminToken, nonce("restart"));
  const control = await createWorkspace(adminToken, nonce("restart-control"));
  const target = await createWorkspace(adminToken, nonce("restart-target"));

  const controlJob = await embed(adminToken, control.slug, await createRawDocument(key.secret, "control.txt", TEXT));
  await waitForJob(adminToken, control.slug, controlJob.id);

  const targetDoc = await createRawDocument(key.secret, "target.txt", TEXT);
  await mockFaults("a", { target: "embeddings", delayMs: 20_000 });
  const job = await embed(adminToken, target.slug, targetDoc);
  await waitForJob(adminToken, target.slug, job.id, (j) => j.status === "processing", 30_000);

  writeFileSync(
    stateFile,
    JSON.stringify({ keyId: key.id, key: key.secret, control: control.slug, target: target.slug, jobId: job.id }),
    { mode: 0o600 }
  );
  console.log(`任务 ${job.id} 正在嵌入（目标工作区 ${target.slug}），可以重启了`);
} else {
  const state = JSON.parse(readFileSync(stateFile, "utf8"));
  const failures = [];
  try {
    await clearMockFaults("a");
    const job = await waitForJob(
      adminToken,
      state.target,
      state.jobId,
      (j) => ["succeeded", "failed", "cancelled"].includes(j.status),
      180_000
    );
    if (job.status !== "succeeded") failures.push(`任务状态为 ${job.status}：${job.lastError}`);
    // U4 起：被打断的那次领取照常计入 attempts，另记一次 interruptions（超过上限即失败，防止崩溃循环）。
    if (job.interruptions !== 1) failures.push(`重启应记一次打断，实际 interruptions=${job.interruptions}`);
    if (job.attempts !== 2) failures.push(`打断后重新领取一次即成功，attempts 应为 2，实际 ${job.attempts}`);

    const expected = await chunks(state.key, state.control);
    const actual = await chunks(state.key, state.target);
    if (actual.length !== expected.length)
      failures.push(`chunk 数不一致：重启后 ${actual.length}，对照 ${expected.length}（应无重复或孤儿 chunk）`);
    if (new Set(actual).size !== actual.length) failures.push("存在重复的 chunk");
    console.log(
      JSON.stringify({
        jobStatus: job.status,
        attempts: job.attempts,
        interruptions: job.interruptions,
        chunks: actual.length,
        expectedChunks: expected.length,
      })
    );
  } finally {
    await deleteWorkspace(adminToken, state.control);
    await deleteWorkspace(adminToken, state.target);
    await adminDeleteApiKey(adminToken, state.keyId);
    rmSync(stateFile, { force: true });
  }
  if (failures.length) {
    console.error(`重启恢复失败：\n- ${failures.join("\n- ")}`);
    process.exit(1);
  }
  console.log("重启恢复通过：任务在重启后完成，chunk 数与对照一致且无重复");
}

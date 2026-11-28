// 重启恢复测试的三个阶段（在 devbox 中运行，由 tests/e2e/restart-recovery.sh 调用）：
//   prepare <状态文件>：在对照工作区正常嵌入一份长文档，得到预期 chunk 数；
//                       在目标工作区让嵌入变慢并入队同样内容的文档，等任务进入 processing。
//                       中途失败时回滚已创建的资源。
//   verify  <状态文件>：（容器已重启）清除故障，等任务完成，核对 chunk 数一致且无重复，最后清理
//   cleanup <状态文件>：只清理（重启或等待就绪失败、verify 没有运行时由外层脚本调用），可重复执行
// 清理步骤彼此独立：一步失败不影响其余步骤，所有错误汇总后再报告。
import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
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
if (!["prepare", "verify", "cleanup"].includes(phase) || !stateFile) {
  console.error("用法：restart-phase.mjs prepare|verify|cleanup <状态文件>");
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

/** 删除接口的结果：2xx 或表示“已不存在”的状态码都算完成（上游删除不存在的工作区返回 400）。 */
function expectGone(label, res, goneStatuses = [404]) {
  if (res.status >= 200 && res.status < 300) return;
  if (goneStatuses.includes(res.status)) return;
  throw new Error(`${label}：HTTP ${res.status} ${String(res.text).slice(0, 200)}`);
}

/**
 * 逐步清理状态中记录的资源：清除故障、删除两个工作区、吊销 key。每一步单独捕获错误，
 * 返回错误列表（空表示全部完成）。
 */
async function cleanup(state) {
  const errors = [];
  const step = async (label, fn) => {
    try {
      await fn();
    } catch (error) {
      errors.push(`${label}：${error.message}`);
    }
  };
  let token = null;
  await step("清除 mock-a 故障", () => clearMockFaults("a"));
  await step("管理员登录", async () => {
    token = await login(USERS.admin);
  });
  if (token) {
    for (const slug of [state.control, state.target].filter(Boolean))
      await step(`删除工作区 ${slug}`, async () =>
        expectGone(`删除工作区 ${slug}`, await deleteWorkspace(token, slug), [400, 404])
      );
    if (state.keyId)
      await step(`吊销 key ${state.keyId}`, async () =>
        expectGone(`吊销 key ${state.keyId}`, await adminDeleteApiKey(token, state.keyId))
      );
  }
  return errors;
}

function saveState(state) {
  writeFileSync(stateFile, JSON.stringify(state), { mode: 0o600 });
}

function reportCleanup(errors) {
  if (!errors.length) return true;
  console.error(`清理未完成：\n- ${errors.join("\n- ")}`);
  return false;
}

if (phase === "prepare") {
  // 每创建一个资源就写入状态文件：即使本进程被杀，外层脚本也能据此执行 cleanup
  const state = {};
  try {
    const adminToken = await login(USERS.admin);
    await clearMockFaults("a");
    const key = await adminGenerateApiKey(adminToken, nonce("restart"));
    Object.assign(state, { keyId: key.id, key: key.secret });
    saveState(state);
    const control = await createWorkspace(adminToken, nonce("restart-control"));
    state.control = control.slug;
    saveState(state);
    const target = await createWorkspace(adminToken, nonce("restart-target"));
    state.target = target.slug;
    saveState(state);

    const controlJob = await embed(adminToken, control.slug, await createRawDocument(key.secret, "control.txt", TEXT));
    await waitForJob(adminToken, control.slug, controlJob.id);

    const targetDoc = await createRawDocument(key.secret, "target.txt", TEXT);
    // 长于服务端的停止宽限（SHUTDOWN_GRACE_MS 30 秒）：优雅停止等不到这次尝试结束，
    // 任务保持 processing，重启后由重新入队接手，覆盖“被打断后恢复”的路径
    await mockFaults("a", { target: "embeddings", delayMs: 45_000 });
    const job = await embed(adminToken, target.slug, targetDoc);
    state.jobId = job.id;
    saveState(state);
    await waitForJob(adminToken, target.slug, job.id, (j) => j.status === "processing", 30_000);
    console.log(`任务 ${job.id} 正在嵌入（目标工作区 ${target.slug}），可以重启了`);
  } catch (error) {
    console.error(`准备阶段失败，回滚已创建的资源：${error.message}`);
    const cleaned = reportCleanup(await cleanup(state));
    if (cleaned) rmSync(stateFile, { force: true });
    process.exit(1);
  }
} else if (phase === "cleanup") {
  if (!existsSync(stateFile)) {
    console.log("没有待清理的状态");
    process.exit(0);
  }
  const cleaned = reportCleanup(await cleanup(JSON.parse(readFileSync(stateFile, "utf8"))));
  if (!cleaned) process.exit(1);
  rmSync(stateFile, { force: true });
  console.log("已清理重启恢复测试创建的资源");
} else {
  const state = JSON.parse(readFileSync(stateFile, "utf8"));
  const failures = [];
  try {
    await clearMockFaults("a");
    const adminToken = await login(USERS.admin);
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
  } catch (error) {
    failures.push(`核对过程出错：${error.message}`);
  } finally {
    const errors = await cleanup(state);
    if (reportCleanup(errors)) rmSync(stateFile, { force: true });
    else failures.push("清理未完成（状态文件已保留，可再次执行 cleanup）");
  }
  if (failures.length) {
    console.error(`重启恢复失败：\n- ${failures.join("\n- ")}`);
    process.exit(1);
  }
  console.log("重启恢复通过：任务在重启后完成，chunk 数与对照一致且无重复");
}

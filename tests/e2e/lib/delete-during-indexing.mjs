// 删除工作区时索引尝试正在进行（tests/e2e/workspace-delete-during-indexing.sh 调用，在 devbox 中运行）：
//   prepare <状态文件>：建工作区，让 mock 嵌入对带标记的文本变慢，上传并入队，等任务进入 processing
//   remove  <状态文件> [delete|v1|admin|reset]：删除工作区（网页接口、/v1 接口或管理接口），或清空其向量库
//           （reset-vector-db），此时尝试正在等待嵌入
//   inspect <状态文件>：输出工作区是否仍在、活动文档数与任务状态（key=value）
//   cleanup <状态文件>：清除 mock 故障；工作区若仍在则删除；可重复执行
import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import {
  login,
  USERS,
  nonce,
  createWorkspace,
  deleteWorkspace,
  uploadAndEmbed,
  waitForJob,
  mockFaults,
  clearMockFaults,
  adminGenerateApiKey,
  adminDeleteApiKey,
  userIdOf,
  api,
} from "./client.mjs";

const [phase, stateFile] = process.argv.slice(2);
const mode = process.argv[4] || "delete";
const MODES = ["delete", "v1", "admin", "reset"];
if (!["prepare", "remove", "inspect", "cleanup"].includes(phase) || !stateFile || !MODES.includes(mode)) {
  console.error(`用法：delete-during-indexing.mjs prepare|remove|inspect|cleanup <状态文件> [${MODES.join("|")}]`);
  process.exit(2);
}
const DELAY_MS = Number(process.env.CKB_DELETE_DELAY_MS || 12_000);
const readState = () => JSON.parse(readFileSync(stateFile, "utf8"));

async function prepare() {
  const adminToken = await login(USERS.admin);
  const marker = nonce("DEL-RACE").toUpperCase();
  const workspace = await createWorkspace(adminToken, nonce("del-race"));
  writeFileSync(stateFile, JSON.stringify({ slug: workspace.slug, marker }));
  await mockFaults("a", { target: "embeddings", delayMs: DELAY_MS, match: marker });
  const { job, document } = await uploadAndEmbed(
    adminToken,
    workspace.slug,
    "race.txt",
    `删除竞态测试文档。部门机密段落 ${marker}，删除工作区后不应留在磁盘上。`
  );
  await waitForJob(adminToken, workspace.slug, job.id, (j) => j.status === "processing", 30_000);
  const state = { slug: workspace.slug, workspaceId: workspace.id, marker, jobId: job.id, docpath: document?.location || job.docpath, delayMs: DELAY_MS };
  writeFileSync(stateFile, JSON.stringify(state));
  // 主机侧脚本按 key=value 读取（不依赖主机上的 JSON 工具）；值只含安全字符
  for (const [key, value] of Object.entries(state)) {
    if (!/^[A-Za-z0-9._/-]+$/.test(String(value))) throw new Error(`状态值含意外字符：${key}`);
    console.log(`${key}=${value}`);
  }
}

async function remove() {
  const adminToken = await login(USERS.admin);
  const state = readState();
  const { slug, workspaceId } = state;
  let res;
  if (mode === "v1") {
    // /v1 删除工作区：用管理员本人的 key
    const key = await adminGenerateApiKey(adminToken, nonce("del-race-v1"), await userIdOf(adminToken, USERS.admin.username));
    writeFileSync(stateFile, JSON.stringify({ ...state, apiKeyId: key.id }));
    res = await api("DELETE", `/v1/workspace/${slug}`, { apiKey: key.secret });
  } else if (mode === "admin") {
    res = await api("DELETE", `/admin/workspaces/${workspaceId}`, { token: adminToken });
  } else {
    const path = mode === "reset" ? `/workspace/${slug}/reset-vector-db` : `/workspace/${slug}`;
    res = await api("DELETE", path, { token: adminToken });
  }
  if (res.status !== 200) throw new Error(`${mode} 失败：HTTP ${res.status}`);
  console.log(`${mode === "reset" ? "已清空工作区的向量库" : `已通过 ${mode} 接口删除工作区`} ${slug}（尝试仍在等待嵌入）`);
}

async function inspect() {
  const adminToken = await login(USERS.admin);
  const { slug, jobId } = readState();
  const ws = await api("GET", `/workspace/${slug}`, { token: adminToken });
  const workspace = ws.status === 200 ? ws.data?.workspace : null;
  console.log(`workspaceExists=${!!workspace}`);
  console.log(`documents=${workspace ? (workspace.documents || []).length : 0}`);
  if (workspace) {
    const jobs = await api("GET", `/workspace/${slug}/index-jobs`, { token: adminToken });
    const job = (jobs.data?.jobs || []).find((j) => j.id === jobId);
    console.log(`jobStatus=${job ? job.status : "none"}`);
  } else console.log("jobStatus=none");
}

async function cleanup() {
  if (!existsSync(stateFile)) return;
  const errors = [];
  try {
    await clearMockFaults("a");
  } catch (e) {
    errors.push(`清除 mock 故障：${e.message}`);
  }
  try {
    const adminToken = await login(USERS.admin);
    const { slug, apiKeyId } = readState();
    const res = await deleteWorkspace(adminToken, slug).catch((e) => ({ status: 0, text: e.message }));
    if (res && ![200, 400, 404].includes(res.status)) errors.push(`删除工作区：HTTP ${res.status}`);
    if (apiKeyId) await adminDeleteApiKey(adminToken, apiKeyId).catch((e) => errors.push(`删除 key：${e.message}`));
  } catch (e) {
    errors.push(`登录或读取状态：${e.message}`);
  }
  if (errors.length) {
    console.error(`清理未完成：\n- ${errors.join("\n- ")}`);
    process.exit(1);
  }
  rmSync(stateFile, { force: true });
}

await { prepare, remove, inspect, cleanup }[phase]();

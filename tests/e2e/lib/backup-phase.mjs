// 备份与恢复测试的 devbox 侧阶段（tests/e2e/backup-restore.sh 调用）：
//   snapshot <状态文件>：记录备份前用户可见的数据（研发部与财务部的文档、alice 在研发部的聊天条数、工具调用记录总数）
//   verify   <状态文件>：恢复后同样的数据都在，alice 在研发部提问能得到回答并带引用
//   tool-call：alice 在研发部经 @agent 查询工单，输出 mock MCP 收到的、凭证属于 alice 的调用次数（key=value）
// 输出以 key=value 行给主机侧脚本读取；失败时以非零码退出并说明原因。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  api,
  login,
  USERS,
  nonce,
  webStreamChat,
  toolCallLogs,
  startWebAgent,
  mcpCalls,
  clearMcpCalls,
} from "./client.mjs";

const [phase, stateFile] = process.argv.slice(2);
if (!["snapshot", "verify", "tool-call"].includes(phase) || (phase !== "tool-call" && !stateFile)) {
  console.error("用法：backup-phase.mjs snapshot|verify <状态文件> | tool-call");
  process.exit(2);
}

async function visibleData() {
  const adminToken = await login(USERS.admin);
  const aliceToken = await login(USERS.alice);
  const documents = {};
  for (const slug of ["rd", "finance"]) {
    const res = await api("GET", `/workspace/${slug}`, { token: adminToken });
    if (res.status !== 200 || !res.data?.workspace) throw new Error(`读取工作区 ${slug} 失败：HTTP ${res.status}`);
    documents[slug] = (res.data.workspace.documents || []).map((d) => d.docpath).sort();
  }
  const chats = await api("GET", "/workspace/rd/chats", { token: aliceToken });
  if (chats.status !== 200) throw new Error(`读取聊天记录失败：HTTP ${chats.status}`);
  const logs = await toolCallLogs(adminToken);
  if (logs.status !== 200) throw new Error(`读取工具调用记录失败：HTTP ${logs.status}`);
  return {
    documents,
    aliceRdChats: (chats.data?.history || []).length,
    toolCallLogs: logs.data?.total ?? null,
  };
}

async function snapshot() {
  const data = await visibleData();
  if (!data.documents.rd.length || !data.documents.finance.length) throw new Error("播种数据中没有文档：先运行 env/bin/seed");
  writeFileSync(stateFile, JSON.stringify(data));
  console.log(`documents_rd=${data.documents.rd.length}`);
  console.log(`documents_finance=${data.documents.finance.length}`);
  console.log(`alice_rd_chats=${data.aliceRdChats}`);
  console.log(`tool_call_logs=${data.toolCallLogs}`);
}

async function verify() {
  if (!existsSync(stateFile)) throw new Error("没有备份前的记录");
  const before = JSON.parse(readFileSync(stateFile, "utf8"));
  const after = await visibleData();
  const problems = [];
  for (const slug of ["rd", "finance"])
    if (JSON.stringify(before.documents[slug]) !== JSON.stringify(after.documents[slug]))
      problems.push(`${slug} 的文档不同：备份前 ${before.documents[slug].length} 份，恢复后 ${after.documents[slug].length} 份`);
  if (after.aliceRdChats !== before.aliceRdChats)
    problems.push(`alice 在研发部的聊天条数不同：${before.aliceRdChats} → ${after.aliceRdChats}`);
  if (after.toolCallLogs !== before.toolCallLogs)
    problems.push(`工具调用记录总数不同：${before.toolCallLogs} → ${after.toolCallLogs}`);
  const aliceToken = await login(USERS.alice);
  const chat = await webStreamChat(aliceToken, "rd", `值班交接口令是什么？ ${nonce("restore")}`);
  if (chat.status !== 200 || chat.error || !chat.sources.length)
    problems.push(`恢复后提问失败：HTTP ${chat.status}，错误 ${chat.error}，引用 ${chat.sources.length} 条`);
  console.log(`problems=${problems.length}`);
  for (const p of problems) console.error(`  ${p}`);
  if (problems.length) process.exit(1);
}

async function toolCall() {
  const aliceToken = await login(USERS.alice);
  await clearMcpCalls();
  const session = await startWebAgent(aliceToken, "rd", `@agent 查询我的工单 ${nonce("restore-tool")}`);
  try {
    if (!(await session.opened)) throw new Error("agent 会话没有建立");
    await session.turnDone();
  } finally {
    session.close();
  }
  const asAlice = (await mcpCalls("ticket_lookup")).filter((c) => c.method === "tools/call" && c.holder === "alice");
  console.log(`alice_credential_calls=${asAlice.length}`);
}

try {
  await { snapshot, verify, "tool-call": toolCall }[phase]();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

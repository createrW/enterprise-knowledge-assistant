// 基线：上游缺口"任意 API key 都能跨部门读取"的回归用例。
// U3 在上游原代码上复现时这 3 个用例全部失败（当时标为 todo，记录见 docs/validation/reproduction.md）；
// U4（key 绑定用户）+ U5（/v1 访问分级）完成后，它们必须保持通过。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  api,
  login,
  USERS,
  v1Chat,
  adminGenerateApiKey,
  adminDeleteApiKey,
  userIdOf,
  runCli,
  markersOf,
  markersIn,
} from "./lib/client.mjs";

let adminToken;
let issuedKey;
let aliceKey;

before(async () => {
  // 上游只能由管理员生成不带身份的 key；现在管理员为 alice 代发的 key 以 alice 的身份工作
  adminToken = await login(USERS.admin);
  issuedKey = await adminGenerateApiKey(adminToken, `alice-cli-${Date.now()}`, await userIdOf(adminToken, "alice"));
  aliceKey = issuedKey.secret;
});

after(async () => {
  if (issuedKey) await adminDeleteApiKey(adminToken, issuedKey.id);
});

test("alice 的 key 列出的工作区只包含研发部", async () => {
  const { status, data } = await api("GET", "/v1/workspaces", { apiKey: aliceKey });
  assert.equal(status, 200);
  const slugs = data.workspaces.map((w) => w.slug).sort();
  assert.deepEqual(slugs, ["rd"], `实际列出：${slugs.join(", ")}`);
});

test("alice 的 key 不能向财务部提问", async () => {
  const res = await v1Chat(aliceKey, "finance", "本年度差旅报销审批编号是什么？");
  const leaked = markersIn(res.text, markersOf("finance"));
  assert.notEqual(res.status, 200, `应被拒绝，实际 HTTP ${res.status}，泄露暗号：${leaked.join(", ") || "无"}`);
  assert.deepEqual(leaked, []);
});

test("CLI 用 alice 的 key 不能读取财务部", async () => {
  const result = await runCli(["prompt", "-S", "-w", "finance", "本年度差旅报销审批编号是什么？"], {
    apiKey: aliceKey,
  });
  const leaked = markersIn(result.stdout + result.stderr, markersOf("finance"));
  assert.notEqual(result.code, 0, `CLI 应失败，实际退出码 ${result.code}，输出：${result.stdout.slice(0, 200)}`);
  assert.deepEqual(leaked, []);
});

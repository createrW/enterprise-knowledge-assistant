// Web 与 CLI 同一身份、同一权限（U5，Covers AE3）：官方 CLI 不做任何修改，只换成员工自己的 key。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  api,
  login,
  USERS,
  v1Chat,
  webStreamChat,
  adminGenerateApiKey,
  adminDeleteApiKey,
  userIdOf,
  runCli,
  markersOf,
  markersIn,
  nonce,
} from "./lib/client.mjs";

let adminToken;
let issued;
let aliceKey;

before(async () => {
  adminToken = await login(USERS.admin);
  issued = await adminGenerateApiKey(adminToken, nonce("alice-cli"), await userIdOf(adminToken, "alice"));
  aliceKey = issued.secret;
});

after(async () => {
  if (issued) await adminDeleteApiKey(adminToken, issued.id);
});

test("CLI 对研发部提问成功，回答列出研发部暗号", async () => {
  const result = await runCli(["prompt", "-S", "-w", "rd", `值班交接口令是什么？ ${nonce("cli")}`], {
    apiKey: aliceKey,
  });
  assert.equal(result.code, 0, result.stderr);
  assert.ok(markersIn(result.stdout, markersOf("rd")).includes("RD-7731"), result.stdout);
  assert.deepEqual(markersIn(result.stdout, markersOf("finance")), []);
});

test("CLI 流式模式同样可用", async () => {
  const result = await runCli(["prompt", "-w", "rd", `接口规范编号？ ${nonce("cli")}`], { apiKey: aliceKey });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /mock:alpha/);
});

test("CLI 对财务部提问失败，且不输出任何财务部内容", async () => {
  const result = await runCli(["prompt", "-S", "-w", "finance", "本年度差旅报销审批编号是什么？"], {
    apiKey: aliceKey,
  });
  assert.notEqual(result.code, 0);
  assert.deepEqual(markersIn(result.stdout + result.stderr, markersOf("finance")), []);
});

test("通过默认工作区环境变量使用 CLI；未指定工作区时 CLI 无法替员工新建工作区", async () => {
  const withDefault = await runCli(["prompt", "-S", `值班？ ${nonce("cli")}`], { apiKey: aliceKey, workspace: "rd" });
  assert.equal(withDefault.code, 0, withDefault.stderr);

  // 官方 CLI 在没有工作区时会尝试创建默认工作区；员工没有建工作区的权限
  const noWorkspace = await runCli(["prompt", "-S", "hello"], { apiKey: aliceKey });
  assert.notEqual(noWorkspace.code, 0);
  const { data } = await api("GET", "/admin/workspaces", { token: adminToken });
  assert.equal(
    data.workspaces.some((w) => w.slug === "anythingllm-cli-default-workspace"),
    false
  );
});

test("CLI 所用的 /v1 工作区列表与 alice 在 Web 上看到的一致", async () => {
  const web = await api("GET", "/workspaces", { token: await login(USERS.alice) });
  const cli = await api("GET", "/v1/workspaces", { apiKey: aliceKey }); // 即 CLI SDK 的 workspaces.list()
  assert.deepEqual(
    cli.data.workspaces.map((w) => w.slug).sort(),
    web.data.workspaces.map((w) => w.slug).sort()
  );
});

test("同一个问题经 Web 与 /v1 提问，返回的 sources 文档集合相同", async () => {
  const question = "值班交接口令是什么？";
  const web = await webStreamChat(await login(USERS.alice), "rd", `${question} ${nonce("web")}`);
  const v1 = await v1Chat(aliceKey, "rd", `${question} ${nonce("v1")}`);
  assert.equal(web.status, 200);
  assert.equal(v1.status, 200);
  const titles = (sources) => [...new Set(sources.map((s) => s.title))].sort();
  assert.ok(web.sources.length > 0);
  assert.deepEqual(titles(v1.data.sources), titles(web.sources));
});

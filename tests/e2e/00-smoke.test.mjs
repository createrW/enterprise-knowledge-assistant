// 冒烟：应用栈可用、账号可登录、部门内问答走通且只用到本部门的内容。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  api,
  login,
  USERS,
  webStreamChat,
  mockLog,
  markersOf,
  markersIn,
  titlesOf,
  nonce,
} from "./lib/client.mjs";

test("/api/ping 在线", async () => {
  const { status, data } = await api("GET", "/ping");
  assert.equal(status, 200);
  assert.equal(data.online, true);
});

test("管理员、alice、bob 都能登录，且已处于多用户模式", async () => {
  const { data } = await api("GET", "/system/multi-user-mode");
  assert.equal(data.multiUserMode, true);
  for (const user of [USERS.admin, USERS.alice, USERS.bob]) {
    assert.ok(await login(user), `${user.username} 应能登录`);
  }
});

test("alice 只能看到研发部，bob 只能看到财务部（Web 会话）", async () => {
  for (const [user, slug] of [
    [USERS.alice, "rd"],
    [USERS.bob, "finance"],
  ]) {
    const token = await login(user);
    const { status, data } = await api("GET", "/workspaces", { token });
    assert.equal(status, 200);
    assert.deepEqual(
      data.workspaces.map((w) => w.slug),
      [slug]
    );
  }
});

test("alice 在研发部提问：引用来自研发部文档，mock-llm-a 收到的 prompt 含研发部内容且不含财务部暗号", async () => {
  const token = await login(USERS.alice);
  const tag = nonce("smoke");
  const result = await webStreamChat(token, "rd", `值班交接口令是什么？${tag}`);
  assert.equal(result.status, 200);
  assert.equal(result.error, null, `聊天不应报错：${result.error}`);
  assert.match(result.text, /mock:alpha\/ckb-alpha/, "应由端点 A 的 mock 模型回答");

  assert.ok(result.sources.length > 0, "应返回引用");
  const rdTitles = titlesOf("rd");
  for (const source of result.sources) {
    assert.ok(rdTitles.has(source.title), `引用应来自研发部文档，实际：${source.title}`);
  }
  assert.ok(markersIn(result.sources, markersOf("rd")).includes("RD-7731"), "引用内容应包含研发部暗号 RD-7731");
  assert.deepEqual(markersIn(result.sources, markersOf("finance")), []);

  // mock-llm-a 同时提供嵌入：问题先被向量化用于检索，再连同检索到的 chunk 发给聊天模型
  const entries = await mockLog("a", tag);
  assert.equal(entries.filter((e) => e.kind === "embeddings").length, 1, "问题应被向量化一次（检索前）");
  const chats = entries.filter((e) => e.kind === "chat");
  assert.equal(chats.length, 1, "聊天模型应恰好收到一次该问题");
  assert.equal(chats[0].model, "ckb-alpha");
  const prompt = JSON.stringify(chats[0].messages);
  assert.ok(prompt.includes("RD-7731"), "prompt 应包含研发部 chunk");
  assert.deepEqual(markersIn(prompt, markersOf("finance")), [], "prompt 不应包含财务部暗号");
});

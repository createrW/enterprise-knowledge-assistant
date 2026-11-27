/* eslint-env jest */
// 聊天历史读取沿用上游的回退行为：当无法对照工作区的活动文档
// 校验引用时，读取返回空历史，
// 而不是失败（并且绝不返回未经校验的引用文本）。
jest.mock("../../utils/prisma", () => ({
  workspace_chats: {
    findMany: jest.fn(async () => [
      {
        id: 1,
        workspaceId: 7,
        prompt: "q",
        response: JSON.stringify({
          text: "a",
          sources: [{ docId: "doc-1", title: "x", text: "secret" }],
        }),
      },
    ]),
  },
  workspace_documents: {
    findMany: jest.fn(async () => {
      throw new Error("database is locked");
    }),
  },
}));

const { WorkspaceChats } = require("../../models/workspaceChats");

it("returns no history when active documents cannot be read", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  expect(await WorkspaceChats.forWorkspaceByUser(7, 2)).toEqual([]);
});

/* eslint-env jest */
// Chat history reads keep upstream's fallback: when citations cannot be checked
// against the workspace's active documents, the read returns no history
// instead of failing (and never returns unchecked citation text).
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

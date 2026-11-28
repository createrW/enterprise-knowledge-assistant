/* eslint-env jest */
// spec-debug：清空工作区的向量库（reset-vector-db）之前，先停止该工作区正在写入向量的任务，
// 再删除向量记录、文档记录与命名空间。否则进行中的尝试会在清空之后重建命名空间、重新登记文档。
const STORAGE_DIR = require("fs").mkdtempSync(
  require("path").join(require("os").tmpdir(), "workspace-reset-")
);
process.env.STORAGE_DIR = STORAGE_DIR;
afterAll(() =>
  require("fs").rmSync(STORAGE_DIR, { recursive: true, force: true })
);

jest.mock("pkce-challenge", () => ({
  default: async () => ({ code_verifier: "", code_challenge: "" }),
}));

const order = [];
const mockNamespaceDelete = jest.fn(async () => order.push("drop namespace"));
const helpers = require("../../utils/helpers");
jest
  .spyOn(helpers, "getVectorDbClass")
  .mockReturnValue({ "delete-namespace": mockNamespaceDelete });

const { Workspace } = require("../../models/workspace");
const { Document } = require("../../models/documents");
const { DocumentVectors } = require("../../models/vectors");
const { DocumentIndexJob } = require("../../models/documentIndexJob");
const { EventLogs } = require("../../models/eventLogs");
const { workspaceEndpoints } = require("../../endpoints/workspaces");

function resetHandler() {
  const routes = [];
  const record =
    (method) =>
    (path, ...handlers) =>
      routes.push({ method, path, handlers: handlers.flat(Infinity) });
  workspaceEndpoints({
    get: record("GET"),
    post: record("POST"),
    put: record("PUT"),
    patch: record("PATCH"),
    delete: record("DELETE"),
    use: () => {},
  });
  const route = routes.find(
    (r) =>
      r.method === "DELETE" && r.path === "/workspace/:slug/reset-vector-db"
  );
  return route.handlers.at(-1);
}

it("stops the workspace's vector-writing jobs before deleting its documents and namespace", async () => {
  const workspace = { id: 3, slug: "rd", name: "研发部" };
  jest.spyOn(Workspace, "get").mockResolvedValue(workspace);
  jest.spyOn(DocumentVectors, "deleteForWorkspace").mockImplementation(async () => {
    order.push("delete vectors");
  });
  jest.spyOn(Document, "delete").mockImplementation(async () => {
    order.push("delete documents");
    return true;
  });
  jest.spyOn(EventLogs, "logEvent").mockResolvedValue(null);
  const cancelWrites = jest.fn(async () => {
    order.push("stop jobs");
    return { cancelled: 1, flagged: 1 };
  });
  const original = DocumentIndexJob.cancelWritesForWorkspace;
  DocumentIndexJob.cancelWritesForWorkspace = cancelWrites;
  jest.spyOn(console, "error").mockImplementation(() => {});

  const response = {
    locals: { multiUserMode: false },
    statusCode: null,
    sendStatus(code) {
      this.statusCode = code;
      return this;
    },
    end() {
      return this;
    },
  };
  try {
    await resetHandler()({ params: { slug: "rd" }, header: () => null }, response);
  } finally {
    DocumentIndexJob.cancelWritesForWorkspace = original;
  }

  expect(response.statusCode).toBe(200);
  expect(cancelWrites).toHaveBeenCalledWith(3);
  expect(order).toEqual([
    "stop jobs",
    "delete vectors",
    "delete documents",
    "drop namespace",
  ]);
});

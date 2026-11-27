/* eslint-env jest */
// 所有开发者 API 路由及其必须声明的访问级别清单。
// 新增、删除或调整 /v1 路由的级别时都需要更新此清单，
// 这样任何路由都不会在没有明确决定谁可以调用的情况下上线。

// 部分 endpoint 模块在加载时解析存储路径。
const STORAGE_DIR = require("fs").mkdtempSync(
  require("path").join(require("os").tmpdir(), "route-inventory-")
);
process.env.STORAGE_DIR = STORAGE_DIR;
afterAll(() =>
  require("fs").rmSync(STORAGE_DIR, { recursive: true, force: true })
);

// pkce-challenge（MCP SDK 的 OAuth 支持所用）仅提供 ESM，
// 没有 --experimental-vm-modules 时 jest 无法加载。
jest.mock("pkce-challenge", () => ({
  default: async () => ({ code_verifier: "", code_challenge: "" }),
}));

const { validApiKey } = require("../../../utils/middleware/validApiKey");
const { apiAdminEndpoints } = require("../../../endpoints/api/admin");
const { apiAuthEndpoints } = require("../../../endpoints/api/auth");
const { apiDocumentEndpoints } = require("../../../endpoints/api/document");
const { apiSystemEndpoints } = require("../../../endpoints/api/system");
const { apiWorkspaceEndpoints } = require("../../../endpoints/api/workspace");
const {
  apiWorkspaceThreadEndpoints,
} = require("../../../endpoints/api/workspaceThread");
const {
  apiUserManagementEndpoints,
} = require("../../../endpoints/api/userManagement");
const {
  apiOpenAICompatibleEndpoints,
} = require("../../../endpoints/api/openai");
const { apiEmbedEndpoints } = require("../../../endpoints/api/embed");
const { apiMCPServerEndpoints } = require("../../../endpoints/api/mcpServers");
const {
  apiToolCallLogEndpoints,
} = require("../../../endpoints/api/toolCallLogs");

const EXPECTED_ACCESS = {
  "GET /v1/auth": "authenticated",

  "GET /v1/admin/is-multi-user-mode": "admin",
  "GET /v1/admin/users": "admin",
  "POST /v1/admin/users/new": "admin",
  "POST /v1/admin/users/:id": "admin",
  "DELETE /v1/admin/users/:id": "admin",
  "GET /v1/admin/invites": "admin",
  "POST /v1/admin/invite/new": "admin",
  "DELETE /v1/admin/invite/:id": "admin",
  "GET /v1/admin/workspaces/:workspaceId/users": "admin",
  "POST /v1/admin/workspaces/:workspaceId/update-users": "admin",
  "POST /v1/admin/workspaces/:workspaceSlug/manage-users": "admin",
  "POST /v1/admin/workspace-chats": "admin",
  "POST /v1/admin/preferences": "admin",

  "POST /v1/document/upload": "admin",
  "POST /v1/document/upload/:folderName": "admin",
  "POST /v1/document/upload-link": "admin",
  "POST /v1/document/raw-text": "admin",
  "GET /v1/documents": "admin",
  "GET /v1/documents/folder/:folderName": "admin",
  "GET /v1/document/accepted-file-types": "admin",
  "GET /v1/document/metadata-schema": "admin",
  "GET /v1/document/:docName": "admin",
  "POST /v1/document/create-folder": "admin",
  "DELETE /v1/document/remove-folder": "admin",
  "POST /v1/document/move-files": "admin",
  "GET /v1/document/generated-files/:filename": "admin",

  "GET /v1/embed": "admin",
  "GET /v1/embed/:embedUuid/chats": "admin",
  "GET /v1/embed/:embedUuid/chats/:sessionUuid": "admin",
  "POST /v1/embed/new": "admin",
  "POST /v1/embed/:embedUuid": "admin",
  "DELETE /v1/embed/:embedUuid": "admin",

  "GET /v1/mcp-servers": "admin",
  "POST /v1/mcp-servers/new": "admin",
  "POST /v1/mcp-servers/reload": "admin",
  "POST /v1/mcp-servers/:name/update": "admin",
  "POST /v1/mcp-servers/:name/toggle": "admin",
  "POST /v1/mcp-servers/:name/toggle-tool": "admin",
  "DELETE /v1/mcp-servers/:name": "admin",

  "GET /v1/openai/models": "member",
  "POST /v1/openai/chat/completions": "member",
  "POST /v1/openai/images/generations": "admin",
  "POST /v1/openai/embeddings": "admin",
  "GET /v1/openai/vector_stores": "member",

  "GET /v1/system": "admin",
  "GET /v1/system/vector-count": "admin",
  "POST /v1/system/update-env": "admin",
  "GET /v1/system/export-chats": "admin",
  "DELETE /v1/system/remove-documents": "admin",

  "GET /v1/users": "admin",
  "GET /v1/users/:id/issue-auth-token": "admin",

  "POST /v1/workspace/new": "admin",
  "GET /v1/workspaces": "member",
  "GET /v1/workspace/:slug": "member",
  "DELETE /v1/workspace/:slug": "admin",
  "POST /v1/workspace/:slug/update": "admin",
  "GET /v1/workspace/:slug/chats": "member",
  "POST /v1/workspace/:slug/update-embeddings": "admin",
  "POST /v1/workspace/:slug/update-pin": "admin",
  "POST /v1/workspace/:slug/chat": "member",
  "POST /v1/workspace/:slug/stream-chat": "member",
  "POST /v1/workspace/:slug/vector-search": "member",
  "GET /v1/workspace/:slug/index-jobs": "member",
  "GET /v1/workspace/:slug/documents/:docId/content": "member",
  "GET /v1/workspace/:slug/documents/:docId/original": "member",
  "POST /v1/workspace/:slug/replace-document": "admin",
  "POST /v1/workspace/:slug/index-jobs/:id/retry": "admin",
  "GET /v1/workspace/:slug/models": "member",

  "POST /v1/workspace/:slug/thread/new": "member",
  "POST /v1/workspace/:slug/thread/:threadSlug/update": "self",
  "DELETE /v1/workspace/:slug/thread/:threadSlug": "self",
  "GET /v1/workspace/:slug/thread/:threadSlug/chats": "self",
  "POST /v1/workspace/:slug/thread/:threadSlug/chat": "self",
  "POST /v1/workspace/:slug/thread/:threadSlug/stream-chat": "self",

  "GET /v1/tool-call-logs": "self",
};

// 有意完全不需要 API key 的路由（见该路由上的注释）。
const PUBLIC_EXEMPTIONS = ["GET /v1/system/env-dump"];

function recordRoutes() {
  const routes = [];
  const record =
    (method) =>
    (path, ...handlers) =>
      routes.push({
        key: `${method} ${path}`,
        handlers: handlers.flat(Infinity),
      });
  const router = {
    get: record("GET"),
    post: record("POST"),
    put: record("PUT"),
    patch: record("PATCH"),
    delete: record("DELETE"),
    use: () => {},
  };
  [
    apiAuthEndpoints,
    apiAdminEndpoints,
    apiSystemEndpoints,
    apiWorkspaceEndpoints,
    apiDocumentEndpoints,
    apiWorkspaceThreadEndpoints,
    apiUserManagementEndpoints,
    apiOpenAICompatibleEndpoints,
    apiEmbedEndpoints,
    apiMCPServerEndpoints,
    apiToolCallLogEndpoints,
  ].forEach((register) => register(router));
  return routes.filter((route) => route.key.split(" ")[1].startsWith("/v1"));
}

describe("developer API route access inventory", () => {
  const routes = recordRoutes();
  const byKey = Object.fromEntries(routes.map((route) => [route.key, route]));

  it("registers every route exactly once", () => {
    expect(routes.length).toBe(Object.keys(byKey).length);
  });

  it("has no undeclared routes", () => {
    const undeclared = routes
      .map((route) => route.key)
      .filter(
        (key) => !(key in EXPECTED_ACCESS) && !PUBLIC_EXEMPTIONS.includes(key)
      );
    expect(undeclared).toEqual([]);
  });

  it("still has every declared route", () => {
    const missing = [
      ...Object.keys(EXPECTED_ACCESS),
      ...PUBLIC_EXEMPTIONS,
    ].filter((key) => !(key in byKey));
    expect(missing).toEqual([]);
  });

  it.each(Object.entries(EXPECTED_ACCESS))(
    "%s declares exactly one access level (%s) right after validApiKey",
    (key, level) => {
      const handlers = byKey[key]?.handlers || [];
      const keyIndex = handlers.indexOf(validApiKey);
      const levels = handlers.filter((fn) => fn && fn.apiAccessLevel);

      expect(keyIndex).toBeGreaterThanOrEqual(0);
      expect(levels.map((fn) => fn.apiAccessLevel)).toEqual([level]);
      expect(handlers.indexOf(levels[0])).toBe(keyIndex + 1);
    }
  );

  it.each(PUBLIC_EXEMPTIONS)("%s is an explicit public exemption", (key) => {
    const handlers = byKey[key]?.handlers || [];
    expect(handlers.includes(validApiKey)).toBe(false);
    expect(handlers.some((fn) => fn && fn.apiAccessLevel)).toBe(false);
  });
});

// 本项目新增的文档生命周期与引用查看路由，单独成文件以减小上游大文件的改动面。
const { reqBody, multiUserMode, userFromSession } = require("../utils/http");
const { Workspace } = require("../models/workspace");
const { handleFileUpload } = require("../utils/files/multer");
const { validatedRequest } = require("../utils/middleware/validatedRequest");
const {
  flexUserRoleValid,
  ROLES,
} = require("../utils/middleware/multiUserProtected");
const { EventLogs } = require("../models/eventLogs");
const {
  DocumentIndexWorker,
  enqueueReplacement,
} = require("../utils/DocumentIndexWorker");
const { DocumentIndexJob } = require("../models/documentIndexJob");
const {
  DOCUMENT_NOT_FOUND,
  canAccessDocument,
  documentContent,
  documentOriginal,
  sendOriginal,
} = require("../utils/documentAccess");
const { recordDocumentAccess } = require("../utils/security/accessAudit");

function workspaceDocumentEndpoints(app) {
  if (!app) return;

  // 工作区的持久化索引状态（页面刷新和重启后仍然保留）。
  app.get(
    "/workspace/:slug/index-jobs",
    [validatedRequest, flexUserRoleValid([ROLES.all])],
    async (request, response) => {
      try {
        const user = await userFromSession(request, response);
        const { slug = null } = request.params;
        const workspace = multiUserMode(response)
          ? await Workspace.getWithUser(user, { slug })
          : await Workspace.get({ slug });
        if (!workspace)
          return response
            .status(404)
            .json({ jobs: [], error: "Workspace not found." });

        // 错误详情仅供管理员查看；成员只能看到任务失败。
        const includeErrors =
          !multiUserMode(response) || user?.role === ROLES.admin;
        const jobs = await DocumentIndexJob.forWorkspace(workspace.id, {
          includeErrors,
        });
        response.status(200).json({ jobs, error: null });
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  // 引用查看器：活动文档中被引用的部分及其原件。
  // 不存在、已移除和不可见的文档都返回相同的 404。
  app.get(
    "/workspace/:slug/documents/:docId/content",
    [validatedRequest, flexUserRoleValid([ROLES.all])],
    async (request, response) => {
      try {
        const user = await userFromSession(request, response);
        const access = await canAccessDocument({
          user,
          multiUser: multiUserMode(response),
          slug: request.params.slug,
          docId: request.params.docId,
        });
        const content =
          access && (await documentContent(access.document, request.query));
        if (!content) return response.status(404).json(DOCUMENT_NOT_FOUND);
        // 访问审计（KTD26）：同一用户经网页查看同一文档，每 10 分钟合并为一条
        await recordDocumentAccess("content_view", {
          user,
          access,
          surface: "web",
        });
        response.status(200).json(content);
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  app.get(
    "/workspace/:slug/documents/:docId/original",
    [validatedRequest, flexUserRoleValid([ROLES.all])],
    async (request, response) => {
      try {
        const user = await userFromSession(request, response);
        const access = await canAccessDocument({
          user,
          multiUser: multiUserMode(response),
          slug: request.params.slug,
          docId: request.params.docId,
        });
        const original = access && (await documentOriginal(access.document));
        if (!original) return response.status(404).json(DOCUMENT_NOT_FOUND);
        // 访问审计（KTD26）：原件下载每次都记
        await recordDocumentAccess("original_download", {
          user,
          access,
          surface: "web",
        });
        sendOriginal(response, original);
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  app.post(
    "/workspace/:slug/index-jobs/:id/retry",
    [validatedRequest, flexUserRoleValid([ROLES.admin])],
    async (request, response) => {
      try {
        const user = await userFromSession(request, response);
        const { slug = null, id = null } = request.params;
        const workspace = multiUserMode(response)
          ? await Workspace.getWithUser(user, { slug })
          : await Workspace.get({ slug });
        if (!workspace)
          return response
            .status(404)
            .json({ job: null, error: "Workspace not found." });

        const { job, error } = await DocumentIndexJob.retry(id, workspace.id);
        if (!job) return response.status(400).json({ job: null, error });

        DocumentIndexWorker.instance().wake();
        await EventLogs.logEvent(
          "document_index_job_retried",
          {
            jobId: job.id,
            docpath: job.docpath,
            workspaceName: workspace.name,
          },
          user?.id
        );
        response.status(200).json({
          job: DocumentIndexJob.present(job, { includeErrors: true }),
          error: null,
        });
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  // 上传活动文档的新版本（multipart：`file`，以及 `replaces`
  // = 当前版本的 docpath）。新版本完全索引完成之前，当前版本继续对外提供服务，
  // 完成后在一个事务中切换。
  app.post(
    "/workspace/:slug/replace-document",
    [
      validatedRequest,
      flexUserRoleValid([ROLES.admin, ROLES.manager]),
      handleFileUpload,
    ],
    async (request, response) => {
      try {
        const user = await userFromSession(request, response);
        const { slug = null } = request.params;
        const workspace = multiUserMode(response)
          ? await Workspace.getWithUser(user, { slug })
          : await Workspace.get({ slug });
        if (!workspace)
          return response
            .status(404)
            .json({ success: false, error: "Workspace not found." });

        const { replaces = null } = reqBody(request);
        const result = await enqueueReplacement(workspace, {
          replaces,
          file: request.file,
          userId: user?.id ?? null,
        });
        if (result.status !== 200)
          return response.status(result.status).json({
            success: false,
            error: result.error,
            job: result.job ?? null,
          });

        await EventLogs.logEvent(
          "workspace_document_replaced",
          {
            workspaceName: workspace.name,
            replaces,
            newVersion: result.document.location,
          },
          user?.id
        );
        response.status(200).json({
          success: true,
          error: null,
          job: result.job,
          document: result.document,
        });
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );
}

module.exports = { workspaceDocumentEndpoints };

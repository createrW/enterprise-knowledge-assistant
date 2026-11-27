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

function workspaceDocumentEndpoints(app) {
  if (!app) return;

  // Persistent indexing status of a workspace (survives page reloads and restarts).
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

        // Error details are for administrators; members only see that a job failed.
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

  // Citation viewer: the cited part of an active document, and its original file.
  // Missing, removed and invisible documents all answer the same 404.
  app.get(
    "/workspace/:slug/documents/:docId/content",
    [validatedRequest, flexUserRoleValid([ROLES.all])],
    async (request, response) => {
      try {
        const access = await canAccessDocument({
          user: await userFromSession(request, response),
          multiUser: multiUserMode(response),
          slug: request.params.slug,
          docId: request.params.docId,
        });
        const content =
          access && (await documentContent(access.document, request.query));
        if (!content) return response.status(404).json(DOCUMENT_NOT_FOUND);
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
        const access = await canAccessDocument({
          user: await userFromSession(request, response),
          multiUser: multiUserMode(response),
          slug: request.params.slug,
          docId: request.params.docId,
        });
        const original = access && (await documentOriginal(access.document));
        if (!original) return response.status(404).json(DOCUMENT_NOT_FOUND);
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

  // Upload a new version of an active document (multipart: `file`, and `replaces`
  // = docpath of the current version). The current version keeps answering until
  // the new one is fully indexed, then they are swapped in one transaction.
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

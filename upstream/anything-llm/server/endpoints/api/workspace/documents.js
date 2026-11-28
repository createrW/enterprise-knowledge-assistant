// 本项目新增的文档生命周期与引用查看 /v1 路由，单独成文件以减小上游大文件的改动面。
const { Workspace } = require("../../../models/workspace");
const { multiUserMode, reqBody } = require("../../../utils/http");
const {
  apiAccess,
  apiUser,
  isAdmin,
} = require("../../../utils/middleware/apiAccess");
const { enqueueReplacement } = require("../../../utils/DocumentIndexWorker");
const { handleAPIFileUpload } = require("../../../utils/files/multer");
const { DocumentIndexJob } = require("../../../models/documentIndexJob");
const { DocumentIndexWorker } = require("../../../utils/DocumentIndexWorker");
const {
  logApiEvent,
  apiAuditActor,
} = require("../../../utils/security/auditActor");
const { recordDocumentAccess } = require("../../../utils/security/accessAudit");
const {
  DOCUMENT_NOT_FOUND,
  canAccessDocument,
  documentContent,
  documentOriginal,
  sendOriginal,
} = require("../../../utils/documentAccess");

function apiWorkspaceDocumentEndpoints(app) {
  if (!app) return;

  app.post(
    "/v1/workspace/:slug/replace-document",
    [apiAccess.admin, handleAPIFileUpload],
    async (request, response) => {
      /*
      #swagger.tags = ['Workspaces']
      #swagger.description = 'Upload a new version of a document that is active in the workspace. The current version keeps answering until the new version is fully embedded in the background; they are then swapped atomically and the old vectors purged. Follow the returned job through the index-jobs endpoint.'
      #swagger.parameters['slug'] = {
          in: 'path',
          description: 'Unique slug of workspace',
          required: true,
          type: 'string'
      }
      #swagger.requestBody = {
        description: 'The new version as file upload, and the docpath of the version it replaces.',
        required: true,
        content: {
          "multipart/form-data": {
            schema: {
              type: 'object',
              required: ['file', 'replaces'],
              properties: {
                file: { type: 'string', format: 'binary' },
                replaces: { type: 'string', example: 'custom-documents/spec.txt-uuid.json' }
              }
            }
          }
        }
      }
      #swagger.responses[200] = {
        content: {
          "application/json": {
            schema: {
              type: 'object',
              example: {
                success: true,
                error: null,
                job: { id: 14, operation: "replace", status: "queued" },
                document: { id: "uuid", location: "custom-documents/spec-v2.txt-uuid.json" }
              }
            }
          }
        }
      }
      #swagger.responses[403] = {
        schema: {
          "$ref": "#/definitions/InvalidAPIKey"
        }
      }
      */
      try {
        const workspace = await Workspace.get({
          slug: String(request.params.slug),
        });
        if (!workspace)
          return response
            .status(404)
            .json({ success: false, error: "Workspace not found." });

        const { replaces = null } = reqBody(request);
        const result = await enqueueReplacement(workspace, {
          replaces,
          file: request.file,
          userId: apiUser(response)?.id ?? null,
        });
        if (result.status !== 200)
          return response.status(result.status).json({
            success: false,
            error: result.error,
            job: result.job ?? null,
          });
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

  app.post(
    "/v1/workspace/:slug/index-jobs/:id/retry",
    apiAccess.admin,
    async (request, response) => {
      /*
      #swagger.tags = ['Workspaces']
      #swagger.description = 'Retry a failed indexing job of a workspace. The job goes back to the queue with its attempts reset; follow it through the index-jobs endpoint. Only failed jobs can be retried.'
      #swagger.parameters['slug'] = {
          in: 'path',
          description: 'Unique slug of workspace',
          required: true,
          type: 'string'
      }
      #swagger.parameters['id'] = {
          in: 'path',
          description: 'Id of the failed indexing job',
          required: true,
          type: 'integer'
      }
      #swagger.responses[200] = {
        content: {
          "application/json": {
            schema: {
              type: 'object',
              example: {
                job: {
                  id: 12,
                  workspaceId: 1,
                  docpath: "custom-documents/handbook.pdf-uuid.json",
                  operation: "embed",
                  targetDocId: "uuid",
                  status: "queued",
                  attempts: 0,
                  maxAttempts: 3,
                  hasError: false
                },
                error: null
              }
            }
          }
        }
      }
      #swagger.responses[400] = {
        description: "The job does not exist in this workspace, is not failed, or its document is already being indexed.",
        content: {
          "application/json": {
            schema: {
              type: 'object',
              example: {
                job: null,
                error: "Only failed jobs can be retried."
              }
            }
          }
        }
      }
      #swagger.responses[404] = {
        description: "The workspace does not exist.",
        schema: {
          "$ref": "#/definitions/NotFound"
        }
      }
      #swagger.responses[403] = {
        schema: {
          "$ref": "#/definitions/InvalidAPIKey"
        }
      }
      */
      try {
        const workspace = await Workspace.get({
          slug: String(request.params.slug),
        });
        if (!workspace)
          return response
            .status(404)
            .json({ job: null, error: "Workspace not found." });

        const { job, error } = await DocumentIndexJob.retry(
          request.params.id,
          workspace.id
        );
        if (!job) return response.status(400).json({ job: null, error });

        DocumentIndexWorker.instance().wake();
        await logApiEvent(
          "document_index_job_retried",
          {
            jobId: job.id,
            docpath: job.docpath,
            workspaceName: workspace.name,
          },
          response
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

  app.get(
    "/v1/workspace/:slug/index-jobs",
    apiAccess.workspace,
    async (request, response) => {
      /*
      #swagger.tags = ['Workspaces']
      #swagger.description = 'Indexing jobs of a workspace (newest first): documents being embedded in the background, their status and attempts. Error details are only included for administrators.'
      #swagger.parameters['slug'] = {
          in: 'path',
          description: 'Unique slug of workspace',
          required: true,
          type: 'string'
      }
      #swagger.responses[200] = {
        content: {
          "application/json": {
            schema: {
              type: 'object',
              example: {
                jobs: [
                  {
                    id: 12,
                    workspaceId: 1,
                    docpath: "custom-documents/handbook.pdf-uuid.json",
                    operation: "embed",
                    targetDocId: "uuid",
                    status: "succeeded",
                    attempts: 1,
                    maxAttempts: 3,
                    hasError: false
                  }
                ],
                error: null
              }
            }
          }
        }
      }
      #swagger.responses[404] = {
        description: "The workspace or thread does not exist, or the API key's user cannot access it.",
        schema: {
          "$ref": "#/definitions/NotFound"
        }
      }
      #swagger.responses[403] = {
        schema: {
          "$ref": "#/definitions/InvalidAPIKey"
        }
      }
      */
      try {
        const jobs = await DocumentIndexJob.forWorkspace(
          response.locals.workspace.id,
          { includeErrors: !apiUser(response) || isAdmin(apiUser(response)) }
        );
        response.status(200).json({ jobs, error: null });
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  app.get(
    "/v1/workspace/:slug/documents/:docId/content",
    apiAccess.workspace,
    async (request, response) => {
      /*
      #swagger.tags = ['Workspaces']
      #swagger.description = 'The part of an active workspace document a citation points to. Paged documents (PDF) return the page(s) the cited chunk spans; other documents a window of text around it. Pass the chunkStart and chunkEnd of a citation to get the highlight offsets (relative to window.text). A document that is missing, removed or not in this workspace answers 404.'
      #swagger.parameters['slug'] = {
          in: 'path',
          description: 'Unique slug of workspace',
          required: true,
          type: 'string'
      }
      #swagger.parameters['docId'] = {
          in: 'path',
          description: 'docId of the cited document (from the citation)',
          required: true,
          type: 'string'
      }
      #swagger.parameters['chunkStart'] = {
          in: 'query',
          description: 'chunkStart of the citation',
          required: false,
          type: 'integer'
      }
      #swagger.parameters['chunkEnd'] = {
          in: 'query',
          description: 'chunkEnd of the citation',
          required: false,
          type: 'integer'
      }
      #swagger.parameters['page'] = {
          in: 'query',
          description: 'Page to show when no chunk is given (paged documents)',
          required: false,
          type: 'integer'
      }
      #swagger.responses[200] = {
        content: {
          "application/json": {
            schema: {
              type: 'object',
              example: {
                document: {
                  docId: "uuid",
                  title: "handbook.pdf",
                  original: { type: "pdf" }
                },
                window: {
                  text: "Text of page 2 ...",
                  start: 1180,
                  end: 2310,
                  length: 3480,
                  pages: { from: 2, to: 2 },
                  highlight: { start: 120, end: 980 }
                }
              }
            }
          }
        }
      }
      #swagger.responses[404] = {
        description: "The document does not exist, is not active in the workspace, or the API key's user cannot access the workspace.",
        schema: {
          "$ref": "#/definitions/NotFound"
        }
      }
      #swagger.responses[403] = {
        schema: {
          "$ref": "#/definitions/InvalidAPIKey"
        }
      }
      */
      try {
        const access = await canAccessDocument({
          user: apiUser(response),
          multiUser: multiUserMode(response),
          slug: request.params.slug,
          docId: request.params.docId,
        });
        const content =
          access && (await documentContent(access.document, request.query));
        if (!content) return response.status(404).json(DOCUMENT_NOT_FOUND);
        // 访问审计（KTD26）
        await recordDocumentAccess("content_view", {
          user: apiUser(response),
          access,
          surface: "v1",
          keyPrefix: apiAuditActor(response).apiKeyPrefix,
        });
        response.status(200).json(content);
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );

  app.get(
    "/v1/workspace/:slug/documents/:docId/original",
    apiAccess.workspace,
    async (request, response) => {
      /*
      #swagger.tags = ['Workspaces']
      #swagger.description = 'Download the original uploaded file of an active workspace document. Always sent as an attachment with X-Content-Type-Options: nosniff. A document that is missing, removed, not in this workspace or without a kept original answers 404.'
      #swagger.parameters['slug'] = {
          in: 'path',
          description: 'Unique slug of workspace',
          required: true,
          type: 'string'
      }
      #swagger.parameters['docId'] = {
          in: 'path',
          description: 'docId of the cited document (from the citation)',
          required: true,
          type: 'string'
      }
      #swagger.responses[200] = {
        description: 'The original file (Content-Disposition: attachment).'
      }
      #swagger.responses[404] = {
        description: "The document or its original does not exist, the document is not active in the workspace, or the API key's user cannot access the workspace.",
        schema: {
          "$ref": "#/definitions/NotFound"
        }
      }
      #swagger.responses[403] = {
        schema: {
          "$ref": "#/definitions/InvalidAPIKey"
        }
      }
      */
      try {
        const access = await canAccessDocument({
          user: apiUser(response),
          multiUser: multiUserMode(response),
          slug: request.params.slug,
          docId: request.params.docId,
        });
        const original = access && (await documentOriginal(access.document));
        if (!original) return response.status(404).json(DOCUMENT_NOT_FOUND);
        // 访问审计（KTD26）
        await recordDocumentAccess("original_download", {
          user: apiUser(response),
          access,
          surface: "v1",
          keyPrefix: apiAuditActor(response).apiKeyPrefix,
        });
        sendOriginal(response, original);
      } catch (e) {
        console.error(e.message, e);
        response.sendStatus(500).end();
      }
    }
  );
}

module.exports = { apiWorkspaceDocumentEndpoints };

import { API_BASE, fullApiUrl } from "@/utils/constants";
import { baseHeaders, safeJsonParse } from "@/utils/request";
import { fetchEventSource } from "@microsoft/fetch-event-source";
import WorkspaceThread from "@/models/workspaceThread";
import { v4 } from "uuid";
import { ABORT_STREAM_EVENT } from "@/utils/chat";
import { modelRefusalMessage } from "@/utils/chat/modelChoice";

/**
 * File name from a Content-Disposition header (RFC 6266, UTF-8 `filename*` first).
 * @param {string|null} header
 * @returns {string|null}
 */
function filenameFromDisposition(header = null) {
  if (!header) return null;
  const encoded = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (encoded) {
    try {
      return decodeURIComponent(encoded[1]);
    } catch {
      // fall through to the plain filename
    }
  }
  return header.match(/filename="([^"]+)"/i)?.[1] || null;
}

const Workspace = {
  workspaceOrderStorageKey: "anythingllm-workspace-order",
  /** The maximum percentage of the context window that can be used for attachments */
  maxContextWindowLimit: 0.8,

  new: async function (data = {}) {
    const { workspace, message } = await fetch(`${API_BASE}/workspace/new`, {
      method: "POST",
      body: JSON.stringify(data),
      headers: baseHeaders(),
    })
      .then((res) => res.json())
      .catch((e) => {
        return { workspace: null, message: e.message };
      });

    return { workspace, message };
  },
  update: async function (slug, data = {}) {
    const {
      workspace,
      message,
      code = null,
      params = null,
    } = await fetch(`${API_BASE}/workspace/${slug}/update`, {
      method: "POST",
      body: JSON.stringify(data),
      headers: baseHeaders(),
    })
      .then((res) => res.json())
      .catch((e) => {
        return { workspace: null, message: e.message };
      });

    // `code` (with `params`) identifies refusals the UI can explain in its language.
    return { workspace, message, code, params };
  },
  modifyEmbeddings: async function (slug, changes = {}) {
    const { workspace, message } = await fetch(
      `${API_BASE}/workspace/${slug}/update-embeddings`,
      {
        method: "POST",
        body: JSON.stringify(changes), // contains 'adds' and 'removes' keys that are arrays of filepaths
        headers: baseHeaders(),
      }
    )
      .then((res) => res.json())
      .catch((e) => {
        return { workspace: null, message: e.message };
      });

    return { workspace, message };
  },
  /**
   * Persistent indexing jobs of a workspace, newest first. Survives reloads and
   * server restarts (the live progress stream does not).
   * @returns {Promise<object[]|null>} null when the request failed (not an empty list)
   */
  indexJobs: async function (slug) {
    return fetch(`${API_BASE}/workspace/${slug}/index-jobs`, {
      headers: baseHeaders(),
    })
      .then((res) => {
        if (!res.ok) throw new Error(res.statusText || "Error listing jobs.");
        return res.json();
      })
      .then((res) => res?.jobs || [])
      .catch(() => null);
  },
  retryIndexJob: async function (slug, jobId) {
    return fetch(`${API_BASE}/workspace/${slug}/index-jobs/${jobId}/retry`, {
      method: "POST",
      headers: baseHeaders(),
    })
      .then((res) => res.json())
      .catch((e) => ({ job: null, error: e.message }));
  },
  /**
   * Upload a new version of an active document. The current version keeps
   * answering until the new one is indexed; then they are swapped.
   * @param {string} slug
   * @param {string} replaces - docpath of the current version
   * @param {File} file
   */
  replaceDocument: async function (slug, replaces, file) {
    const formData = new FormData();
    formData.append("replaces", replaces);
    formData.append("file", file, file.name);
    return fetch(`${API_BASE}/workspace/${slug}/replace-document`, {
      method: "POST",
      body: formData,
      headers: baseHeaders(),
    })
      .then((res) => res.json())
      .catch((e) => ({ success: false, error: e.message }));
  },
  /**
   * Models members may pick for this workspace's chats (`models`, with the
   * default marked), plus the allowlist and configured providers for editing it.
   * @param {string} slug
   * @returns {Promise<{default: object|null, models: object[], allowlist: object[], providers: string[]}|null>}
   */
  models: async function (slug) {
    return fetch(`${API_BASE}/workspace/${slug}/models`, {
      headers: baseHeaders(),
    })
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null);
  },
  /**
   * The part of an active document a citation points to: its page(s), or a
   * window of text, with the cited chunk's position (`window.highlight`).
   * @param {string} slug
   * @param {string} docId
   * @param {{chunkStart?: number, chunkEnd?: number, page?: number}} cite
   * @returns {Promise<{status: number, content: object|null}>} status 0 when the request failed
   */
  documentContent: async function (slug, docId, cite = {}) {
    const query = new URLSearchParams(
      Object.entries(cite)
        .filter(([, value]) => Number.isInteger(value))
        .map(([key, value]) => [key, String(value)])
    );
    return fetch(
      `${API_BASE}/workspace/${slug}/documents/${encodeURIComponent(docId)}/content?${query}`,
      { headers: baseHeaders() }
    )
      .then(async (res) => ({
        status: res.status,
        content: res.ok ? await res.json() : null,
      }))
      .catch(() => ({ status: 0, content: null }));
  },
  /**
   * The original uploaded file of an active document.
   * @param {string} slug
   * @param {string} docId
   * @returns {Promise<{status: number, blob: Blob|null, filename: string|null}>} status 0 when the request failed
   */
  documentOriginal: async function (slug, docId) {
    return fetch(
      `${API_BASE}/workspace/${slug}/documents/${encodeURIComponent(docId)}/original`,
      { headers: baseHeaders() }
    )
      .then(async (res) => ({
        status: res.status,
        blob: res.ok ? await res.blob() : null,
        filename: res.ok
          ? filenameFromDisposition(res.headers.get("Content-Disposition"))
          : null,
      }))
      .catch(() => ({ status: 0, blob: null, filename: null }));
  },
  removeQueuedEmbedding: async function (slug, filename) {
    return fetch(`${API_BASE}/workspace/${slug}/embed-queue`, {
      method: "DELETE",
      body: JSON.stringify({ filename }),
      headers: baseHeaders(),
    })
      .then((res) => res.json())
      .catch(() => ({ success: false }));
  },
  chatHistory: async function (slug) {
    const history = await fetch(`${API_BASE}/workspace/${slug}/chats`, {
      method: "GET",
      headers: baseHeaders(),
    })
      .then((res) => res.json())
      .then((res) => res.history || [])
      .catch(() => []);
    return history;
  },
  /**
   * Export a workspace or thread's chat as a server-generated branded PDF.
   * @param {string} slug - Workspace slug
   * @param {string|null} threadSlug - Thread slug, or null for the default workspace chat
   * @returns {Promise<Blob|null>} The PDF blob, or null on failure
   */
  exportChatsToType: async function (slug, threadSlug = null, type = "pdf") {
    return await fetch(`${API_BASE}/export-chat/${type}`, {
      method: "POST",
      headers: baseHeaders(),
      body: JSON.stringify({ workspaceSlug: slug, threadSlug }),
    })
      .then((res) => {
        if (!res.ok) throw new Error("Failed to export chat.");
        return res.blob();
      })
      .catch(() => null);
  },
  updateChatFeedback: async function (chatId, slug, feedback) {
    const result = await fetch(
      `${API_BASE}/workspace/${slug}/chat-feedback/${chatId}`,
      {
        method: "POST",
        headers: baseHeaders(),
        body: JSON.stringify({ feedback }),
      }
    )
      .then((res) => res.ok)
      .catch(() => false);
    return result;
  },

  deleteChats: async function (slug = "", chatIds = []) {
    return await fetch(`${API_BASE}/workspace/${slug}/delete-chats`, {
      method: "DELETE",
      headers: baseHeaders(),
      body: JSON.stringify({ chatIds }),
    })
      .then((res) => {
        if (res.ok) return true;
        throw new Error("Failed to delete chats.");
      })
      .catch((e) => {
        console.log(e);
        return false;
      });
  },
  deleteEditedChats: async function (slug = "", threadSlug = "", startingId) {
    if (!!threadSlug)
      return this.threads._deleteEditedChats(slug, threadSlug, startingId);
    return this._deleteEditedChats(slug, startingId);
  },
  updateChat: async function (
    slug = "",
    threadSlug = "",
    chatId,
    newText,
    role = "assistant"
  ) {
    if (!!threadSlug)
      return this.threads._updateChat(slug, threadSlug, chatId, newText, role);
    return this._updateChat(slug, chatId, newText, role);
  },
  multiplexStream: async function ({
    workspaceSlug,
    threadSlug = null,
    prompt,
    chatHandler,
    attachments = [],
    reasoningEffort = null,
    model = null,
  }) {
    if (!!threadSlug)
      return this.threads.streamChat(
        { workspaceSlug, threadSlug },
        prompt,
        chatHandler,
        attachments,
        reasoningEffort,
        model
      );
    return this.streamChat(
      { slug: workspaceSlug },
      prompt,
      chatHandler,
      attachments,
      reasoningEffort,
      model
    );
  },
  streamChat: async function (
    { slug },
    message,
    handleChat,
    attachments = [],
    reasoningEffort = null,
    model = null
  ) {
    const ctrl = new AbortController();

    // Listen for the ABORT_STREAM_EVENT key to be emitted by the client
    // to early abort the streaming response. On abort we send a special `stopGeneration`
    // event to be handled which resets the UI for us to be able to send another message.
    // The backend response abort handling is done in each LLM's handleStreamResponse.
    const onAbortStream = () => {
      ctrl.abort();
      handleChat({ id: v4(), type: "stopGeneration" });
    };
    window.addEventListener(ABORT_STREAM_EVENT, onAbortStream);

    try {
      await fetchEventSource(`${API_BASE}/workspace/${slug}/stream-chat`, {
        method: "POST",
        body: JSON.stringify({
          message,
          attachments,
          reasoningEffort,
          ...(model ? { model } : {}),
        }),
        headers: baseHeaders(),
        signal: ctrl.signal,
        openWhenHidden: true,
        async onopen(response) {
          if (response.ok) {
            return; // everything's good
          } else if (
            response.status >= 400 &&
            response.status < 500 &&
            response.status !== 429
          ) {
            const refusedModel = await modelRefusalMessage(response, slug);
            handleChat({
              id: v4(),
              type: "abort",
              textResponse: null,
              sources: [],
              close: true,
              error:
                refusedModel ??
                `An error occurred while streaming response. Code ${response.status}`,
            });
            ctrl.abort();
            throw new Error("Invalid Status code response.");
          } else {
            handleChat({
              id: v4(),
              type: "abort",
              textResponse: null,
              sources: [],
              close: true,
              error: `An error occurred while streaming response. Unknown Error.`,
            });
            ctrl.abort();
            throw new Error("Unknown error");
          }
        },
        async onmessage(msg) {
          const chatResult = safeJsonParse(msg.data, null);
          if (chatResult) handleChat(chatResult);
        },
        onerror(err) {
          handleChat({
            id: v4(),
            type: "abort",
            textResponse: null,
            sources: [],
            close: true,
            error: `An error occurred while streaming response. ${err.message}`,
          });
          ctrl.abort();
          throw new Error();
        },
      });
    } finally {
      window.removeEventListener(ABORT_STREAM_EVENT, onAbortStream);
    }
  },
  all: async function () {
    const workspaces = await fetch(`${API_BASE}/workspaces`, {
      method: "GET",
      headers: baseHeaders(),
    })
      .then((res) => res.json())
      .then((res) => res.workspaces || [])
      .catch(() => []);

    return workspaces;
  },
  bySlug: async function (slug = "") {
    const workspace = await fetch(`${API_BASE}/workspace/${slug}`, {
      headers: baseHeaders(),
    })
      .then((res) => res.json())
      .then((res) => res.workspace)
      .catch(() => null);
    return workspace;
  },
  /**
   * Fetches the capabilities of the workspace's current LLM model.
   * @param {string} slug - Workspace slug
   * @returns {Promise<{reasoning: 'unknown' | boolean, reasoningOptions: string[]}>}
   */
  llmCapabilities: async function (slug = "") {
    const capabilities = await fetch(
      `${API_BASE}/workspace/${slug}/llm-capabilities`,
      { headers: baseHeaders() }
    )
      .then((res) => res.json())
      .then((res) => res.capabilities)
      .catch(() => null);
    return capabilities ?? { reasoning: "unknown", reasoningOptions: [] };
  },
  delete: async function (slug) {
    const result = await fetch(`${API_BASE}/workspace/${slug}`, {
      method: "DELETE",
      headers: baseHeaders(),
    })
      .then((res) => res.ok)
      .catch(() => false);

    return result;
  },
  wipeVectorDb: async function (slug) {
    return await fetch(`${API_BASE}/workspace/${slug}/reset-vector-db`, {
      method: "DELETE",
      headers: baseHeaders(),
    })
      .then((res) => res.ok)
      .catch(() => false);
  },
  uploadFile: async function (slug, formData) {
    const response = await fetch(`${API_BASE}/workspace/${slug}/upload`, {
      method: "POST",
      body: formData,
      headers: baseHeaders(),
    });

    const data = await response.json();
    return { response, data };
  },
  parseFile: async function (slug, formData) {
    const response = await fetch(`${API_BASE}/workspace/${slug}/parse`, {
      method: "POST",
      body: formData,
      headers: baseHeaders(),
    });

    const data = await response.json();
    return { response, data };
  },

  getParsedFiles: async function (slug, threadSlug = null) {
    const basePath = new URL(`${fullApiUrl()}/workspace/${slug}/parsed-files`);
    if (threadSlug) basePath.searchParams.set("threadSlug", threadSlug);
    const response = await fetch(basePath, {
      method: "GET",
      headers: baseHeaders(),
    });

    const data = await response.json();
    return data;
  },
  uploadLink: async function (slug, link) {
    const response = await fetch(`${API_BASE}/workspace/${slug}/upload-link`, {
      method: "POST",
      body: JSON.stringify({ link }),
      headers: baseHeaders(),
    });

    const data = await response.json();
    return { response, data };
  },

  getSuggestedMessages: async function (slug) {
    return await fetch(`${API_BASE}/workspace/${slug}/suggested-messages`, {
      method: "GET",
      cache: "no-cache",
      headers: baseHeaders(),
    })
      .then((res) => {
        if (!res.ok) throw new Error("Could not fetch suggested messages.");
        return res.json();
      })
      .then((res) => res.suggestedMessages)
      .catch((e) => {
        console.error(e);
        return null;
      });
  },
  setSuggestedMessages: async function (slug, messages) {
    return fetch(`${API_BASE}/workspace/${slug}/suggested-messages`, {
      method: "POST",
      headers: baseHeaders(),
      body: JSON.stringify({ messages }),
    })
      .then((res) => {
        if (!res.ok) {
          throw new Error(
            res.statusText || "Error setting suggested messages."
          );
        }
        return { success: true, ...res.json() };
      })
      .catch((e) => {
        console.error(e);
        return { success: false, error: e.message };
      });
  },
  setPinForDocument: async function (slug, docPath, pinStatus) {
    return fetch(`${API_BASE}/workspace/${slug}/update-pin`, {
      method: "POST",
      headers: baseHeaders(),
      body: JSON.stringify({ docPath, pinStatus }),
    })
      .then((res) => {
        if (!res.ok) {
          throw new Error(
            res.statusText || "Error setting pin status for document."
          );
        }
        return true;
      })
      .catch((e) => {
        console.error(e);
        return false;
      });
  },
  ttsMessage: async function (slug, chatId) {
    return await fetch(`${API_BASE}/workspace/${slug}/tts/${chatId}`, {
      method: "GET",
      cache: "no-cache",
      headers: baseHeaders(),
    })
      .then((res) => {
        if (res.ok && res.status !== 204) return res.blob();
        throw new Error("Failed to fetch TTS.");
      })
      .then((blob) => (blob ? URL.createObjectURL(blob) : null))
      .catch(() => {
        return null;
      });
  },
  _updateChat: async function (slug = "", chatId, newText, role = "assistant") {
    return await fetch(`${API_BASE}/workspace/${slug}/update-chat`, {
      method: "POST",
      headers: baseHeaders(),
      body: JSON.stringify({ chatId, newText, role }),
    })
      .then((res) => {
        if (res.ok) return true;
        throw new Error("Failed to update chat.");
      })
      .catch((e) => {
        console.log(e);
        return false;
      });
  },
  _deleteEditedChats: async function (slug = "", startingId) {
    return await fetch(`${API_BASE}/workspace/${slug}/delete-edited-chats`, {
      method: "DELETE",
      headers: baseHeaders(),
      body: JSON.stringify({ startingId }),
    })
      .then((res) => {
        if (res.ok) return true;
        throw new Error("Failed to delete chats.");
      })
      .catch((e) => {
        console.log(e);
        return false;
      });
  },
  deleteChat: async (chatId) => {
    return await fetch(`${API_BASE}/workspace/workspace-chats/${chatId}`, {
      method: "PUT",
      headers: baseHeaders(),
    })
      .then((res) => res.json())
      .catch((e) => {
        console.error(e);
        return { success: false, error: e.message };
      });
  },
  forkThread: async function (slug = "", threadSlug = null, chatId = null) {
    return await fetch(`${API_BASE}/workspace/${slug}/thread/fork`, {
      method: "POST",
      headers: baseHeaders(),
      body: JSON.stringify({ threadSlug, chatId }),
    })
      .then((res) => {
        if (!res.ok) throw new Error("Failed to fork thread.");
        return res.json();
      })
      .then((data) => data.newThreadSlug)
      .catch((e) => {
        console.error("Error forking thread:", e);
        return null;
      });
  },
  /**
   * Uploads and embeds a single file in a single call into a workspace
   * @param {string} slug - workspace slug
   * @param {FormData} formData
   * @returns {Promise<{response: {ok: boolean}, data: {success: boolean, error: string|null, document: {id: string, location:string}|null}}>}
   */
  uploadAndEmbedFile: async function (slug, formData) {
    const response = await fetch(
      `${API_BASE}/workspace/${slug}/upload-and-embed`,
      {
        method: "POST",
        body: formData,
        headers: baseHeaders(),
      }
    );

    const data = await response.json();
    return { response, data };
  },

  deleteParsedFiles: async function (slug, fileIds = []) {
    const response = await fetch(
      `${API_BASE}/workspace/${slug}/delete-parsed-files`,
      {
        method: "DELETE",
        headers: baseHeaders(),
        body: JSON.stringify({ fileIds }),
      }
    );
    return response.ok;
  },

  embedParsedFile: async function (slug, fileId) {
    const response = await fetch(
      `${API_BASE}/workspace/${slug}/embed-parsed-file/${fileId}`,
      {
        method: "POST",
        headers: baseHeaders(),
      }
    );

    const data = await response.json();
    return { response, data };
  },

  /**
   * Moves parsed files into custom-documents so they can be queued for embedding.
   * @param {string} slug - workspace slug
   * @param {number[]} fileIds - parsed file ids
   * @returns {Promise<{locations: (string|null)[]}>} document locations index-aligned with fileIds, null if the move failed
   */
  moveParsedFiles: async function (slug, fileIds = []) {
    return fetch(`${API_BASE}/workspace/${slug}/move-parsed-files`, {
      method: "POST",
      body: JSON.stringify({ fileIds }),
      headers: baseHeaders(),
    })
      .then((res) => res.json())
      .catch(() => ({ locations: fileIds.map(() => null) }));
  },

  /**
   * Deletes and un-embeds a single file in a single call from a workspace
   * @param {string} slug - workspace slug
   * @param {string} documentLocation - location of file eg: custom-documents/my-file-uuid.json
   * @returns {Promise<boolean>}
   */
  deleteAndUnembedFile: async function (slug, documentLocation) {
    const response = await fetch(
      `${API_BASE}/workspace/${slug}/remove-and-unembed`,
      {
        method: "DELETE",
        body: JSON.stringify({ documentLocation }),
        headers: baseHeaders(),
      }
    );
    return response.ok;
  },

  /**
   * Reorders workspaces in the UI via localstorage on client side.
   * @param {string[]} workspaceIds - array of workspace ids to reorder
   * @returns {boolean}
   */
  storeWorkspaceOrder: function (workspaceIds = []) {
    try {
      localStorage.setItem(
        this.workspaceOrderStorageKey,
        JSON.stringify(workspaceIds)
      );
      return true;
    } catch (error) {
      console.error("Error reordering workspaces:", error);
      return false;
    }
  },

  /**
   * Orders workspaces based on the order preference stored in localstorage
   * @param {Array} workspaces - array of workspace JSON objects
   * @returns {Array} - ordered workspaces
   */
  orderWorkspaces: function (workspaces = []) {
    const workspaceOrderPreference =
      safeJsonParse(localStorage.getItem(this.workspaceOrderStorageKey)) || [];
    if (workspaceOrderPreference.length === 0) return workspaces;
    const orderedWorkspaces = Array.from(workspaces);
    orderedWorkspaces.sort(
      (a, b) =>
        workspaceOrderPreference.indexOf(a.id) -
        workspaceOrderPreference.indexOf(b.id)
    );
    return orderedWorkspaces;
  },

  /**
   * Searches for workspaces and threads
   * @param {string} searchTerm
   * @returns {Promise<{workspaces: [{slug: string, name: string}], threads: [{slug: string, name: string, workspace: {slug: string, name: string}}]}}>}
   */
  searchWorkspaceOrThread: async function (searchTerm) {
    const response = await fetch(`${API_BASE}/workspace/search`, {
      method: "POST",
      headers: baseHeaders(),
      body: JSON.stringify({ searchTerm }),
    })
      .then((res) => res.json())
      .catch((e) => {
        console.error(e);
        return { workspaces: [], threads: [] };
      });
    return response;
  },

  /**
   * Checks if the agent command is available for a workspace
   * by checking if the workspace's agent provider supports native tool calling.
   *
   * This can be model specific or enabled via ENV flag.
   * @param {string} slug - workspace slug
   * @returns {Promise<{showAgentCommand: boolean}>}
   */
  agentCommandAvailable: async function (slug = null) {
    if (!slug) return { showAgentCommand: true };
    return await fetch(
      `${API_BASE}/workspace/${slug}/is-agent-command-available`,
      { headers: baseHeaders() }
    )
      .then((res) => res.json())
      .catch((e) => {
        console.error(e);
        return { showAgentCommand: true };
      });
  },

  threads: WorkspaceThread,
};

export default Workspace;

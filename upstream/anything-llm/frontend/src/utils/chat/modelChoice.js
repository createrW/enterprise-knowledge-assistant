import i18n from "@/i18n";
import { safeJsonParse } from "@/utils/request";

const STORAGE_KEY = "anythingllm_workspace_model_choice";

/**
 * Fired when the server refused the picked model (it is no longer allowed).
 * detail: { workspaceSlug, allowedModels }
 */
export const MODEL_NOT_ALLOWED_EVENT = "workspace-model-not-allowed";

/**
 * The model a member picked for a workspace from its allowlist. It is kept in
 * this browser only, per workspace, and never written to the workspace, so it
 * changes nobody else's chats. Without a pick the workspace default answers.
 */
function readMap() {
  try {
    return safeJsonParse(localStorage.getItem(STORAGE_KEY) || "{}", {});
  } catch {
    return {};
  }
}

/** @returns {{provider: string, model: string}|null} */
export function getModelChoice(workspaceSlug) {
  if (!workspaceSlug) return null;
  const choice = readMap()[workspaceSlug];
  return choice?.provider && choice?.model ? choice : null;
}

/** @param {{provider: string, model: string}|null} choice - null goes back to the default */
export function setModelChoice(workspaceSlug, choice = null) {
  if (!workspaceSlug) return;
  try {
    const map = readMap();
    if (choice)
      map[workspaceSlug] = { provider: choice.provider, model: choice.model };
    else delete map[workspaceSlug];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {}
}

export function sameModel(a, b) {
  return !!a && !!b && a.provider === b.provider && a.model === b.model;
}

/**
 * Explain a refused chat stream when the picked model is no longer allowed: the
 * pick is dropped (the next message uses the default model) and listeners are
 * told, so the picker can refresh. Returns the message to show, or null when
 * the refusal had another cause.
 * @param {Response} response - the stream's opening response
 * @param {string} workspaceSlug
 * @returns {Promise<string|null>}
 */
export async function modelRefusalMessage(response, workspaceSlug) {
  if (response.status !== 403) return null;
  const body = await response
    .clone()
    .json()
    .catch(() => null);
  if (!Array.isArray(body?.allowedModels)) return null;
  setModelChoice(workspaceSlug, null);
  window.dispatchEvent(
    new CustomEvent(MODEL_NOT_ALLOWED_EVENT, {
      detail: { workspaceSlug, allowedModels: body.allowedModels },
    })
  );
  return i18n.t("chat_window.model.not_allowed");
}

import i18n from "@/i18n";
import { safeJsonParse, userFromStorage } from "@/utils/request";

const STORAGE_PREFIX = "anythingllm_workspace_model_choice";

/**
 * 存储键带上用户标识：同一浏览器换人登录时不会沿用上一个人的选择（U7，frontend-9）。
 * 单用户模式没有用户，使用固定后缀。
 */
function storageKey() {
  const userId = userFromStorage()?.id;
  return `${STORAGE_PREFIX}:${userId ?? "single"}`;
}

/** 所选模型变化时触发（detail: { workspaceSlug }），让所有选择器显示同一份选择。 */
export const MODEL_CHOICE_CHANGED_EVENT = "workspace-model-choice-changed";

/**
 * 服务端拒绝了所选模型（该模型已不再被允许）时触发。
 * detail: { workspaceSlug, allowedModels }
 */
export const MODEL_NOT_ALLOWED_EVENT = "workspace-model-not-allowed";

/**
 * 成员从工作区白名单中为该工作区选择的模型。它只保存在
 * 当前浏览器中、按工作区区分，不会写入工作区，
 * 因此不会改变其他人的对话。未选择时由工作区默认模型应答。
 */
function readMap() {
  try {
    return safeJsonParse(localStorage.getItem(storageKey()) || "{}", {});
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

/** @param {{provider: string, model: string}|null} choice - null 表示恢复为默认模型 */
export function setModelChoice(workspaceSlug, choice = null) {
  if (!workspaceSlug) return;
  try {
    const map = readMap();
    if (choice)
      map[workspaceSlug] = { provider: choice.provider, model: choice.model };
    else delete map[workspaceSlug];
    localStorage.setItem(storageKey(), JSON.stringify(map));
  } catch {}
  // 显示与发送都从同一份存储读取：通知其他选择器实例重新读取。
  window.dispatchEvent(
    new CustomEvent(MODEL_CHOICE_CHANGED_EVENT, { detail: { workspaceSlug } })
  );
}

export function sameModel(a, b) {
  return !!a && !!b && a.provider === b.provider && a.model === b.model;
}

/**
 * 所选模型不再被允许而导致聊天流被拒绝时给出说明：
 * 丢弃该选择（下一条消息使用默认模型）并通知监听方，
 * 以便选择器刷新。返回要显示的消息；
 * 若拒绝另有原因则返回 null。
 * @param {Response} response - 流的起始响应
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

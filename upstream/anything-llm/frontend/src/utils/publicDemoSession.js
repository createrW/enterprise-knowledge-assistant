import System from "@/models/system";
import paths from "@/utils/paths";
import {
  AUTH_TIMESTAMP,
  AUTH_TOKEN,
  AUTH_USER,
  LAST_VISITED_WORKSPACE,
  USER_PROMPT_INPUT_MAP,
} from "@/utils/constants";

/**
 * 公开演示沙箱（CKB_PUBLIC_DEMO=1）下的一键角色登录与角色切换：
 * 清理上一角色的本地会话草稿并直接跳转到目标角色的首选部门工作区。
 */
export async function activatePublicDemoSession(username) {
  const result = await System.publicDemoLogin(username);
  if (!result?.valid || !result.token || !result.user) {
    return {
      ok: false,
      message: result?.message || "Could not switch demo role.",
    };
  }
  window.localStorage.setItem(AUTH_USER, JSON.stringify(result.user));
  window.localStorage.setItem(AUTH_TOKEN, result.token);
  window.localStorage.setItem(AUTH_TIMESTAMP, String(Number(new Date())));
  window.localStorage.removeItem(LAST_VISITED_WORKSPACE);
  window.localStorage.removeItem(USER_PROMPT_INPUT_MAP);
  const destination = result.targetWorkspace
    ? paths.workspace.chat(result.targetWorkspace)
    : paths.home();
  window.location.replace(destination);
  return { ok: true };
}

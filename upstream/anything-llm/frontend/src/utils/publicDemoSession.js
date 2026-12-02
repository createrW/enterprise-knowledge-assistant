import System from "@/models/system";
import paths from "@/utils/paths";
import {
  AUTH_TIMESTAMP,
  AUTH_TOKEN,
  AUTH_USER,
  LAST_VISITED_WORKSPACE,
  USER_PROMPT_INPUT_MAP,
} from "@/utils/constants";

const VISITOR_ID_KEY = "ckb_public_demo_visitor_id";

function getOrCreateVisitorId() {
  try {
    const existing = window.localStorage.getItem(VISITOR_ID_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) return existing;
    const generated =
      typeof window.crypto?.randomUUID === "function"
        ? window.crypto.randomUUID()
        : `v_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem(VISITOR_ID_KEY, generated);
    return generated;
  } catch {
    return null;
  }
}

/**
 * 公开演示沙箱（CKB_PUBLIC_DEMO=1）下的一键角色登录与角色切换：
 * 携带浏览器级 visitorId，使服务端按访客隔离临时员工账号，并保留本地工作区草稿清理。
 */
export async function activatePublicDemoSession(username) {
  const visitorId = getOrCreateVisitorId();
  const result = await System.publicDemoLogin(username, visitorId);
  if (!result?.valid || !result.token || !result.user) {
    return {
      ok: false,
      message: result?.message || "Could not switch demo role.",
    };
  }
  if (result.visitorId) {
    try {
      window.localStorage.setItem(VISITOR_ID_KEY, result.visitorId);
    } catch {}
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

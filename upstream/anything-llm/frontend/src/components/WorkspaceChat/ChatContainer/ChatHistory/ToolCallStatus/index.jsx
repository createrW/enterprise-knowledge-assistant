import { useTranslation } from "react-i18next";
import {
  CheckCircle,
  CircleNotch,
  Clock,
  Hourglass,
  Key,
  LinkBreak,
  Prohibit,
  WarningCircle,
  XCircle,
} from "@phosphor-icons/react";
import { openToolCredentials } from "@/utils/chat/toolCalls";
import { userFromStorage } from "@/utils/request";
import paths from "@/utils/paths";

/** 工具调用各状态的外观；含义始终由标签表达，而不是颜色。 */
const STATUS_STYLES = {
  running: {
    icon: CircleNotch,
    spin: true,
    tone: "text-sky-300 light:text-sky-700",
  },
  awaiting_approval: {
    icon: Clock,
    tone: "text-amber-300 light:text-amber-700",
  },
  succeeded: { icon: CheckCircle, tone: "text-green-400 light:text-green-700" },
  failed: { icon: XCircle, tone: "text-red-400 light:text-red-600" },
  denied: { icon: Prohibit, tone: "text-red-400 light:text-red-600" },
  credential_missing: {
    icon: Key,
    tone: "text-amber-300 light:text-amber-700",
  },
  approval_rejected: {
    icon: XCircle,
    tone: "text-zinc-300 light:text-slate-600",
  },
  approval_timeout: {
    icon: Hourglass,
    tone: "text-amber-300 light:text-amber-700",
  },
  approval_required: {
    icon: WarningCircle,
    tone: "text-amber-300 light:text-amber-700",
  },
  timeout: { icon: Hourglass, tone: "text-red-400 light:text-red-600" },
  // 只在网页上出现：会话断开时调用仍未结束，结果未知（U7）。
  connection_lost: {
    icon: LinkBreak,
    tone: "text-amber-300 light:text-amber-700",
  },
};

/**
 * agent 聊天中单个 MCP 工具调用的实时状态：运行中、等待
 * 用户确认，然后是其结果（说明错误、缺少的凭证
 * 或超时）。状态变化会向屏幕阅读器播报。
 */
export default function ToolCallStatus({
  server,
  tool,
  status,
  error = null,
  reasonCode = null,
  timeoutMs = null,
  durationMs = null,
  approved = false,
}) {
  const { t } = useTranslation();
  const style = STATUS_STYLES[status] ?? STATUS_STYLES.running;
  const Icon = style.icon;
  const detail = {
    failed: error,
    // 服务器给出原因时，拒绝和超时会用用户的语言解释；
    // 原始消息作为后备。
    denied: reasonCode
      ? t(`tool_calls.reason.${reasonCode}`, { server, defaultValue: error })
      : error,
    timeout: Number.isFinite(timeoutMs)
      ? t("tool_calls.card.timeout", {
          server,
          seconds: Math.round(timeoutMs / 1000),
        })
      : error,
    credential_missing:
      reasonCode === "credential_needs_reconfirm"
        ? t("tool_calls.card.credential_needs_reconfirm", { server })
        : t("tool_calls.card.credential_missing", { server }),
    connection_lost: t("tool_calls.card.connection_lost"),
    approval_timeout: t("tool_calls.card.approval_timeout"),
    approval_rejected: t("tool_calls.card.approval_rejected"),
  }[status];

  return (
    <div className="flex justify-center w-full my-1 pr-4">
      <div className="w-full flex flex-col gap-y-1 rounded-2xl bg-zinc-800 light:bg-slate-100 px-4 py-3">
        <div className="flex items-center justify-between gap-x-3">
          <div className="flex items-center gap-x-2 min-w-0">
            <span className="text-xs text-white/60 light:text-slate-500 whitespace-nowrap">
              {t("tool_calls.card.tool")}
            </span>
            <span className="text-sm font-medium text-white light:text-slate-900 truncate">
              {server} · {tool}
            </span>
            {approved && (
              <span className="whitespace-nowrap rounded-full bg-white/10 light:bg-slate-200 px-1.5 py-0.5 text-[11px] text-white/80 light:text-slate-700">
                {t("tool_calls.card.approved")}
              </span>
            )}
          </div>
          <span
            role="status"
            className={`flex items-center gap-x-1 whitespace-nowrap text-xs font-medium ${style.tone}`}
          >
            <Icon
              size={14}
              weight="bold"
              className={style.spin ? "animate-spin" : ""}
            />
            {t(`tool_calls.status.${status}`)}
            {status === "succeeded" && Number.isFinite(durationMs) && (
              <span className="text-white/50 light:text-slate-500 font-normal">
                {t("tool_calls.duration", { ms: durationMs })}
              </span>
            )}
          </span>
        </div>
        {detail && (
          <p className="text-xs text-white/70 light:text-slate-600 break-words">
            {detail}
          </p>
        )}
        {status === "connection_lost" && (
          <a
            href={paths.toolCallLogs()}
            className="w-fit text-xs font-medium text-sky-300 light:text-sky-700 hover:underline"
          >
            {t("tool_calls.card.view_logs")}
          </a>
        )}
        {/* 个人凭证只对已登录用户存在（多用户模式）。 */}
        {status === "credential_missing" && !!userFromStorage() && (
          <button
            type="button"
            onClick={openToolCredentials}
            className="w-fit text-xs font-medium text-sky-300 light:text-sky-700 hover:underline"
          >
            {t("tool_calls.card.set_credential")}
          </button>
        )}
      </div>
    </div>
  );
}

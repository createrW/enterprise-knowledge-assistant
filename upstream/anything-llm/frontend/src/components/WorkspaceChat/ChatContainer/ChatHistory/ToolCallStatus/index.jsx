import { useTranslation } from "react-i18next";
import {
  CheckCircle,
  CircleNotch,
  Clock,
  Hourglass,
  Key,
  Prohibit,
  WarningCircle,
  XCircle,
} from "@phosphor-icons/react";
import { openToolCredentials } from "@/utils/chat/toolCalls";
import { userFromStorage } from "@/utils/request";

/** How each status of a tool call looks; the label always carries the meaning, not the color. */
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
};

/**
 * Live status of one MCP tool call in an agent chat: running, awaiting the
 * user's confirmation, then its outcome (with the error, the missing credential
 * or the timeout explained). Status changes are announced to screen readers.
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
    // Denials and timeouts are explained in the user's language when the
    // server says why; the raw message is the fallback.
    denied: reasonCode
      ? t(`tool_calls.reason.${reasonCode}`, { server, defaultValue: error })
      : error,
    timeout: Number.isFinite(timeoutMs)
      ? t("tool_calls.card.timeout", {
          server,
          seconds: Math.round(timeoutMs / 1000),
        })
      : error,
    credential_missing: t("tool_calls.card.credential_missing", { server }),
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
        {/* Personal credentials only exist for signed-in users (multi-user mode). */}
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

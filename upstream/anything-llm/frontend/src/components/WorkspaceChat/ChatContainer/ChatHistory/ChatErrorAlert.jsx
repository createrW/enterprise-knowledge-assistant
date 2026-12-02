import { useTranslation } from "react-i18next";
import { ArrowsClockwise, Warning } from "@phosphor-icons/react";
import { OPEN_MODEL_PICKER_EVENT } from "../WorkspaceModelPicker";

/**
 * 流式对话错误提示（支持 TTFT 首字超时、上游异常分类展示及一键打开“切换模型”入口）。
 */
export default function ChatErrorAlert({
  error,
  errorKind = null,
  workspaceSlug = null,
}) {
  const { i18n } = useTranslation();
  const isZh = String(i18n.language || "")
    .toLowerCase()
    .startsWith("zh");

  const isTtftTimeout =
    errorKind === "ttft_timeout" || /before first token/i.test(String(error));

  const title = isTtftTimeout
    ? isZh
      ? "模型首字响应超时（未在 20 秒内返回首个 token）"
      : "Model timed out before emitting a first token (20s)"
    : isZh
      ? "模型响应失败"
      : "Model failed to respond";

  const hint = isTtftTimeout
    ? isZh
      ? "当前所选模型长时间无首字返回，建议切换至工作区白名单内的其他可用模型。"
      : "The selected upstream model did not start streaming in time. Switch to another allowed model or retry."
    : String(error || "unknown");

  return (
    <div
      role="alert"
      data-testid="chat-error-alert"
      data-error-kind={errorKind || "unknown"}
      className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 dark:bg-red-950/30 dark:border-red-900/50 dark:text-red-300 flex flex-col gap-y-2 max-w-[540px]"
    >
      <div className="flex items-start gap-x-2">
        <Warning className="h-4 w-4 mt-0.5 shrink-0" weight="bold" />
        <div className="flex flex-col gap-y-0.5 min-w-0">
          <span className="text-sm font-medium">{title}</span>
          <span className="text-xs opacity-90 break-words">{hint}</span>
          {isTtftTimeout && error && (
            <span className="text-[11px] font-mono opacity-75 break-words mt-0.5">
              {error}
            </span>
          )}
        </div>
      </div>
      {workspaceSlug && (
        <div className="flex items-center">
          <button
            type="button"
            data-testid="error-switch-model-btn"
            onClick={() =>
              window.dispatchEvent(
                new CustomEvent(OPEN_MODEL_PICKER_EVENT, {
                  detail: { workspaceSlug },
                })
              )
            }
            className="inline-flex items-center gap-x-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-white text-red-700 border border-red-300 hover:bg-red-100/70 cursor-pointer transition-colors"
          >
            <ArrowsClockwise size={13} weight="bold" />
            <span>{isZh ? "切换模型" : "Switch model"}</span>
          </button>
        </div>
      )}
    </div>
  );
}

import React, { useEffect, useId, useRef, useState } from "react";
import {
  CaretDown,
  Check,
  CircleNotch,
  X,
  Hammer,
  Hourglass,
  WarningCircle,
} from "@phosphor-icons/react";
import { PROMPT_INPUT_ID } from "../../PromptInput";
import AgentSkillWhitelist from "@/models/agentSkillWhitelist";
import { useTranslation } from "react-i18next";
import useTimeoutProgress from "@/hooks/useTimeoutProgress";
import useInFlightGuard from "@/hooks/useInFlightGuard";
import paths from "@/utils/paths";

export default function ToolApprovalRequest({
  requestId,
  skillName,
  payload = {},
  description = null,
  timeoutMs = null,
  // 对于在别处更改数据的调用为 false：每次都需要确认。
  allowAlwaysAllow = true,
  websocket,
  onResponse,
  // 服务端回执（toolApprovalAck）：卡片以它为准显示结果（U7，frontend-3）。
  ack = null,
  // 等待回执期间连接断开：结果未知。
  connectionLost = false,
}) {
  // 显式确认会立即显示将要发送的内容。
  const [isExpanded, setIsExpanded] = useState(!allowAlwaysAllow);
  // idle：尚未作答；sent：决定已发出，等待回执；failed：连接已断开，决定没有发出。
  const [sendState, setSendState] = useState("idle");
  const [timedOut, setTimedOut] = useState(false);
  const [alwaysAllow, setAlwaysAllow] = useState(false);
  const wantsAlwaysAllow = useRef(false);
  const hasPayload = payload && Object.keys(payload).length > 0;
  const titleId = useId();
  const descriptionId = useId();
  const rejectRef = useRef(null);
  // 同步生效的在途守卫：挡住同一时刻的重复点击（U7，frontend-10）；
  // React 状态要等下一次渲染才更新，光靠下面的 settled 挡不住同一时刻的第二次触发。
  const [responding, respond] = useInFlightGuard();
  const settled =
    !!ack || timedOut || connectionLost || sendState !== "idle" || responding;

  // 卡片出现时聚焦“拒绝”，避免正在输入的用户误点
  // 批准；处理完成后再把焦点交回聊天输入框。
  // 延迟执行：agent 停止流式输出等待此回答时，聊天输入框
  // 会在同一次提交中自行重新聚焦。
  useEffect(() => {
    const timer = setTimeout(() => rejectRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, []);
  const returnFocus = () =>
    setTimeout(() => document.getElementById(PROMPT_INPUT_ID)?.focus(), 0);

  // “始终允许”只在服务端确认批准生效之后才写入白名单。
  useEffect(() => {
    if (ack?.approved && wantsAlwaysAllow.current && allowAlwaysAllow)
      AgentSkillWhitelist.addToWhitelist(skillName).catch(() => {});
  }, [ack, allowAlwaysAllow, skillName]);

  const progressPercent = useTimeoutProgress(timeoutMs, {
    active: !settled,
    intervalMs: 50,
    onTimeout: handleTimeout,
  });

  function handleTimeout() {
    if (settled) return;
    setTimedOut(true);
    returnFocus();
    onResponse?.(false);
  }

  function handleResponse(isApproved) {
    respond(async () => {
      if (settled) return;
      if (!websocket || websocket.readyState !== WebSocket.OPEN) {
        setSendState("failed");
        return;
      }
      try {
        websocket.send(
          JSON.stringify({
            type: "toolApprovalResponse",
            requestId,
            approved: isApproved,
          })
        );
      } catch {
        setSendState("failed");
        return;
      }
      wantsAlwaysAllow.current = isApproved && alwaysAllow;
      setSendState("sent");
      returnFocus();
      onResponse?.(isApproved);
    });
  }

  // 卡片上显示的结果：有回执以回执为准，其次是本地超时。
  const decided = ack ? ack.approved : timedOut ? false : null;
  const decidedByTimeout = ack ? ack.reason === "timeout" : timedOut;

  return (
    <div className="flex justify-center w-full my-1 pr-4">
      <div className="w-full flex flex-col">
        <div className="w-full">
          <div
            role="alertdialog"
            aria-labelledby={titleId}
            aria-describedby={description ? descriptionId : undefined}
            style={{
              transition: "all 0.1s ease-in-out",
              borderRadius: "16px",
            }}
            className="relative bg-zinc-800 light:bg-slate-100 p-4 pb-2 flex flex-col gap-y-1 overflow-hidden"
          >
            <ToolApprovalHeader
              titleId={titleId}
              skillName={skillName}
              hasPayload={hasPayload}
              isExpanded={isExpanded}
              setIsExpanded={setIsExpanded}
            />
            <div className="flex flex-col gap-y-1">
              {description && (
                <span
                  id={descriptionId}
                  className="text-white/60 light:text-slate-700 font-medium font-mono text-xs"
                >
                  {description}
                </span>
              )}
              <ToolApprovalPayload payload={payload} isExpanded={isExpanded} />
              <ToolApprovalResponseOption
                approved={decided}
                hidden={!!ack || timedOut || connectionLost}
                disabled={settled}
                skillName={skillName}
                alwaysAllow={alwaysAllow}
                setAlwaysAllow={setAlwaysAllow}
                allowAlwaysAllow={allowAlwaysAllow}
                rejectRef={rejectRef}
                onApprove={() => handleResponse(true)}
                onReject={() => handleResponse(false)}
              />
              <ToolApprovalResponseMessage
                approved={decided}
                timedOut={decidedByTimeout}
              />
              {decided === null && (
                <ToolApprovalDeliveryState
                  sendState={sendState}
                  connectionLost={connectionLost}
                />
              )}
            </div>
            {timeoutMs && !settled && (
              <div className="absolute bottom-0 left-0 right-0 h-1 bg-zinc-700 light:bg-slate-300">
                <div
                  className="h-full bg-sky-500 light:bg-sky-600 transition-none"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * 决定的送达状态（U7，frontend-2/3）：已发出等待回执、没能发出、
 * 等待回执时连接中断（结果未知，引导用户去调用记录核对）。
 */
function ToolApprovalDeliveryState({ sendState, connectionLost }) {
  const { t } = useTranslation();
  if (connectionLost)
    return (
      <div
        role="status"
        className="flex flex-col gap-1 text-sm text-amber-300 light:text-amber-700 pb-2"
      >
        <span className="flex items-center gap-1 font-medium">
          <WarningCircle size={16} weight="bold" />
          {t("chat_window.agent_invocation.connection_lost")}
        </span>
        <a
          href={paths.toolCallLogs()}
          className="w-fit text-xs font-medium text-sky-300 light:text-sky-700 hover:underline"
        >
          {t("tool_calls.card.view_logs")}
        </a>
      </div>
    );
  if (sendState === "failed")
    return (
      <div
        role="alert"
        className="flex items-center gap-1 text-sm font-medium text-red-400 light:text-red-600 pb-2"
      >
        <WarningCircle size={16} weight="bold" />
        {t("chat_window.agent_invocation.send_failed")}
      </div>
    );
  if (sendState === "sent")
    return (
      <div
        role="status"
        className="flex items-center gap-1 text-sm text-white/70 light:text-slate-600 pb-2"
      >
        <CircleNotch size={16} weight="bold" className="animate-spin" />
        {t("chat_window.agent_invocation.awaiting_ack")}
      </div>
    );
  return null;
}

function ToolApprovalHeader({
  titleId,
  skillName,
  hasPayload,
  isExpanded,
  setIsExpanded,
}) {
  const { t } = useTranslation();
  return (
    <div className="flex w-full items-center justify-between">
      <div className="flex items-center gap-2">
        <Hammer size={16} />
        <div
          id={titleId}
          className="text-white/80 light:text-slate-900 font-medium text-sm flex gap-x-1"
        >
          {t("chat_window.agent_invocation.model_wants_to_call")}
          <span className="font-semibold text-sky-400 light:text-sky-600">
            {skillName}
          </span>
        </div>
      </div>
      {hasPayload && (
        <button
          onClick={() => setIsExpanded(!isExpanded)}
          className="absolute top-4 right-4 border-none"
          aria-label={
            isExpanded
              ? t("chat_window.agent_invocation.hide_details")
              : t("chat_window.agent_invocation.show_details")
          }
        >
          <CaretDown
            className={`w-4 h-4 transform transition-transform duration-200 ${isExpanded ? "rotate-180" : ""}`}
          />
        </button>
      )}
    </div>
  );
}

function ToolApprovalPayload({ payload, isExpanded }) {
  const hasPayload = payload && Object.keys(payload).length > 0;
  if (!hasPayload || !isExpanded) return null;

  function formatPayload(data) {
    if (typeof data === "string") return data;
    try {
      return JSON.stringify(data, null, 2);
    } catch {
      return String(data);
    }
  }

  return (
    <div className="p-3 bg-zinc-900/50 light:bg-slate-200/50 rounded-lg overflow-x-auto">
      <pre className="text-xs text-zinc-300 light:text-slate-700 font-mono whitespace-pre-wrap break-words">
        {formatPayload(payload)}
      </pre>
    </div>
  );
}

function ToolApprovalResponseOption({
  approved,
  hidden = false,
  disabled = false,
  skillName,
  alwaysAllow,
  setAlwaysAllow,
  allowAlwaysAllow = true,
  rejectRef = null,
  onApprove,
  onReject,
}) {
  const { t } = useTranslation();
  if (approved !== null || hidden) return null;

  return (
    <div className="flex flex-col gap-2 mt-1 pb-2">
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onApprove}
          disabled={disabled}
          className="border-none transition-all duration-300 bg-white text-black hover:opacity-60 px-4 py-2 rounded-lg text-sm disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {t("chat_window.agent_invocation.approve")}
        </button>
        <button
          ref={rejectRef}
          type="button"
          onClick={onReject}
          disabled={disabled}
          className="border-none text-white light:text-slate-900 text-sm font-medium w-[70px] h-9 rounded-lg hover:bg-white/5 light:hover:bg-slate-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {t("chat_window.agent_invocation.reject")}
        </button>
      </div>
      {allowAlwaysAllow && (
        <label className="flex items-center gap-2 cursor-pointer text-white/60 light:text-slate-600 text-xs hover:text-white/80 light:hover:text-slate-800 transition-colors">
          <input
            type="checkbox"
            checked={alwaysAllow}
            onChange={(e) => setAlwaysAllow(e.target.checked)}
            className="w-3.5 h-3.5 rounded border-white/20 bg-transparent cursor-pointer"
          />
          <span>
            {t("chat_window.agent_invocation.always_allow", { skillName })}
          </span>
        </label>
      )}
    </div>
  );
}

function ToolApprovalResponseMessage({ approved, timedOut = false }) {
  const { t } = useTranslation();

  if (approved === null) return null;
  if (timedOut) {
    return (
      <div
        role="status"
        className="flex items-center gap-1 text-sm font-medium text-amber-300 light:text-amber-700"
      >
        <Hourglass size={16} weight="bold" />
        <span>{t("chat_window.agent_invocation.approval_timed_out")}</span>
      </div>
    );
  }
  if (approved === false) {
    return (
      <div className="flex items-center gap-1 text-sm font-medium text-red-400 light:text-red-500">
        <X size={16} weight="bold" />
        <span>{t("chat_window.agent_invocation.tool_call_was_rejected")}</span>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-1 text-sm font-medium text-green-400 light:text-green-500">
      <Check size={16} weight="bold" />
      <span>{t("chat_window.agent_invocation.tool_call_was_approved")}</span>
    </div>
  );
}

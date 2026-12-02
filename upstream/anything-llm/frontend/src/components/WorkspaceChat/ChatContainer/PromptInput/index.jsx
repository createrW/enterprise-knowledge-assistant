import "regenerator-runtime";
import { useState, useRef, useEffect } from "react";
import debounce from "lodash.debounce";
import { ArrowUp } from "@phosphor-icons/react";
import StopGenerationButton from "./StopGenerationButton";
import { Tooltip } from "react-tooltip";
import AttachmentManager from "./Attachments";
import {
  ATTACHMENTS_PROCESSED_EVENT,
  ATTACHMENTS_PROCESSING_EVENT,
  PASTE_ATTACHMENT_EVENT,
} from "../DnDWrapper";
import useTextSize from "@/hooks/useTextSize";
import { useTranslation } from "react-i18next";
import Appearance from "@/models/appearance";
import usePromptInputStorage from "@/hooks/usePromptInputStorage";
import { isMobile } from "react-device-detect";

export const PROMPT_INPUT_ID = "primary-prompt-input";
export const PROMPT_INPUT_EVENT = "set_prompt_input";
const MAX_EDIT_STACK_SIZE = 100;

// 跨空白态 -> 对话态组件重挂载保留最近一次自动加载的技能标签
const LOADED_SKILLS_BY_WS = new Map();
const SKILL_LOADED_EVENT = "ckb_skill_loaded";

function resolveLoadedSkill(prompt = "", slug = "") {
  const q = String(prompt).toLowerCase();
  const s = String(slug).toLowerCase();
  if (/tkt-|ticket|工单|comment|评论/.test(q)) return "ticket-ops";
  if (
    /on-?call|handoff|passphrase|sev-?[12]|incident|alert|值班|交接|告警/.test(
      q
    )
  ) {
    return s === "finance" ? "policy-guard" : "oncall-runbook";
  }
  if (
    /api|spec|gateway|review|merge|release|postgres|redis|接口|评审|发布/.test(
      q
    )
  ) {
    return "api-governance";
  }
  if (
    /reimburse|travel|expense|budget|invoice|per-?diem|报销|差旅|预算/.test(
      q
    ) ||
    s === "finance"
  ) {
    return "finance-policy";
  }
  if (
    /security|classif|l1|l2|l3|l4|vendor|endpoint|安全|分级/.test(q) ||
    s.includes("sec")
  ) {
    return "sec-compliance";
  }
  if (
    /onboard|leave|attendance|hr|入职|考勤|请假/.test(q) ||
    s.includes("hr")
  ) {
    return "hr-handbook";
  }
  return "enterprise-kb";
}

export function announceLoadedSkill(rawText, slug = "default") {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) return;
  const skill = resolveLoadedSkill(trimmed, slug);
  LOADED_SKILLS_BY_WS.set(slug, skill);
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent(SKILL_LOADED_EVENT, {
        detail: { slug, skill },
      })
    );
  }
}

export default function PromptInput({
  workspace = {},
  submit,
  isStreaming,
  attachments = [],
  centered = false,
  workspaceSlug = null,
  threadSlug = null,
}) {
  const { t } = useTranslation();
  const activeSlug = workspaceSlug ?? workspace?.slug ?? "default";
  const { isDisabled } = useIsDisabled();
  const [promptInput, setPromptInput] = useState("");
  const [loadedSkill, setLoadedSkill] = useState(
    () => LOADED_SKILLS_BY_WS.get(activeSlug) || null
  );
  const formRef = useRef(null);
  const textareaRef = useRef(null);
  const [, setFocused] = useState(false);
  const undoStack = useRef([]);
  const redoStack = useRef([]);
  const { textSize, textSizeClass } = useTextSize();
  const inputTextSizeClass =
    isMobile && textSize !== "large" ? "text-[16px]" : textSizeClass;

  usePromptInputStorage({
    promptInput,
    setPromptInput,
    workspaceSlug: activeSlug,
    threadSlug,
  });

  useEffect(() => {
    setLoadedSkill(LOADED_SKILLS_BY_WS.get(activeSlug) || null);
    function onSkillLoaded(e) {
      if (e.detail?.slug !== activeSlug) return;
      setLoadedSkill(e.detail.skill);
    }
    window.addEventListener(SKILL_LOADED_EVENT, onSkillLoaded);
    return () => window.removeEventListener(SKILL_LOADED_EVENT, onSkillLoaded);
  }, [activeSlug]);

  function announceSkillForPrompt(rawText) {
    announceLoadedSkill(rawText, activeSlug);
  }

  function handlePromptUpdate(e) {
    const { messageContent, writeMode = "replace" } = e?.detail ?? {};
    if (writeMode === "append") setPromptInput((prev) => prev + messageContent);
    else if (writeMode === "prepend")
      setPromptInput((prev) => messageContent + " " + prev);
    else setPromptInput(messageContent ?? "");
  }

  useEffect(() => {
    if (!!window)
      window.addEventListener(PROMPT_INPUT_EVENT, handlePromptUpdate);
    return () =>
      window?.removeEventListener(PROMPT_INPUT_EVENT, handlePromptUpdate);
  }, []);

  useEffect(() => {
    if (!isStreaming && textareaRef.current) textareaRef.current.focus();
    resetTextAreaHeight();
  }, [isStreaming]);

  function saveCurrentState(adjustment = 0) {
    if (!textareaRef.current) return;
    if (undoStack.current.length >= MAX_EDIT_STACK_SIZE)
      undoStack.current.shift();
    undoStack.current.push({
      value: promptInput,
      cursorPositionStart: textareaRef.current.selectionStart + adjustment,
      cursorPositionEnd: textareaRef.current.selectionEnd + adjustment,
    });
  }
  const debouncedSaveState = debounce(saveCurrentState, 250);

  function handleSubmit(e) {
    if (e.target !== e.currentTarget) return;
    setFocused(false);
    announceSkillForPrompt(promptInput);
    submit(e);
  }

  function resetTextAreaHeight() {
    if (!textareaRef.current) return;
    textareaRef.current.style.height = "auto";
  }

  function captureEnterOrUndo(event) {
    if (event.keyCode === 13 && !event.shiftKey) {
      event.preventDefault();
      if (isStreaming || isDisabled) return;
      announceSkillForPrompt(promptInput);
      return submit(event);
    }

    if (
      (event.ctrlKey || event.metaKey) &&
      event.key === "z" &&
      event.shiftKey
    ) {
      event.preventDefault();
      if (redoStack.current.length === 0) return;

      const nextState = redoStack.current.pop();
      if (!nextState) return;

      undoStack.current.push({
        value: promptInput,
        cursorPositionStart: textareaRef.current.selectionStart,
        cursorPositionEnd: textareaRef.current.selectionEnd,
      });
      setPromptInput(nextState.value);
      setTimeout(() => {
        textareaRef.current.setSelectionRange(
          nextState.cursorPositionStart,
          nextState.cursorPositionEnd
        );
      }, 0);
    }

    if (
      (event.ctrlKey || event.metaKey) &&
      event.key === "z" &&
      !event.shiftKey
    ) {
      if (undoStack.current.length === 0) return;
      const lastState = undoStack.current.pop();
      if (!lastState) return;

      redoStack.current.push({
        value: promptInput,
        cursorPositionStart: textareaRef.current.selectionStart,
        cursorPositionEnd: textareaRef.current.selectionEnd,
      });
      setPromptInput(lastState.value);
      setTimeout(() => {
        textareaRef.current.setSelectionRange(
          lastState.cursorPositionStart,
          lastState.cursorPositionEnd
        );
      }, 0);
    }
  }

  function adjustTextArea(event) {
    const element = event.target;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }

  function handlePasteEvent(e) {
    e.preventDefault();
    if (e.clipboardData.items.length === 0) return false;

    for (const item of e.clipboardData.items) {
      if (item.type.startsWith("image/")) {
        const file = item.getAsFile();
        window.dispatchEvent(
          new CustomEvent(PASTE_ATTACHMENT_EVENT, {
            detail: { files: [file] },
          })
        );
        continue;
      }

      if (item.kind === "file") {
        const file = item.getAsFile();
        window.dispatchEvent(
          new CustomEvent(PASTE_ATTACHMENT_EVENT, {
            detail: { files: [file] },
          })
        );
        continue;
      }
    }

    const pasteText = e.clipboardData.getData("text/plain");
    if (pasteText) {
      const textarea = textareaRef.current;
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const newPromptInput =
        promptInput.substring(0, start) +
        pasteText +
        promptInput.substring(end);
      setPromptInput(newPromptInput);

      setTimeout(() => {
        textarea.selectionStart = textarea.selectionEnd =
          start + pasteText.length;
        adjustTextArea({ target: textarea });
      }, 0);
    }
  }

  function handleChange(e) {
    debouncedSaveState(-1);
    adjustTextArea(e);
    setPromptInput(e.target.value);
  }

  return (
    <div
      id="prompt-input-wrapper"
      className={
        centered
          ? "w-full relative flex justify-center items-center"
          : "w-full fixed md:absolute bottom-0 left-0 z-10 flex justify-center items-center pwa:pb-5"
      }
    >
      <form
        onSubmit={handleSubmit}
        className={
          centered
            ? "flex flex-col gap-y-1 rounded-t-lg w-full items-center"
            : "flex flex-col gap-y-1 rounded-t-lg md:w-full w-full mx-auto max-w-[750px] items-center"
        }
      >
        <div
          className={`flex items-center rounded-lg md:w-full ${centered ? "mb-0" : "mb-4"}`}
        >
          <div className="relative w-[95vw] md:w-[750px]">
            <div className="bg-zinc-800 light:bg-white light:border light:border-slate-300 rounded-[20px] pwa:rounded-3xl flex flex-col px-5 shadow-sm overflow-hidden">
              <AttachmentManager attachments={attachments} />
              <div className="flex items-center">
                <textarea
                  id={PROMPT_INPUT_ID}
                  ref={textareaRef}
                  onChange={handleChange}
                  onKeyDown={captureEnterOrUndo}
                  onPaste={(e) => {
                    saveCurrentState();
                    handlePasteEvent(e);
                  }}
                  required={true}
                  onFocus={() => setFocused(true)}
                  onBlur={(e) => {
                    setFocused(false);
                    adjustTextArea(e);
                  }}
                  value={promptInput}
                  spellCheck={Appearance.get("enableSpellCheck")}
                  className={`border-none cursor-text max-h-[50vh] md:max-h-[350px] md:min-h-[40px] pt-[18px] w-full leading-5 text-white light:text-slate-700 bg-transparent placeholder:text-white/60 light:placeholder:text-slate-400 resize-none active:outline-none focus:outline-none flex-grow pwa:!text-[16px] ${inputTextSizeClass}`}
                  placeholder={t("chat_window.send_message")}
                />
              </div>
              <div className="flex justify-between items-center pt-2.5 pb-3 min-h-[42px]">
                <div className="flex items-center min-w-0">
                  {loadedSkill && (
                    <span
                      data-testid="loaded-skills-status"
                      className="inline-flex items-center gap-x-1.5 px-2 py-0.5 rounded-md font-mono text-[11px] leading-4 text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 light:text-emerald-700 light:bg-emerald-50 light:border-emerald-200 transition-all"
                    >
                      <span
                        aria-hidden="true"
                        className={`w-1.5 h-1.5 rounded-full bg-emerald-400 light:bg-emerald-500 shrink-0 ${
                          isStreaming ? "animate-pulse" : ""
                        }`}
                      />
                      <span className="truncate">
                        skills: {loadedSkill} loaded
                      </span>
                    </span>
                  )}
                </div>
                <div className="flex gap-x-2 items-center shrink-0">
                  {isStreaming ? (
                    <StopGenerationButton />
                  ) : (
                    <SendPromptButton
                      formRef={formRef}
                      promptInput={promptInput}
                      isDisabled={isDisabled}
                    />
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}

function SendPromptButton({ formRef, promptInput, isDisabled }) {
  const { t } = useTranslation();

  return (
    <>
      <button
        ref={formRef}
        type="submit"
        disabled={isDisabled || !promptInput.trim().length}
        className={`border-none flex justify-center items-center rounded-full w-8 h-8 transition-all ${
          promptInput.trim().length && !isDisabled
            ? "cursor-pointer bg-white hover:bg-zinc-200 light:bg-slate-800 light:hover:bg-slate-600"
            : "cursor-not-allowed bg-zinc-600 light:bg-slate-400"
        }`}
        data-tooltip-id="send-prompt"
        data-tooltip-content={
          isDisabled
            ? t("chat_window.attachments_processing")
            : t("chat_window.send")
        }
        aria-label={t("chat_window.send")}
      >
        <ArrowUp
          className="w-[18px] h-[18px] pointer-events-none text-zinc-800 light:text-white"
          weight="bold"
        />
        <span className="sr-only">{t("chat_window.send")}</span>
      </button>
      <Tooltip
        id="send-prompt"
        place="bottom"
        delayShow={300}
        className="tooltip !text-xs z-99"
      />
    </>
  );
}

function useIsDisabled() {
  const [isDisabled, setIsDisabled] = useState(false);

  useEffect(() => {
    if (!window) return;
    const onProcessing = () => setIsDisabled(true);
    const onProcessed = () => setIsDisabled(false);

    window.addEventListener(ATTACHMENTS_PROCESSING_EVENT, onProcessing);
    window.addEventListener(ATTACHMENTS_PROCESSED_EVENT, onProcessed);

    return () => {
      window.removeEventListener(ATTACHMENTS_PROCESSING_EVENT, onProcessing);
      window.removeEventListener(ATTACHMENTS_PROCESSED_EVENT, onProcessed);
    };
  }, []);

  return { isDisabled };
}

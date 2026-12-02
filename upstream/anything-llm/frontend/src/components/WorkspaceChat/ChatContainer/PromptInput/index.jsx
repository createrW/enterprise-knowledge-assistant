import "regenerator-runtime";
import { useState, useRef, useEffect } from "react";
import debounce from "lodash.debounce";
import { ArrowUp, Lightning, X } from "@phosphor-icons/react";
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

// 跨空白态 -> 对话态组件重挂载保留最近一次加载的技能标签
const LOADED_SKILLS_BY_WS = new Map();
const SKILL_LOADED_EVENT = "ckb_skill_loaded";

// 内置全部企业技能列表（默认对全部工作区角色开放；输入 skills/ 自动弹出补全，敲空格或 Tab 转为胶囊）
const BUILTIN_SKILLS = [
  {
    id: "oncall-runbook",
    descEn: "R&D shift handoff & Sev-1/Sev-2 escalation SOP",
    descZh: "研发值班交接与 Sev-1/Sev-2 应急升级规程",
  },
  {
    id: "api-governance",
    descEn: "Internal API auth, rate-limiting & deprecation gates",
    descZh: "内部接口鉴权、限流与版本废弃门禁",
  },
  {
    id: "finance-policy",
    descEn: "Travel pre-approval, receipt rules & budget caps",
    descZh: "差旅事前审批、票据合规与预算上限规则",
  },
  {
    id: "policy-guard",
    descEn: "Department scope & pre-retrieval access boundary check",
    descZh: "部门权限边界与检索前隔离合规校验",
  },
  {
    id: "sec-compliance",
    descEn: "Data classification & 24/7 incident response baseline",
    descZh: "四级数据分类分级与 7×24 安全响应基线",
  },
  {
    id: "ticket-ops",
    descEn: "Employee-scoped MCP ticket lookup & write confirmation",
    descZh: "员工身份 MCP 工单查询与写操作审批流",
  },
  {
    id: "hr-handbook",
    descEn: "Onboarding playbook, attendance & leave policies",
    descZh: "入职落地指引、考勤弹性工时与休假制度",
  },
];

// 匹配输入中完整的 `skills/<name> `（末尾带空格）以自动转为技能胶囊
const COMPLETED_SKILL_TOKEN_RE =
  /(?:^|\s)skills\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,39})\s$/;
// 匹配正在输入中的 `skills/<partial>` 以弹出候选提示
const TYPING_SKILL_TOKEN_RE = /(?:^|\s)skills\/([a-zA-Z0-9._-]*)$/;
// 匹配提交瞬间尚未敲空格的 `skills/<name>`
const SUBMIT_SKILL_TOKEN_RE =
  /^\s*skills\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,39})(?:\s+([\s\S]*))?$/;

function resolveLoadedSkill(prompt = "", slug = "", explicitSkill = null) {
  if (explicitSkill) return explicitSkill;
  const direct = String(prompt).match(SUBMIT_SKILL_TOKEN_RE);
  if (direct?.[1]) return direct[1];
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

export function announceLoadedSkill(
  rawText,
  slug = "default",
  explicitSkill = null
) {
  const trimmed = String(rawText || "").trim();
  if (!trimmed && !explicitSkill) return;
  const skill = resolveLoadedSkill(trimmed, slug, explicitSkill);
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
  const { t, i18n } = useTranslation();
  const isZh = String(i18n.language || "")
    .toLowerCase()
    .startsWith("zh");
  const activeSlug = workspaceSlug ?? workspace?.slug ?? "default";
  const { isDisabled } = useIsDisabled();
  const [promptInput, setPromptInput] = useState("");
  const [selectedSkills, setSelectedSkills] = useState([]);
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

  function addSkillChip(skillName) {
    const clean = String(skillName || "").trim();
    if (!clean) return;
    setSelectedSkills((prev) =>
      prev.includes(clean) ? prev : [...prev, clean]
    );
  }

  function removeSkillChip(skillName) {
    setSelectedSkills((prev) => prev.filter((s) => s !== skillName));
    textareaRef.current?.focus();
  }

  // 检测是否正在输入 `skills/<partial>` 以展示自动补全浮层
  const typingMatch = promptInput.match(TYPING_SKILL_TOKEN_RE);
  const typingPartial = typingMatch ? typingMatch[1].toLowerCase() : null;
  const skillSuggestions =
    typingPartial !== null
      ? BUILTIN_SKILLS.filter((item) =>
          item.id.toLowerCase().startsWith(typingPartial)
        )
      : [];

  function acceptSkillSuggestion(skillId) {
    const nextValue = promptInput
      .replace(TYPING_SKILL_TOKEN_RE, (full) =>
        full.startsWith(" ") ? " " : ""
      )
      .trimStart();
    addSkillChip(skillId);
    setPromptInput(nextValue);
    textareaRef.current?.focus();
  }

  // 提交前将胶囊技能统一拼回消息头部，使后端与用户气泡都能识别该技能标签
  function prepareSubmissionPayload() {
    let bodyText = promptInput;
    const inlineMatch = bodyText.match(SUBMIT_SKILL_TOKEN_RE);
    const chips = [...selectedSkills];
    if (inlineMatch?.[1]) {
      if (!chips.includes(inlineMatch[1])) chips.push(inlineMatch[1]);
      bodyText = inlineMatch[2] || "";
    }
    const primarySkill = chips[0] || null;
    const prefix = chips.map((c) => `skills/${c}`).join(" ");
    const fullMessage = [prefix, bodyText.trim()].filter(Boolean).join(" ");
    if (textareaRef.current && fullMessage) {
      textareaRef.current.value = fullMessage;
    }
    announceLoadedSkill(fullMessage, activeSlug, primarySkill);
    return Boolean(fullMessage.trim());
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
    if (!prepareSubmissionPayload()) {
      e.preventDefault();
      return;
    }
    submit(e);
    setSelectedSkills([]);
  }

  function resetTextAreaHeight() {
    if (!textareaRef.current) return;
    textareaRef.current.style.height = "auto";
  }

  function captureEnterOrUndo(event) {
    // 正在输入 skills/xxx 时按 Tab 直接转成技能胶囊
    if (event.key === "Tab" && typingMatch) {
      const candidate =
        skillSuggestions[0]?.id || (typingMatch[1] ? typingMatch[1] : null);
      if (candidate) {
        event.preventDefault();
        acceptSkillSuggestion(candidate);
        return;
      }
    }

    // 输入框为空时按 Backspace 删除最后一个技能胶囊
    if (
      event.key === "Backspace" &&
      !promptInput.length &&
      selectedSkills.length > 0
    ) {
      event.preventDefault();
      setSelectedSkills((prev) => prev.slice(0, -1));
      return;
    }

    if (event.keyCode === 13 && !event.shiftKey) {
      event.preventDefault();
      if (isStreaming || isDisabled) return;
      if (!prepareSubmissionPayload()) return;
      const res = submit(event);
      setSelectedSkills([]);
      return res;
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
    const rawValue = e.target.value;

    // 当用户输入完 `skills/xxxx `（敲下空格）时，立即将其自动转换为技能胶囊样式
    const completed = rawValue.match(COMPLETED_SKILL_TOKEN_RE);
    if (completed?.[1]) {
      const skillName = completed[1];
      const stripped = rawValue
        .replace(COMPLETED_SKILL_TOKEN_RE, (full) =>
          full.startsWith(" ") ? " " : ""
        )
        .trimStart();
      addSkillChip(skillName);
      setPromptInput(stripped);
      return;
    }

    setPromptInput(rawValue);
  }

  const hasSendableContent =
    Boolean(promptInput.trim().length) || selectedSkills.length > 0;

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
            {typingPartial !== null && skillSuggestions.length > 0 && (
              <div
                data-testid="skill-autocomplete-menu"
                className="absolute left-0 bottom-full mb-2 w-full max-w-[420px] rounded-xl bg-zinc-800 light:bg-white border border-zinc-700 light:border-slate-200 shadow-lg py-1.5 z-30 overflow-hidden"
              >
                <p className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 light:text-slate-400">
                  {isZh
                    ? "可用企业技能（敲空格 / Tab 转为胶囊）"
                    : "Workspace Skills (Space / Tab to attach)"}
                </p>
                {skillSuggestions.map((sk) => (
                  <button
                    key={sk.id}
                    type="button"
                    onClick={() => acceptSkillSuggestion(sk.id)}
                    className="w-full px-3 py-1.5 flex items-center justify-between gap-x-3 text-left border-none cursor-pointer bg-transparent hover:bg-zinc-700/60 light:hover:bg-indigo-50/70"
                  >
                    <span className="inline-flex items-center gap-x-1.5 font-mono text-xs font-medium text-indigo-300 light:text-indigo-700">
                      <Lightning size={12} weight="fill" />
                      skills/{sk.id}
                    </span>
                    <span className="text-[11px] text-zinc-400 light:text-slate-500 truncate">
                      {isZh ? sk.descZh : sk.descEn}
                    </span>
                  </button>
                ))}
              </div>
            )}

            <div className="bg-zinc-800 light:bg-white light:border light:border-slate-300 rounded-[20px] pwa:rounded-3xl flex flex-col px-5 shadow-sm overflow-hidden">
              <AttachmentManager attachments={attachments} />

              {selectedSkills.length > 0 && (
                <div
                  data-testid="active-skill-chips"
                  className="flex flex-wrap items-center gap-1.5 pt-3.5 -mb-1"
                >
                  {selectedSkills.map((sk) => (
                    <span
                      key={sk}
                      data-skill-chip={sk}
                      className="inline-flex items-center gap-x-1.5 pl-2.5 pr-1.5 py-0.5 rounded-lg font-mono text-xs font-medium bg-indigo-500/15 text-indigo-300 border border-indigo-400/30 light:bg-indigo-50 light:text-indigo-700 light:border-indigo-200 shadow-2xs transition-all"
                    >
                      <Lightning
                        size={12}
                        weight="fill"
                        className="text-indigo-400 light:text-indigo-600 shrink-0"
                      />
                      <span>skills/{sk}</span>
                      <button
                        type="button"
                        onClick={() => removeSkillChip(sk)}
                        aria-label={`Remove skill ${sk}`}
                        className="border-none bg-transparent cursor-pointer p-0.5 rounded hover:bg-indigo-500/20 light:hover:bg-indigo-100 text-indigo-300 light:text-indigo-500 flex items-center justify-center"
                      >
                        <X size={11} weight="bold" />
                      </button>
                    </span>
                  ))}
                </div>
              )}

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
                  required={selectedSkills.length === 0}
                  onFocus={() => setFocused(true)}
                  onBlur={(e) => {
                    setFocused(false);
                    adjustTextArea(e);
                  }}
                  value={promptInput}
                  spellCheck={Appearance.get("enableSpellCheck")}
                  className={`border-none cursor-text max-h-[50vh] md:max-h-[350px] md:min-h-[40px] pt-[16px] w-full leading-5 text-white light:text-slate-700 bg-transparent placeholder:text-white/60 light:placeholder:text-slate-400 resize-none active:outline-none focus:outline-none flex-grow pwa:!text-[16px] ${inputTextSizeClass}`}
                  placeholder={
                    selectedSkills.length > 0
                      ? isZh
                        ? "基于已加载的技能继续提问..."
                        : "Ask a question with this skill..."
                      : isZh
                        ? `${t("chat_window.send_message")}（试着输入 skills/ 查看全部可用技能）`
                        : `${t("chat_window.send_message")} (try typing skills/ to attach a skill)`
                  }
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
                      hasContent={hasSendableContent}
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

function SendPromptButton({ formRef, hasContent, isDisabled }) {
  const { t } = useTranslation();

  return (
    <>
      <button
        ref={formRef}
        type="submit"
        disabled={isDisabled || !hasContent}
        className={`border-none flex justify-center items-center rounded-full w-8 h-8 transition-all ${
          hasContent && !isDisabled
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

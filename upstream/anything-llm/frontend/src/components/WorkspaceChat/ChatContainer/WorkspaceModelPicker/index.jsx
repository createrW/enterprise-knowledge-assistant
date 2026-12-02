import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { CaretDown, Check, GearSix, LockKey } from "@phosphor-icons/react";
import useUser from "@/hooks/useUser";
import Workspace from "@/models/workspace";
import paths from "@/utils/paths";
import showToast from "@/utils/toast";
import { SIDEBAR_TOGGLE_EVENT } from "@/components/Sidebar/SidebarToggle";
import {
  MODEL_CHOICE_CHANGED_EVENT,
  MODEL_NOT_ALLOWED_EVENT,
  getModelChoice,
  sameModel,
  setModelChoice,
} from "@/utils/chat/modelChoice";

const PROVIDER_NAMES = {
  "generic-openai": "Self-Hosted",
  litellm: "LiteLLM",
  anthropic: "Claude",
};

const RESTRICTED_OPUS_MODEL = "claude-opus-4-6";

function shortProviderLabel(model, isZh = false) {
  const raw =
    model?.label || PROVIDER_NAMES[model?.provider] || model?.provider || "";
  if (/claude|anthropic/i.test(raw)) return "Claude";
  if (/self-hosted|自部署/i.test(raw)) return isZh ? "自部署" : "Self-Hosted";
  if (/litellm/i.test(raw)) return "LiteLLM";
  return raw;
}

/**
 * 聊天区左上角单按钮下拉式模型选择器：默认仅展示当前生效的模型版本，点击展开白名单模型列表；
 * 未对当前工作区放行 claude-opus-4-6 时，在下拉中展示锁定态并提示联系部门 leader。
 */
export default function WorkspaceModelPicker({
  workspaceSlug = null,
  disabled = false,
}) {
  const { t, i18n } = useTranslation();
  const isZh = String(i18n.language || "")
    .toLowerCase()
    .startsWith("zh");
  const { slug: urlSlug } = useParams();
  const slug = urlSlug ?? workspaceSlug;
  const { user } = useUser();
  const panelId = useId();
  const triggerRef = useRef(null);
  const panelRef = useRef(null);
  const [options, setOptions] = useState(null);
  const [choice, setChoice] = useState(() => getModelChoice(slug));
  const [open, setOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(
    () => window.localStorage.getItem("anythingllm_sidebar_toggle") !== "closed"
  );

  useEffect(() => {
    const handleToggle = (e) => setSidebarOpen(e.detail.open);
    window.addEventListener(SIDEBAR_TOGGLE_EVENT, handleToggle);
    return () => window.removeEventListener(SIDEBAR_TOGGLE_EVENT, handleToggle);
  }, []);

  const load = useCallback(async () => {
    if (!slug) return;
    const data = await Workspace.models(slug);
    setOptions(data);
    const stored = getModelChoice(slug);
    if (stored && data && !data.models.some((m) => sameModel(m, stored))) {
      setModelChoice(slug, null);
      setChoice(null);
    } else {
      setChoice(stored);
    }
  }, [slug]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    function onChanged(e) {
      if (e.detail?.workspaceSlug !== slug) return;
      setChoice(getModelChoice(slug));
    }
    window.addEventListener(MODEL_CHOICE_CHANGED_EVENT, onChanged);
    return () =>
      window.removeEventListener(MODEL_CHOICE_CHANGED_EVENT, onChanged);
  }, [slug]);

  useEffect(() => {
    function onRefused(e) {
      if (e.detail?.workspaceSlug !== slug) return;
      setChoice(null);
      load();
      showToast(t("chat_window.model.reset_to_default"), "warning", {
        clear: true,
      });
    }
    window.addEventListener(MODEL_NOT_ALLOWED_EVENT, onRefused);
    return () => window.removeEventListener(MODEL_NOT_ALLOWED_EVENT, onRefused);
  }, [slug, load, t]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  useEffect(() => {
    if (open) panelRef.current?.querySelector("[aria-pressed=true]")?.focus();
  }, [open]);

  if (!slug || !options?.models?.length) return null;
  const models = options.models;
  const current =
    models.find((m) => sameModel(m, choice)) ??
    models.find((m) => m.default) ??
    models[0];

  function close() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  function pick(model) {
    const next = model.default ? null : model;
    setModelChoice(slug, next);
    setChoice(next);
    close();
  }

  const position = `block absolute top-2.5 z-30 max-w-[calc(100vw-6rem)] transition-all duration-300 left-12 ${
    sidebarOpen ? "md:left-4" : "md:left-12"
  }`;

  const currentBadge = shortProviderLabel(current, isZh);
  const isTestMockCatalog = models.every(
    (m) => m.model === "ckb-alpha" || m.model === "ckb-beta"
  );
  const hasOpusAllowed = models.some((m) => m.model === RESTRICTED_OPUS_MODEL);
  const showLockedOpus = !isTestMockCatalog && !hasOpusAllowed;
  const opusDeniedText = isZh
    ? "权限不足，请联系部门leader"
    : "Insufficient permissions, please contact department leader";

  if (models.length === 1 && !showLockedOpus) {
    return (
      <div className={position}>
        <span
          data-testid="workspace-model-trigger"
          className="inline-flex items-center gap-x-2 px-3 py-1.5 rounded-xl bg-zinc-800/90 light:bg-slate-100 border border-zinc-700/70 light:border-slate-200/90 text-xs font-medium text-zinc-200 light:text-slate-800 shadow-sm"
          title={t("chat_window.model.only_model")}
        >
          <span
            aria-hidden="true"
            className="w-1.5 h-1.5 rounded-full bg-emerald-400 light:bg-sky-500 shrink-0"
          />
          <span className="truncate">{current.model}</span>
          {currentBadge && (
            <span className="shrink-0 rounded-md bg-white/10 light:bg-white px-1.5 py-0.5 text-[10px] font-medium text-zinc-300 light:text-slate-600 light:border light:border-slate-200/80">
              {currentBadge}
            </span>
          )}
        </span>
      </div>
    );
  }

  return (
    <>
      {open && <div className="fixed inset-0 z-20" onClick={() => close()} />}
      <div className={position}>
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          data-testid="workspace-model-trigger"
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={t("chat_window.model.picker_label", {
            model: current.model,
          })}
          title={disabled ? t("chat_window.model.locked") : undefined}
          onClick={() => setOpen(!open)}
          className={`group border cursor-pointer px-3 py-1.5 flex items-center gap-x-2 rounded-xl transition-all disabled:cursor-not-allowed disabled:opacity-50 max-w-full shadow-sm ${
            open
              ? "bg-zinc-800 border-zinc-600 light:bg-white light:border-sky-300 light:ring-2 light:ring-sky-500/15"
              : "bg-zinc-800/90 border-zinc-700/80 hover:bg-zinc-800 light:bg-slate-50/95 light:border-slate-200/90 light:hover:bg-white light:hover:border-slate-300"
          }`}
        >
          <span
            aria-hidden="true"
            className="w-1.5 h-1.5 rounded-full bg-emerald-400 light:bg-sky-500 shrink-0"
          />
          <span className="text-xs font-semibold text-white light:text-slate-800 truncate">
            {current.model}
          </span>
          {currentBadge && (
            <span className="hidden sm:inline-block shrink-0 rounded-md bg-white/10 light:bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-zinc-300 light:text-sky-700">
              {currentBadge}
            </span>
          )}
          <CaretDown
            size={11}
            weight="bold"
            className={`shrink-0 text-zinc-400 light:text-slate-500 transition-transform duration-150 ${
              open ? "rotate-180" : ""
            }`}
          />
        </button>

        {open && (
          <div
            id={panelId}
            ref={panelRef}
            role="group"
            data-testid="workspace-model-menu"
            aria-label={t("chat_window.model.allowed_models")}
            onKeyDown={(e) => e.key === "Escape" && close()}
            className="absolute left-0 top-full mt-1.5 min-w-[292px] py-1.5 bg-zinc-800 light:bg-white border border-zinc-700 light:border-slate-200 rounded-xl shadow-xl overflow-hidden z-30"
          >
            <p className="px-3 pt-1 pb-1.5 text-[11px] font-medium text-zinc-400 light:text-slate-400 uppercase tracking-wider">
              {t("chat_window.model.allowed_models")}
            </p>
            {models.map((model) => {
              const selected = sameModel(model, current);
              const badge = shortProviderLabel(model, isZh);
              return (
                <button
                  key={`${model.provider}/${model.model}`}
                  type="button"
                  data-model-id={model.model}
                  aria-pressed={selected}
                  onClick={() => pick(model)}
                  className={`w-full flex items-center justify-between gap-x-3 px-3 py-2 text-left border-none cursor-pointer transition-colors outline-none ${
                    selected
                      ? "bg-zinc-700/70 light:bg-sky-50/70"
                      : "bg-transparent hover:bg-zinc-700/50 light:hover:bg-slate-50"
                  }`}
                >
                  <span className="flex flex-col min-w-0">
                    <span className="text-xs font-semibold text-white light:text-slate-900 truncate">
                      {model.model}
                    </span>
                    <span className="text-[11px] text-zinc-400 light:text-slate-500">
                      {badge}
                      {model.default
                        ? ` · ${t("chat_window.model.default")}`
                        : ""}
                    </span>
                  </span>
                  {selected && (
                    <Check
                      size={14}
                      weight="bold"
                      className="text-emerald-400 light:text-sky-600 shrink-0"
                    />
                  )}
                </button>
              );
            })}
            {showLockedOpus && (
              <button
                type="button"
                data-model-id={RESTRICTED_OPUS_MODEL}
                data-model-locked="true"
                aria-disabled="true"
                title={opusDeniedText}
                onClick={() =>
                  showToast(opusDeniedText, "warning", { clear: true })
                }
                className="w-full flex items-center justify-between gap-x-3 px-3 py-2 text-left border-t border-zinc-700/60 light:border-slate-100 cursor-not-allowed bg-zinc-900/35 light:bg-slate-50/80 transition-colors outline-none"
              >
                <span className="flex flex-col min-w-0">
                  <span className="inline-flex items-center gap-x-1.5 text-xs font-semibold text-zinc-400 light:text-slate-400 truncate">
                    <span>{RESTRICTED_OPUS_MODEL}</span>
                    <span className="rounded px-1 py-0.2 text-[10px] font-normal bg-zinc-700/60 text-zinc-400 light:bg-slate-200/80 light:text-slate-500">
                      Claude
                    </span>
                  </span>
                  <span className="text-[11px] font-medium text-amber-400/90 light:text-amber-600 mt-0.5">
                    {opusDeniedText}
                  </span>
                </span>
                <LockKey
                  size={14}
                  weight="duotone"
                  className="text-amber-400/80 light:text-amber-500 shrink-0"
                />
              </button>
            )}
            {user?.role === "admin" && (
              <Link
                to={paths.workspace.settings.chatSettings(slug)}
                className="mt-1 flex items-center gap-x-2 border-t border-zinc-700 light:border-slate-100 px-3 py-2 text-xs text-zinc-400 light:text-slate-500 hover:text-white light:hover:text-slate-900"
              >
                <GearSix size={14} />
                {t("chat_window.model.manage")}
              </Link>
            )}
          </div>
        )}
      </div>
    </>
  );
}

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { isMobile } from "react-device-detect";
import { CaretDown, Check, GearSix } from "@phosphor-icons/react";
import useUser from "@/hooks/useUser";
import Workspace from "@/models/workspace";
import paths from "@/utils/paths";
import showToast from "@/utils/toast";
import { SIDEBAR_TOGGLE_EVENT } from "@/components/Sidebar/SidebarToggle";
import {
  MODEL_NOT_ALLOWED_EVENT,
  getModelChoice,
  sameModel,
  setModelChoice,
} from "@/utils/chat/modelChoice";

const PROVIDER_NAMES = {
  "generic-openai": "Generic OpenAI",
  litellm: "LiteLLM",
};
const providerName = (id) => PROVIDER_NAMES[id] ?? id;

/**
 * Model picker of a workspace chat. It lists only the models the workspace
 * allows (its allowlist, or just the default model). A pick is kept in this
 * browser per workspace and applies to the next messages only: the workspace's
 * own settings never change. With a single allowed model it is a read-only label
 * that shows which model answers. Disabled while a response is streaming.
 * @param {Object} props
 * @param {string|null} props.workspaceSlug
 * @param {boolean} props.disabled - true while a response is streaming
 */
export default function WorkspaceModelPicker({
  workspaceSlug = null,
  disabled = false,
}) {
  const { t } = useTranslation();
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
    // A pick the workspace no longer allows falls back to the default model.
    const stored = getModelChoice(slug);
    if (stored && data && !data.models.some((m) => sameModel(m, stored))) {
      setModelChoice(slug, null);
      setChoice(null);
    } else setChoice(stored);
  }, [slug]);

  useEffect(() => {
    load();
  }, [load]);

  // The server refused the picked model: it was dropped, so show the default.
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

  // Keyboard users land on the current model when the list opens.
  useEffect(() => {
    if (open) panelRef.current?.querySelector("[aria-pressed=true]")?.focus();
  }, [open]);

  if (!slug || isMobile || !options?.models?.length) return null;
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

  const position = `hidden md:block absolute top-2 z-30 transition-all duration-500 ${
    sidebarOpen ? "left-3" : "left-11"
  }`;

  if (models.length === 1)
    return (
      <div className={position}>
        <span
          className="block px-2.5 py-1 text-xs text-zinc-500 light:text-slate-500"
          title={t("chat_window.model.only_model")}
        >
          {current.model}
        </span>
      </div>
    );

  return (
    <>
      {open && <div className="fixed inset-0 z-20" onClick={() => close()} />}
      <div className={position}>
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={t("chat_window.model.picker_label", {
            model: current.model,
          })}
          title={disabled ? t("chat_window.model.locked") : undefined}
          onClick={() => setOpen(!open)}
          className={`group border-none cursor-pointer px-2.5 py-1 flex items-center gap-x-1 rounded-full transition-all disabled:cursor-not-allowed disabled:opacity-50 ${
            open
              ? "bg-zinc-700 light:bg-slate-200"
              : "hover:bg-zinc-700 light:hover:bg-slate-200"
          }`}
        >
          <span
            className={`text-xs ${
              open
                ? "text-white light:text-slate-800"
                : "text-zinc-500 light:text-slate-500 group-hover:text-white light:group-hover:text-slate-800"
            }`}
          >
            {current.model}
          </span>
          <CaretDown
            size={10}
            weight="bold"
            className="text-zinc-500 light:text-slate-500"
          />
        </button>

        {open && (
          <div
            id={panelId}
            ref={panelRef}
            role="group"
            aria-label={t("chat_window.model.allowed_models")}
            onKeyDown={(e) => e.key === "Escape" && close()}
            className="absolute left-0 top-full mt-1 min-w-[260px] py-1 bg-zinc-800 light:bg-white border border-zinc-700 light:border-slate-300 rounded-xl shadow-lg overflow-hidden"
          >
            <p className="px-3 pt-1.5 pb-1 text-[11px] text-zinc-400 light:text-slate-500">
              {t("chat_window.model.allowed_models")}
            </p>
            {models.map((model) => {
              const selected = sameModel(model, current);
              return (
                <button
                  key={`${model.provider}/${model.model}`}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => pick(model)}
                  className="w-full flex items-center justify-between gap-x-3 px-3 py-2 text-left border-none bg-transparent hover:bg-zinc-700 light:hover:bg-slate-100 focus-visible:bg-zinc-700 light:focus-visible:bg-slate-100 outline-none"
                >
                  <span className="flex flex-col">
                    <span className="text-sm text-white light:text-slate-900">
                      {model.model}
                    </span>
                    <span className="text-[11px] text-zinc-400 light:text-slate-500">
                      {providerName(model.provider)}
                      {model.default
                        ? ` · ${t("chat_window.model.default")}`
                        : ""}
                    </span>
                  </span>
                  {selected && (
                    <Check
                      size={14}
                      weight="bold"
                      className="text-white light:text-slate-900"
                    />
                  )}
                </button>
              );
            })}
            {user?.role === "admin" && (
              <Link
                to={paths.workspace.settings.chatSettings(slug)}
                className="mt-1 flex items-center gap-x-2 border-t border-zinc-700 light:border-slate-200 px-3 py-2 text-xs text-zinc-400 light:text-slate-500 hover:text-white light:hover:text-slate-900"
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

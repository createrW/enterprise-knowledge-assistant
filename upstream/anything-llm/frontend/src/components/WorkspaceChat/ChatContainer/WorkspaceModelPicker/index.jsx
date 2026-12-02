import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { GearSix } from "@phosphor-icons/react";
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

function shortProviderLabel(model) {
  const raw =
    model?.label || PROVIDER_NAMES[model?.provider] || model?.provider || "";
  if (/claude|anthropic/i.test(raw)) return "Claude";
  if (/self-hosted|自部署/i.test(raw)) return "Self-Hosted";
  if (/litellm/i.test(raw)) return "LiteLLM";
  return raw;
}

/**
 * 聊天区左上角平铺式模型选择胶囊栏（紧邻侧边栏折叠按钮右侧）。
 * 直接展示当前工作区白名单内的可选模型，单次点击即可切换，无需展开二级下拉菜单。
 */
export default function WorkspaceModelPicker({
  workspaceSlug = null,
  disabled = false,
}) {
  const { t } = useTranslation();
  const { slug: urlSlug } = useParams();
  const slug = urlSlug ?? workspaceSlug;
  const { user } = useUser();
  const [options, setOptions] = useState(null);
  const [choice, setChoice] = useState(() => getModelChoice(slug));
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

  if (!slug || !options?.models?.length) return null;
  const models = options.models;
  const current =
    models.find((m) => sameModel(m, choice)) ??
    models.find((m) => m.default) ??
    models[0];

  function pick(model) {
    if (disabled) return;
    const next = model.default ? null : model;
    setModelChoice(slug, next);
    setChoice(next);
  }

  const position = `block absolute top-2.5 z-30 max-w-[calc(100%-6.5rem)] transition-all duration-300 left-12 ${
    sidebarOpen ? "md:left-4" : "md:left-12"
  }`;

  const single = models.length === 1;

  return (
    <div className={position}>
      <div
        role="group"
        aria-label={t("chat_window.model.allowed_models")}
        data-testid="workspace-model-pills"
        className="inline-flex flex-wrap items-center gap-1 rounded-xl bg-zinc-800/90 light:bg-slate-100/95 border border-zinc-700/80 light:border-slate-200/90 p-1 shadow-sm backdrop-blur-sm"
      >
        {models.map((model) => {
          const selected = sameModel(model, current);
          const badge = shortProviderLabel(model);
          return (
            <button
              key={`${model.provider}/${model.model}`}
              type="button"
              disabled={disabled || single}
              aria-pressed={selected}
              data-model-id={model.model}
              title={
                disabled
                  ? t("chat_window.model.locked")
                  : single
                    ? t("chat_window.model.only_model")
                    : `${model.model}${badge ? ` · ${badge}` : ""}`
              }
              onClick={() => !single && pick(model)}
              className={`border-none inline-flex items-center gap-x-1.5 px-2.5 py-1 rounded-lg text-xs transition-all outline-none ${
                single ? "cursor-default" : "cursor-pointer"
              } disabled:opacity-80 ${
                selected
                  ? "bg-zinc-700 text-white font-semibold shadow-sm light:bg-white light:text-slate-900 light:ring-1 light:ring-slate-200/90"
                  : "bg-transparent text-zinc-400 hover:text-zinc-100 hover:bg-zinc-700/50 light:text-slate-600 light:hover:text-slate-900 light:hover:bg-white/70"
              }`}
            >
              <span
                aria-hidden="true"
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  selected
                    ? "bg-emerald-400 light:bg-sky-500"
                    : "bg-zinc-600 light:bg-slate-300"
                }`}
              />
              <span className="truncate max-w-[165px]">{model.model}</span>
              {badge && (
                <span
                  className={`hidden sm:inline-block shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium leading-none ${
                    selected
                      ? "bg-white/15 text-zinc-200 light:bg-sky-50 light:text-sky-700"
                      : "bg-white/5 text-zinc-400 light:bg-slate-200/70 light:text-slate-500"
                  }`}
                >
                  {badge}
                </span>
              )}
            </button>
          );
        })}
        {user?.role === "admin" && (
          <Link
            to={paths.workspace.settings.chatSettings(slug)}
            title={t("chat_window.model.manage")}
            aria-label={t("chat_window.model.manage")}
            className="ml-0.5 inline-flex items-center justify-center w-6 h-6 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-700/60 light:text-slate-500 light:hover:text-slate-900 light:hover:bg-white/80"
          >
            <GearSix size={13} />
          </Link>
        )}
      </div>
    </div>
  );
}

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import System from "@/models/system";
import Workspace from "@/models/workspace";
import useUser from "@/hooks/useUser";
import { SavedIndicator, useAutosaveForm } from "@/components/AutosaveForm";
import { sameModel } from "@/utils/chat/modelChoice";

const PROVIDER_NAMES = {
  "generic-openai": "Generic OpenAI",
  litellm: "LiteLLM",
  anthropic: "Anthropic (Claude)",
};
const providerName = (id, labels = {}) =>
  labels[id] || PROVIDER_NAMES[id] || id;

/**
 * 管理员选择成员可以在此工作区的对话中选用哪些模型。
 * 候选项是所有已配置提供方的模型（来自其模型列表）。
 * 未选择时只允许默认模型，选择时
 * 必须包含默认模型；服务端会拒绝其他任何值，
 * 原因显示在此处（`error`）。
 * @param {Object} props
 * @param {{slug: string}} props.workspace
 * @param {string|null} props.error - 上次保存被拒绝的原因
 */
export default function AllowedModelsSelection({ workspace, error = null }) {
  const { t } = useTranslation();
  const { user } = useUser();
  const { markDirty, save } = useAutosaveForm();
  const headingId = useId();
  const [info, setInfo] = useState(null);
  // 加载失败时显示原因与重试，而不是整个区块消失（U7，frontend-6）。
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [candidates, setCandidates] = useState([]);
  const [selected, setSelected] = useState([]);
  const rollbackRef = useRef([]);
  const prevErrorRef = useRef(error);
  const canEdit = !user || user.role === "admin";

  const labelsByProvider = useMemo(() => {
    const map = {};
    for (const m of info?.models ?? []) {
      if (m?.provider && m?.label) map[m.provider] = m.label;
    }
    return map;
  }, [info]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const data = await Workspace.models(workspace.slug);
      if (cancelled) return;
      setLoadFailed(!data);
      if (!data) return;
      setInfo(data);
      const initial = data.allowlist ?? [];
      rollbackRef.current = initial;
      setSelected(initial);
      if (!canEdit) return;
      const lists = await Promise.all(
        (data.providers ?? []).map(async (provider) => {
          const { models = [], error } = await System.customModels(provider);
          return {
            provider,
            models: models
              .map((model) => model.id)
              .filter((id) => Boolean(id) && !/embed/i.test(id)),
            error,
          };
        })
      );
      if (!cancelled) setCandidates(lists);
    })();
    return () => {
      cancelled = true;
    };
  }, [workspace.slug, canEdit, attempt]);

  // 父组件保存失败并设置 error 时，把复选状态回滚到修改前的列表。
  useEffect(() => {
    if (error && !prevErrorRef.current) {
      setSelected(rollbackRef.current);
    }
    prevErrorRef.current = error;
  }, [error]);

  function toggle(choice) {
    if (!error) rollbackRef.current = selected;
    setSelected((list) =>
      list.some((entry) => sameModel(entry, choice))
        ? list.filter((entry) => !sameModel(entry, choice))
        : [...list, choice]
    );
    markDirty("allowedModels");
    save();
  }

  if (!info) {
    if (!loadFailed) return null;
    return (
      <div className="flex flex-col gap-y-[8px]">
        <p className="block input-label">{t("chat.allowed_models.title")}</p>
        <p role="alert" className="text-xs text-red-400 light:text-red-600">
          {t("chat.allowed_models.load_failed")}{" "}
          <button
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
            className="text-blue-300 light:text-blue-600 hover:underline"
          >
            {t("chat.allowed_models.retry")}
          </button>
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-y-[8px]">
      <div className="flex flex-col gap-y-[8px]">
        <p id={headingId} className="block input-label">
          {t("chat.allowed_models.title")}
          <SavedIndicator name="allowedModels" />
        </p>
        <p className="text-white text-opacity-60 text-xs font-medium">
          {t("chat.allowed_models.description")}
        </p>
      </div>
      {/* 只有管理员能改白名单：非管理员的表单里不带这个字段。U5 起非管理员拿不到
          白名单原文，带上空列表会被服务端当成修改而拒绝整次保存。 */}
      {canEdit && (
        <input
          type="hidden"
          name="allowedModels"
          value={JSON.stringify(selected)}
        />
      )}

      {canEdit ? (
        <div
          role="group"
          aria-labelledby={headingId}
          className="flex flex-col gap-y-3 rounded-lg bg-theme-settings-input-bg p-3"
        >
          {candidates.map(({ provider, models, error: listError }) => (
            <fieldset key={provider} className="flex flex-col gap-y-1">
              <legend className="mb-1 text-xs font-medium text-white text-opacity-60 light:text-slate-600">
                {providerName(provider, labelsByProvider)}
              </legend>
              {listError && (
                <p className="text-xs text-red-400">
                  {t("chat.allowed_models.list_failed", { error: listError })}
                </p>
              )}
              {models.map((model) => {
                const choice = { provider, model };
                const isDefault = sameModel(info.default, choice);
                return (
                  <label
                    key={model}
                    className="flex items-center gap-x-2 text-sm text-white light:text-slate-900 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={selected.some((entry) =>
                        sameModel(entry, choice)
                      )}
                      // 隐藏字段携带该列表；不让这些控件进入表单。
                      onChange={(e) => {
                        e.stopPropagation();
                        toggle(choice);
                      }}
                    />
                    {model}
                    {isDefault && (
                      <span className="rounded-full bg-white/10 light:bg-slate-200 px-1.5 py-0.5 text-[11px] text-white text-opacity-80 light:text-slate-700">
                        {t("chat.allowed_models.default")}
                      </span>
                    )}
                  </label>
                );
              })}
            </fieldset>
          ))}
        </div>
      ) : (
        <p className="text-sm text-white light:text-slate-900">
          {/* 非管理员看到的是实际可选的模型（服务端只把白名单原文给管理员）。 */}
          {(info.models ?? []).length
            ? info.models
                .map(
                  (entry) =>
                    `${entry.model} (${entry.label || providerName(entry.provider, labelsByProvider)})`
                )
                .join(", ")
            : t("chat.allowed_models.empty")}
        </p>
      )}

      {canEdit && selected.length === 0 && (
        <p className="text-xs text-white text-opacity-60">
          {t("chat.allowed_models.empty")}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-400 light:text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}

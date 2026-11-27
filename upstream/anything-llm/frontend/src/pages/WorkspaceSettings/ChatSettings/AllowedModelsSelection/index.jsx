import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import System from "@/models/system";
import Workspace from "@/models/workspace";
import useUser from "@/hooks/useUser";
import { SavedIndicator, useAutosaveForm } from "@/components/AutosaveForm";
import { sameModel } from "@/utils/chat/modelChoice";

const PROVIDER_NAMES = {
  "generic-openai": "Generic OpenAI",
  litellm: "LiteLLM",
};
const providerName = (id) => PROVIDER_NAMES[id] ?? id;

/**
 * Administrators choose which models members may pick in this workspace's
 * chats. Candidates are the models of every configured provider (from their
 * model lists). No selection allows only the default model, and a selection
 * must include the default model; the server refuses anything else and the
 * reason is shown here (`error`).
 * @param {Object} props
 * @param {{slug: string}} props.workspace
 * @param {string|null} props.error - why the last save was refused
 */
export default function AllowedModelsSelection({ workspace, error = null }) {
  const { t } = useTranslation();
  const { user } = useUser();
  const { markDirty, save } = useAutosaveForm();
  const headingId = useId();
  const [info, setInfo] = useState(null);
  const [candidates, setCandidates] = useState([]);
  const [selected, setSelected] = useState([]);
  const canEdit = !user || user.role === "admin";

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const data = await Workspace.models(workspace.slug);
      if (cancelled || !data) return;
      setInfo(data);
      setSelected(data.allowlist ?? []);
      if (!canEdit) return;
      const lists = await Promise.all(
        (data.providers ?? []).map(async (provider) => {
          const { models = [], error } = await System.customModels(provider);
          return {
            provider,
            models: models.map((model) => model.id).filter(Boolean),
            error,
          };
        })
      );
      if (!cancelled) setCandidates(lists);
    })();
    return () => {
      cancelled = true;
    };
  }, [workspace.slug, canEdit]);

  function toggle(choice) {
    setSelected((list) =>
      list.some((entry) => sameModel(entry, choice))
        ? list.filter((entry) => !sameModel(entry, choice))
        : [...list, choice]
    );
    markDirty("allowedModels");
    save();
  }

  if (!info) return null;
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
      <input
        type="hidden"
        name="allowedModels"
        value={JSON.stringify(selected)}
      />

      {canEdit ? (
        <div
          role="group"
          aria-labelledby={headingId}
          className="flex flex-col gap-y-3 rounded-lg bg-theme-settings-input-bg p-3"
        >
          {candidates.map(({ provider, models, error: listError }) => (
            <fieldset key={provider} className="flex flex-col gap-y-1">
              <legend className="mb-1 text-xs font-medium text-white text-opacity-60 light:text-slate-600">
                {providerName(provider)}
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
                      // The hidden field carries the list; keep these out of the form.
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
          {(info.allowlist ?? []).length
            ? info.allowlist
                .map(
                  (entry) => `${entry.model} (${providerName(entry.provider)})`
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

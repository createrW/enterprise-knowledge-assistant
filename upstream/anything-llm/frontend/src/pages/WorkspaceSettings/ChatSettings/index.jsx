import System from "@/models/system";
import Workspace from "@/models/workspace";
import showToast from "@/utils/toast";
import { castToType } from "@/utils/types";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import AutosaveForm from "@/components/AutosaveForm";
import ChatHistorySettings from "./ChatHistorySettings";
import ChatPromptSettings from "./ChatPromptSettings";
import ChatTemperatureSettings from "./ChatTemperatureSettings";
import ChatModeSelection from "./ChatModeSelection";
import WorkspaceLLMSelection from "./WorkspaceLLMSelection";
import ChatQueryRefusalResponse from "./ChatQueryRefusalResponse";
import AllowedModelsSelection from "./AllowedModelsSelection";

export default function ChatSettings({ workspace }) {
  const { t } = useTranslation();
  const [settings, setSettings] = useState(null);
  // Why the last save was refused (e.g. the default model is not allowed).
  const [saveError, setSaveError] = useState(null);
  useEffect(() => {
    async function fetchSettings() {
      const _settings = await System.keys();
      setSettings(_settings ?? {});
    }
    fetchSettings();
  }, []);

  const handleUpdate = async (formEl) => {
    const data = {};
    const form = new FormData(formEl);
    for (var [key, value] of form.entries()) data[key] = castToType(key, value);

    const {
      workspace: updatedWorkspace,
      message,
      code,
      params,
    } = await Workspace.update(workspace.slug, data);
    if (!updatedWorkspace) {
      const reason = code
        ? t(`chat.allowed_models.errors.${code}`, {
            ...(params ?? {}),
            defaultValue: message,
          })
        : message;
      setSaveError(reason);
      showToast(`Error: ${reason}`, "error", { clear: true });
      // Returning false keeps the fields dirty so the next save retries them.
      return false;
    }
    setSaveError(null);
    return true;
  };

  if (!workspace || !settings) return null;
  return (
    <div id="workspace-chat-settings-container" className="relative">
      <AutosaveForm
        onSave={handleUpdate}
        id="chat-settings-form"
        className="w-full xl:w-1/2 flex flex-col gap-y-[32px]"
      >
        <WorkspaceLLMSelection settings={settings} workspace={workspace} />
        <AllowedModelsSelection workspace={workspace} error={saveError} />
        <ChatModeSelection workspace={workspace} />
        <ChatHistorySettings workspace={workspace} />
        <ChatPromptSettings workspace={workspace} />
        <ChatQueryRefusalResponse workspace={workspace} />
        <ChatTemperatureSettings workspace={workspace} />
      </AutosaveForm>
    </div>
  );
}

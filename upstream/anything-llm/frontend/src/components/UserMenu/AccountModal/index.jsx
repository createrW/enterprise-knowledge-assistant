import { useLanguageOptions } from "@/hooks/useLanguageOptions";
import usePfp from "@/hooks/usePfp";
import System from "@/models/system";
import Appearance from "@/models/appearance";
import { AUTH_USER } from "@/utils/constants";
import showToast from "@/utils/toast";
import { Info, Plus } from "@phosphor-icons/react";
import Modal, {
  ModalHeader,
  ModalBody,
  ModalFooter,
  ModalInput,
  ModalTextarea,
  ModalLabel,
  ModalHint,
  ModalPrimaryButton,
  ModalSecondaryButton,
} from "@/components/lib/Modal";
import moment from "moment";
import ApiKeys from "@/models/apiKeys";
import McpCredentials from "@/models/mcpCredentials";
import useInFlightGuard from "@/hooks/useInFlightGuard";
import NewApiKeyModal from "@/pages/GeneralSettings/ApiKeys/NewApiKeyModal";
import { maskedSecret } from "@/pages/GeneralSettings/ApiKeys/ApiKeyRow";
import { useTheme } from "@/hooks/useTheme";
import PalettePicker from "@/palettes/PalettePicker";
import { useTranslation } from "react-i18next";
import { useState, useEffect, useRef } from "react";
import { Tooltip } from "react-tooltip";
import { safeJsonParse } from "@/utils/request";
import Toggle from "@/components/lib/Toggle";
import {
  USERNAME_MIN_LENGTH,
  USERNAME_MAX_LENGTH,
  USERNAME_PATTERN,
} from "@/utils/username";

/**
 * @param {Object} props
 * @param {"tool-credentials"|null} [props.initialSection] - 模态框打开时要滚动到可见位置
 *   并获得焦点的分区
 */
export default function AccountModal({
  user,
  hideModal,
  initialSection = null,
}) {
  const { pfp, setPfp } = usePfp();
  const { t } = useTranslation();

  const handleFileUpload = async (event) => {
    const file = event.target.files[0];
    if (!file) return false;

    const formData = new FormData();
    formData.append("file", file);
    const { success, error } = await System.uploadPfp(formData);
    if (!success) {
      showToast(t("profile_settings.failed_upload", { error }), "error");
      return;
    }

    const pfpUrl = await System.fetchPfp(user.id);
    setPfp(pfpUrl);
    showToast(t("profile_settings.upload_success"), "success");
  };

  const handleRemovePfp = async () => {
    const { success, error } = await System.removePfp();
    if (!success) {
      showToast(t("profile_settings.failed_remove", { error }), "error");
      return;
    }

    setPfp(null);
  };

  const handleUpdate = async (e) => {
    e.preventDefault();

    const data = {};
    const form = new FormData(e.target);
    for (var [key, value] of form.entries()) {
      if (!value && key !== "bio") continue;
      data[key] = value;
    }

    const { success, error } = await System.updateUser(data);
    if (success) {
      let storedUser = safeJsonParse(localStorage.getItem(AUTH_USER), null);
      if (storedUser) {
        storedUser.username = data.username;
        storedUser.bio = data.bio;
        localStorage.setItem(AUTH_USER, JSON.stringify(storedUser));
      }
      showToast(t("profile_settings.profile_updated"), "success", {
        clear: true,
      });
      hideModal();
    } else {
      showToast(t("profile_settings.failed_update_user", { error }), "error");
    }
  };
  return (
    <Modal isOpen={true} onClose={hideModal} size="lg">
      <form onSubmit={handleUpdate} className="flex flex-col gap-y-5">
        <ModalHeader
          title={t("profile_settings.edit_account")}
          onClose={hideModal}
        />
        <ModalBody>
          <div className="flex flex-col md:flex-row items-center justify-center gap-8">
            <div className="flex flex-col items-center">
              <label className="group w-48 h-48 flex flex-col items-center justify-center bg-zinc-800 hover:bg-zinc-700 light:bg-sky-100 light:hover:bg-transparent transition-colors duration-300 rounded-full border-2 border-dashed border-white light:border-slate-400 cursor-pointer hover:opacity-60">
                <input
                  id="logo-upload"
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={handleFileUpload}
                />
                {pfp ? (
                  <img
                    src={pfp}
                    alt="User profile picture"
                    className="w-48 h-48 rounded-full object-cover bg-white"
                  />
                ) : (
                  <div className="flex flex-col items-center justify-center p-3">
                    <Plus className="w-8 h-8 text-zinc-400 light:text-slate-500 m-2" />
                    <span className="text-zinc-400 light:text-slate-500 text-sm font-semibold">
                      {t("profile_settings.profile_picture")}
                    </span>
                    <span className="text-zinc-400 light:text-slate-500 text-xs">
                      800 x 800
                    </span>
                  </div>
                )}
              </label>
              {pfp && (
                <button
                  type="button"
                  onClick={handleRemovePfp}
                  className="border-none bg-transparent mt-3 text-zinc-400 light:text-slate-500 text-sm font-medium hover:underline"
                >
                  {t("profile_settings.remove_profile_picture")}
                </button>
              )}
            </div>
          </div>
          <ModalInput
            label={t("profile_settings.username")}
            name="username"
            type="text"
            placeholder="User's username"
            minLength={USERNAME_MIN_LENGTH}
            maxLength={USERNAME_MAX_LENGTH}
            pattern={USERNAME_PATTERN}
            defaultValue={user.username}
            required
            autoComplete="off"
            hint={t("common.username_requirements")}
          />
          <ModalInput
            label={t("profile_settings.new_password")}
            name="password"
            type="password"
            placeholder={`${user.username}'s new password`}
            minLength={8}
            hint={t("profile_settings.password_description")}
          />
          <ModalTextarea
            label="Bio"
            name="bio"
            placeholder="Tell us about yourself..."
            defaultValue={user.bio}
            rows={4}
          />
          <div className="flex gap-x-16">
            <div className="flex flex-col gap-y-6">
              <ThemePreference />
              <LanguagePreference />
            </div>
            <div className="flex flex-col gap-y-6">
              <AutoSubmitPreference />
              <AutoSpeakPreference />
            </div>
          </div>
          <MyApiKeys />
          <ToolCredentials
            focusOnOpen={initialSection === "tool-credentials"}
          />
        </ModalBody>
        <ModalFooter>
          <ModalSecondaryButton type="button" onClick={hideModal}>
            {t("profile_settings.cancel")}
          </ModalSecondaryButton>
          <ModalPrimaryButton type="submit">
            {t("profile_settings.update_account")}
          </ModalPrimaryButton>
        </ModalFooter>
      </form>
    </Modal>
  );
}

/**
 * 用户自己的开发者 API key，例如供 AnythingLLM CLI 使用。key 以该用户的身份
 * 执行，权限与其完全一致；密钥只显示一次。
 */
function MyApiKeys() {
  const { t } = useTranslation();
  const [apiKeys, setApiKeys] = useState([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [failed, setFailed] = useState(false);

  const refresh = async () => {
    const { apiKeys: found = [], error } = await ApiKeys.mine();
    setFailed(!!error);
    setApiKeys(found);
    setLoading(false);
  };

  useEffect(() => {
    refresh();
  }, []);

  const revoke = async (apiKey) => {
    if (!window.confirm(t("api.row.revokeConfirm"))) return;
    const { success, error } = await ApiKeys.revoke(apiKey.id);
    if (!success) {
      showToast(t("api.messages.error", { error }), "error");
      return;
    }
    setApiKeys((keys) => keys.filter((key) => key.id !== apiKey.id));
  };

  return (
    <section
      className="flex flex-col gap-y-2"
      aria-labelledby="my-api-keys-title"
    >
      <div className="flex items-center justify-between">
        <h3
          id="my-api-keys-title"
          className="text-sm font-medium text-zinc-50 light:text-slate-700"
        >
          {t("api.mine.title")}
        </h3>
        <button
          type="button"
          onClick={() => setCreating(true)}
          className="flex items-center gap-x-1 text-xs font-medium text-blue-300 light:text-blue-600 hover:underline"
        >
          <Plus size={14} weight="bold" />
          {t("api.mine.create")}
        </button>
      </div>
      <ModalHint>{t("api.mine.description")}</ModalHint>
      {failed && (
        <p
          role="alert"
          className="flex items-center gap-x-2 text-xs text-red-400 light:text-red-600"
        >
          {t("api.mine.load_failed")}
          <button
            type="button"
            onClick={refresh}
            className="underline hover:no-underline"
          >
            {t("api.mine.reload")}
          </button>
        </p>
      )}
      {!loading && !failed && apiKeys.length === 0 && (
        <p className="text-xs text-zinc-400 light:text-slate-500">
          {t("api.mine.empty")}
        </p>
      )}
      {apiKeys.length > 0 && (
        <ul className="flex flex-col divide-y divide-zinc-800 light:divide-slate-200 border border-zinc-800 light:border-slate-300 rounded-lg">
          {apiKeys.map((apiKey) => (
            <li
              key={apiKey.id}
              className="flex items-center justify-between gap-x-4 px-3 py-2 text-xs"
            >
              <div className="flex flex-col min-w-0">
                <span className="text-zinc-100 light:text-slate-900 truncate">
                  {apiKey.name || t("api.row.unnamed")}
                </span>
                <code className="font-mono text-zinc-400 light:text-slate-500">
                  {maskedSecret(apiKey)}
                </code>
              </div>
              <div className="flex items-center gap-x-4 text-zinc-400 light:text-slate-500 whitespace-nowrap">
                <span>
                  {apiKey.lastUsedAt
                    ? t("api.mine.lastUsed", {
                        time: moment(apiKey.lastUsedAt).fromNow(),
                      })
                    : t("api.row.neverUsed")}
                </span>
                <button
                  type="button"
                  onClick={() => revoke(apiKey)}
                  className="text-red-300 light:text-red-600 hover:underline"
                >
                  {t("api.row.revoke")}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {/*
        Escape 在此模态框打开期间被吞掉（onClose 为空操作）：否则它会
        关闭下层的账户模态框，并跳过“密钥尚未复制”的
        确认。模态框通过自身的 Done/关闭按钮关闭。
      */}
      <Modal isOpen={creating} onClose={() => {}}>
        <NewApiKeyModal
          closeModal={() => setCreating(false)}
          onSuccess={refresh}
          createKey={ApiKeys.create}
        />
      </Modal>
    </section>
  );
}

/**
 * 用户自己的凭证，用于其部门可使用的工具服务（需要每个用户各自凭证的 MCP
 * 服务器）。值只可写入：此列表只知道
 * 是否已配置。位于账户表单内，因此其
 * 输入框不带 name，按 Enter 保存的是该凭证而不是整个表单。
 */
function ToolCredentials({ focusOnOpen = false }) {
  const { t } = useTranslation();
  const titleRef = useRef(null);
  const [servers, setServers] = useState(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(null);
  const [value, setValue] = useState("");
  const [errors, setErrors] = useState({});
  // 回车与按钮共用一个同步守卫（U7，frontend-10）。
  const [busy, guarded] = useInFlightGuard();

  const refresh = async () => {
    const found = await McpCredentials.list();
    setFailed(found === null);
    setServers(found ?? []);
  };

  useEffect(() => {
    refresh();
  }, []);

  // 从“缺少凭证”卡片打开：显示此分区，而不是账户表单
  // 的顶部。
  useEffect(() => {
    if (!focusOnOpen || servers === null) return;
    titleRef.current?.scrollIntoView({ block: "start" });
    titleRef.current?.focus();
  }, [focusOnOpen, servers === null]);

  const setError = (serverName, error) =>
    setErrors((current) => ({ ...current, [serverName]: error }));

  const startEditing = (serverName) => {
    setEditing(serverName);
    setValue("");
    setError(serverName, null);
  };

  // 失败原因：服务端给出的文案，或网关错误时的“服务暂不可用”。
  const failureText = (error, unavailable) =>
    error || (unavailable ? t("tool_credentials.unavailable") : "");

  const save = (serverName) =>
    guarded(async () => {
      if (!value.trim())
        return setError(serverName, t("tool_credentials.required"));
      const { configured, error, unavailable } = await McpCredentials.set(
        serverName,
        value
      );
      if (!configured)
        return setError(
          serverName,
          t("tool_credentials.save_failed", {
            error: failureText(error, unavailable),
          })
        );
      setEditing(null);
      setValue("");
      await refresh();
    });

  const remove = (serverName) =>
    guarded(async () => {
      if (
        !window.confirm(
          t("tool_credentials.remove_confirm", { server: serverName })
        )
      )
        return;
      const { configured, error, unavailable } =
        await McpCredentials.remove(serverName);
      if (configured !== false)
        return setError(
          serverName,
          t("tool_credentials.remove_failed", {
            error: failureText(error, unavailable),
          })
        );
      setError(serverName, null);
      await refresh();
    });

  return (
    <section
      id="tool-credentials"
      className="flex flex-col gap-y-2"
      aria-labelledby="tool-credentials-title"
    >
      <h3
        id="tool-credentials-title"
        ref={titleRef}
        tabIndex={-1}
        className="text-sm font-medium text-zinc-50 light:text-slate-700 outline-none"
      >
        {t("tool_credentials.title")}
      </h3>
      <ModalHint>{t("tool_credentials.description")}</ModalHint>
      {failed && (
        <p role="alert" className="text-xs text-red-400 light:text-red-600">
          {t("tool_credentials.load_failed")}{" "}
          <button
            type="button"
            onClick={refresh}
            className="text-blue-300 light:text-blue-600 hover:underline"
          >
            {t("tool_credentials.retry")}
          </button>
        </p>
      )}
      {servers?.length === 0 && !failed && (
        <p className="text-xs text-zinc-400 light:text-slate-500">
          {t("tool_credentials.empty")}
        </p>
      )}
      {servers?.length > 0 && (
        <ul className="flex flex-col divide-y divide-zinc-800 light:divide-slate-200 border border-zinc-800 light:border-slate-300 rounded-lg">
          {servers.map(
            ({ serverName, configured, needsReconfirm, unavailable }) => (
              <li key={serverName} className="flex flex-col gap-y-2 px-3 py-2">
                <div className="flex items-center justify-between gap-x-4 text-xs">
                  <div className="flex items-center gap-x-2 min-w-0">
                    <span className="text-zinc-100 light:text-slate-900 truncate">
                      {serverName}
                    </span>
                    <span
                      className={`whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] ${
                        configured && !needsReconfirm && !unavailable
                          ? "bg-green-500/20 text-green-300 light:text-green-700"
                          : "bg-amber-500/20 text-amber-300 light:text-amber-700"
                      }`}
                    >
                      {/* unavailable 优先于其它判断：此时调用必被拒绝
                        （mcp_config_unavailable），不能显示成绿色“已配置”（N3）。 */}
                      {unavailable
                        ? t("tool_credentials.unavailable")
                        : needsReconfirm
                          ? t("tool_credentials.needs_reconfirm")
                          : configured
                            ? t("tool_credentials.configured")
                            : t("tool_credentials.not_configured")}
                    </span>
                  </div>
                  {editing !== serverName && (
                    <div className="flex items-center gap-x-4 whitespace-nowrap">
                      <button
                        type="button"
                        disabled={unavailable}
                        onClick={() => startEditing(serverName)}
                        className="text-blue-300 light:text-blue-600 hover:underline disabled:opacity-50"
                      >
                        {configured
                          ? t("tool_credentials.replace")
                          : t("tool_credentials.set")}
                      </button>
                      {configured && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => remove(serverName)}
                          className="text-red-300 light:text-red-600 hover:underline disabled:opacity-50"
                        >
                          {t("tool_credentials.remove")}
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {editing === serverName && (
                  <div className="flex items-center gap-x-2">
                    <input
                      type="password"
                      autoComplete="off"
                      autoFocus
                      aria-label={t("tool_credentials.input_label", {
                        server: serverName,
                      })}
                      placeholder={t("tool_credentials.placeholder")}
                      value={value}
                      onChange={(e) => setValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key !== "Enter") return;
                        e.preventDefault();
                        save(serverName);
                      }}
                      className="flex-1 border-none bg-zinc-800 light:bg-slate-100 text-xs text-white light:text-slate-900 placeholder:text-zinc-500 rounded-lg px-3 py-2 outline-none focus:outline-primary-button"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => save(serverName)}
                      className="text-xs font-medium text-blue-300 light:text-blue-600 hover:underline disabled:opacity-50"
                    >
                      {t("tool_credentials.save")}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditing(null)}
                      className="text-xs text-zinc-400 light:text-slate-500 hover:underline"
                    >
                      {t("tool_credentials.cancel")}
                    </button>
                  </div>
                )}
                {errors[serverName] && (
                  <p
                    role="alert"
                    className="text-xs text-red-400 light:text-red-600"
                  >
                    {errors[serverName]}
                  </p>
                )}
              </li>
            )
          )}
        </ul>
      )}
    </section>
  );
}

function LanguagePreference() {
  const {
    currentLanguage,
    supportedLanguages,
    getLanguageName,
    changeLanguage,
  } = useLanguageOptions();
  const { t } = useTranslation();
  return (
    <div>
      <ModalLabel htmlFor="userLang" className="block mb-2">
        {t("profile_settings.language")}
      </ModalLabel>
      <select
        name="userLang"
        className="bg-zinc-800 border border-zinc-800 light:bg-white light:border-slate-300 w-fit mt-2 px-4 outline-none focus:border-sky-500 light:focus:border-sky-500 text-zinc-100 light:text-slate-900 text-sm rounded-lg block py-2"
        defaultValue={currentLanguage || "en"}
        onChange={(e) => changeLanguage(e.target.value)}
      >
        {supportedLanguages.map((lang) => {
          return (
            <option key={lang} value={lang}>
              {getLanguageName(lang)}
            </option>
          );
        })}
      </select>
    </div>
  );
}

function ThemePreference() {
  const { theme, setTheme, availableThemes } = useTheme();
  const { t } = useTranslation();
  return (
    <div>
      <ModalLabel htmlFor="theme" className="block mb-2">
        {t("profile_settings.theme")}
      </ModalLabel>
      <select
        name="theme"
        value={theme}
        onChange={(e) => setTheme(e.target.value)}
        className="bg-zinc-800 border border-zinc-800 light:bg-white light:border-slate-300 w-fit px-4 outline-none focus:border-sky-500 light:focus:border-sky-500 text-zinc-100 light:text-slate-900 text-sm rounded-lg block py-2"
      >
        {Object.entries(availableThemes).map(([key, value]) => (
          <option key={key} value={key}>
            {value}
          </option>
        ))}
      </select>
      <ModalLabel className="block mt-4">
        {t("customization.items.palette.title")}
      </ModalLabel>
      <PalettePicker />
    </div>
  );
}

function AutoSubmitPreference() {
  const [autoSubmitSttInput, setAutoSubmitSttInput] = useState(true);
  const { t } = useTranslation();

  useEffect(() => {
    const settings = Appearance.getSettings();
    setAutoSubmitSttInput(settings.autoSubmitSttInput ?? true);
  }, []);

  const handleChange = (checked) => {
    setAutoSubmitSttInput(checked);
    Appearance.updateSettings({ autoSubmitSttInput: checked });
  };

  return (
    <div>
      <div className="flex items-center gap-x-1 mb-2">
        <label
          htmlFor="autoSubmit"
          className="block text-sm font-medium text-white"
        >
          {t("customization.chat.auto_submit.title")}
        </label>
        <div
          data-tooltip-id="auto-submit-info"
          data-tooltip-content={t("customization.chat.auto_submit.description")}
          className="cursor-pointer h-fit"
        >
          <Info size={16} weight="bold" className="text-white" />
        </div>
      </div>
      <Toggle size="lg" enabled={autoSubmitSttInput} onChange={handleChange} />
      <Tooltip
        id="auto-submit-info"
        place="bottom"
        delayShow={300}
        className="allm-tooltip !allm-text-xs"
      />
    </div>
  );
}

function AutoSpeakPreference() {
  const [autoPlayAssistantTtsResponse, setAutoPlayAssistantTtsResponse] =
    useState(false);
  const { t } = useTranslation();

  useEffect(() => {
    const settings = Appearance.getSettings();
    setAutoPlayAssistantTtsResponse(
      settings.autoPlayAssistantTtsResponse ?? false
    );
  }, []);

  const handleChange = (checked) => {
    setAutoPlayAssistantTtsResponse(checked);
    Appearance.updateSettings({ autoPlayAssistantTtsResponse: checked });
  };

  return (
    <div>
      <div className="flex items-center gap-x-1 mb-2">
        <label
          htmlFor="autoSpeak"
          className="block text-sm font-medium text-white"
        >
          {t("customization.chat.auto_speak.title")}
        </label>
        <div
          data-tooltip-id="auto-speak-info"
          data-tooltip-content={t("customization.chat.auto_speak.description")}
          className="cursor-pointer h-fit"
        >
          <Info size={16} weight="bold" className="text-white" />
        </div>
      </div>
      <Toggle
        size="lg"
        enabled={autoPlayAssistantTtsResponse}
        onChange={handleChange}
      />
      <Tooltip
        id="auto-speak-info"
        place="bottom"
        delayShow={300}
        className="allm-tooltip !allm-text-xs"
      />
    </div>
  );
}

import React, { useEffect, useState } from "react";
import System from "../../../models/system";
import { AUTH_TOKEN, AUTH_USER } from "../../../utils/constants";
import paths from "../../../utils/paths";
import showToast from "@/utils/toast";
import Modal from "@/components/lib/Modal";
import { useModal } from "@/hooks/useModal";
import RecoveryCodeModal from "@/components/Modals/DisplayRecoveryCodeModal";
import { useTranslation } from "react-i18next";
import { t } from "i18next";
import { ArrowRight, CaretDown, Lightning } from "@phosphor-icons/react";
import PasswordInput from "@/components/lib/PasswordInput";
import { activatePublicDemoSession } from "@/utils/publicDemoSession";

const RecoveryForm = ({ onSubmit, setShowRecoveryForm }) => {
  const [username, setUsername] = useState("");
  const [recoveryCodeInputs, setRecoveryCodeInputs] = useState(
    Array(2).fill("")
  );

  const handleRecoveryCodeChange = (index, value) => {
    const updatedCodes = [...recoveryCodeInputs];
    updatedCodes[index] = value;
    setRecoveryCodeInputs(updatedCodes);
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    const recoveryCodes = recoveryCodeInputs.filter(
      (code) => code.trim() !== ""
    );
    onSubmit(username, recoveryCodes);
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="flex flex-col justify-center items-center"
    >
      <div className="flex items-start justify-between pt-7 pb-9">
        <div className="flex items-center flex-col gap-y-[18px] max-w-[300px]">
          <div className="flex gap-x-1">
            <h3 className="text-white light:text-slate-950 text-3xl leading-[28px] font-medium text-center white-space-nowrap block">
              {t("login.password-reset.title")}
            </h3>
          </div>
          <p className="text-zinc-400 light:text-zinc-600 text-sm text-center">
            {t("login.password-reset.description")}
          </p>
        </div>
      </div>
      <div className="w-full px-12">
        <div className="w-full flex flex-col gap-y-3">
          <div className="w-full flex flex-col gap-y-2">
            <label className="text-zinc-300 light:text-slate-800 text-sm">
              {t("login.multi-user.placeholder-username")}
            </label>
            <input
              name="username"
              type="text"
              className="border-none bg-zinc-800 light:bg-slate-200 text-zinc-200 light:text-zinc-600 text-sm rounded-lg p-2.5 w-[300px] h-[34px] focus:outline-none focus:ring-1 focus:ring-sky-300"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
              autoComplete="off"
            />
          </div>
          <div className="w-full flex flex-col gap-y-2">
            <label className="text-zinc-300 light:text-slate-800 text-sm">
              {t("login.password-reset.recovery-codes")}
            </label>
            {recoveryCodeInputs.map((code, index) => (
              <input
                key={index}
                type="text"
                name={`recoveryCode${index + 1}`}
                className="border-none bg-zinc-800 light:bg-slate-200 text-zinc-200 light:text-zinc-600 text-sm rounded-lg p-2.5 w-[300px] h-[34px] focus:outline-none focus:ring-1 focus:ring-sky-300"
                value={code}
                onChange={(e) =>
                  handleRecoveryCodeChange(index, e.target.value)
                }
                required
                autoComplete="off"
              />
            ))}
          </div>
        </div>
      </div>
      <div className="flex items-center px-12 mt-9 space-x-2 w-full flex-col gap-y-6">
        <button
          type="submit"
          className="text-zinc-950 bg-white hover:bg-zinc-300 light:bg-sky-200 light:text-slate-950 light:hover:bg-sky-300 text-sm font-semibold rounded-lg border-primary-button h-[34px] w-full"
        >
          {t("login.password-reset.title")}
        </button>
        <button
          type="button"
          className="text-zinc-200 light:text-zinc-600 hover:text-sky-300 light:hover:text-sky-600 hover:underline text-sm flex gap-x-1"
          onClick={() => setShowRecoveryForm(false)}
        >
          {t("login.password-reset.back-to-login")}
        </button>
      </div>
    </form>
  );
};

const ResetPasswordForm = ({ onSubmit }) => {
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  const handleSubmit = (e) => {
    e.preventDefault();
    onSubmit(newPassword, confirmPassword);
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="flex flex-col justify-center items-center"
    >
      <div className="flex items-start justify-between pt-7 pb-9">
        <div className="flex items-center flex-col gap-y-[18px] max-w-[300px]">
          <div className="flex gap-x-1">
            <h3 className="text-white light:text-slate-950 text-[38px] leading-[28px] font-medium text-center white-space-nowrap block">
              Reset Password
            </h3>
          </div>
          <p className="text-zinc-400 light:text-zinc-600 text-sm text-center">
            Enter your new password.
          </p>
        </div>
      </div>
      <div className="w-full px-12">
        <div className="w-full flex flex-col gap-y-3">
          <div className="w-full flex flex-col gap-y-2">
            <label className="text-zinc-300 light:text-slate-800 text-sm">
              New Password
            </label>
            <PasswordInput
              name="newPassword"
              containerClassName="w-[300px]"
              className="border-none bg-zinc-800 light:bg-slate-200 text-zinc-200 light:text-zinc-600 text-sm rounded-lg p-2.5 w-full h-[34px] focus:outline-none focus:ring-1 focus:ring-sky-300"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              required
            />
          </div>
          <div className="w-full flex flex-col gap-y-2">
            <label className="text-zinc-300 light:text-slate-800 text-sm">
              Confirm Password
            </label>
            <PasswordInput
              name="confirmPassword"
              containerClassName="w-[300px]"
              className="border-none bg-zinc-800 light:bg-slate-200 text-zinc-200 light:text-zinc-600 text-sm rounded-lg p-2.5 w-full h-[34px] focus:outline-none focus:ring-1 focus:ring-sky-300"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              required
            />
          </div>
        </div>
      </div>
      <div className="flex items-center px-12 mt-9 space-x-2 w-full flex-col gap-y-6">
        <button
          type="submit"
          className="text-zinc-950 bg-white hover:bg-zinc-300 light:bg-sky-200 light:text-slate-950 light:hover:bg-sky-300 text-sm font-semibold rounded-lg border-primary-button h-[34px] w-full"
        >
          Reset Password
        </button>
      </div>
    </form>
  );
};

export default function MultiUserAuth() {
  const { t, i18n } = useTranslation();
  const isZh = String(i18n.language || "")
    .toLowerCase()
    .startsWith("zh");
  const [loading, setLoading] = useState(false);
  const [demoLoadingUser, setDemoLoadingUser] = useState(null);
  const [publicDemo, setPublicDemo] = useState({
    enabled: false,
    personas: [],
  });
  const [showPasswordLogin, setShowPasswordLogin] = useState(false);
  const [error, setError] = useState(null);
  const [recoveryCodes, setRecoveryCodes] = useState([]);
  const [downloadComplete, setDownloadComplete] = useState(false);
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(null);
  const [showRecoveryForm, setShowRecoveryForm] = useState(false);
  const [showResetPasswordForm, setShowResetPasswordForm] = useState(false);
  const [customAppName, setCustomAppName] = useState(null);

  const {
    isOpen: isRecoveryCodeModalOpen,
    openModal: openRecoveryCodeModal,
    closeModal: closeRecoveryCodeModal,
  } = useModal();

  const handleLogin = async (e) => {
    setError(null);
    setLoading(true);
    e.preventDefault();
    const data = {};
    const form = new FormData(e.target);
    for (var [key, value] of form.entries()) data[key] = value;
    const {
      valid,
      user,
      token,
      message,
      recoveryCodes,
      rateLimited,
      retryAfterMinutes,
    } = await System.requestToken(data);
    if (valid && !!token && !!user) {
      setUser(user);
      setToken(token);

      if (recoveryCodes) {
        setRecoveryCodes(recoveryCodes);
        openRecoveryCodeModal();
      } else {
        window.localStorage.setItem(AUTH_USER, JSON.stringify(user));
        window.localStorage.setItem(AUTH_TOKEN, token);
        window.location = paths.home();
      }
    } else {
      // 登录失败次数过多：提示需要等待的分钟数（服务端返回 429 与 Retry-After）
      setError(
        rateLimited
          ? t("login.rate-limited", { minutes: retryAfterMinutes })
          : message
      );
      setLoading(false);
    }
    setLoading(false);
  };

  const handleDownloadComplete = () => setDownloadComplete(true);
  const handleResetPassword = () => setShowRecoveryForm(true);
  const handleRecoverySubmit = async (username, recoveryCodes) => {
    const { success, resetToken, error } = await System.recoverAccount(
      username,
      recoveryCodes
    );

    if (success && resetToken) {
      window.localStorage.setItem("resetToken", resetToken);
      setShowRecoveryForm(false);
      setShowResetPasswordForm(true);
    } else {
      showToast(error, "error", { clear: true });
    }
  };

  const handleResetSubmit = async (newPassword, confirmPassword) => {
    const resetToken = window.localStorage.getItem("resetToken");

    if (resetToken) {
      const { success, error } = await System.resetPassword(
        resetToken,
        newPassword,
        confirmPassword
      );

      if (success) {
        window.localStorage.removeItem("resetToken");
        setShowResetPasswordForm(false);
        showToast("Password reset successful", "success", { clear: true });
      } else {
        showToast(error, "error", { clear: true });
      }
    } else {
      showToast("Invalid reset token", "error", { clear: true });
    }
  };

  useEffect(() => {
    if (downloadComplete && user && token) {
      window.localStorage.setItem(AUTH_USER, JSON.stringify(user));
      window.localStorage.setItem(AUTH_TOKEN, token);
      window.location = paths.home();
    }
  }, [downloadComplete, user, token]);

  useEffect(() => {
    const initLoginMeta = async () => {
      const [{ appName }, demoMeta] = await Promise.all([
        System.fetchCustomAppName(),
        System.fetchPublicDemo(),
      ]);
      setCustomAppName(appName || "");
      if (demoMeta?.enabled && Array.isArray(demoMeta.personas)) {
        setPublicDemo(demoMeta);
      }
      setLoading(false);
    };
    initLoginMeta();
  }, []);

  const handleDemoPersonaLogin = async (username) => {
    setError(null);
    setDemoLoadingUser(username);
    const res = await activatePublicDemoSession(username);
    if (!res.ok) {
      setError(res.message);
      setDemoLoadingUser(null);
    }
  };

  const hasPublicDemo =
    publicDemo.enabled &&
    Array.isArray(publicDemo.personas) &&
    publicDemo.personas.length > 0;

  if (showRecoveryForm) {
    return (
      <RecoveryForm
        onSubmit={handleRecoverySubmit}
        setShowRecoveryForm={setShowRecoveryForm}
      />
    );
  }

  if (showResetPasswordForm)
    return <ResetPasswordForm onSubmit={handleResetSubmit} />;
  return (
    <>
      <div className="flex flex-col justify-center items-center w-full max-w-[540px] px-4">
        <div className="flex items-start justify-between pt-5 pb-6">
          <div className="flex items-center flex-col gap-y-3 max-w-[440px]">
            <h3 className="text-white light:text-slate-950 text-[32px] md:text-[36px] leading-[36px] font-semibold text-center">
              {t("login.multi-user.welcome")}
            </h3>
            <p className="text-zinc-400 light:text-zinc-600 text-sm text-center">
              {t("login.sign-in", { appName: customAppName || "AnythingLLM" })}
            </p>
          </div>
        </div>

        {hasPublicDemo && (
          <div
            data-testid="public-demo-persona-panel"
            className="w-full rounded-2xl border border-zinc-800 light:border-slate-200 bg-zinc-900/80 light:bg-white p-4 mb-4 shadow-xl"
          >
            <div className="flex items-center justify-between gap-2 mb-3">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-400 light:text-sky-700">
                <Lightning size={14} weight="fill" />
                {isZh
                  ? "在线沙箱免密体验 · 点击角色直接进入对应部门工作区"
                  : "Live Sandbox · 1-Click Department Role Login"}
              </span>
              <span className="text-[11px] text-zinc-400 light:text-slate-400">
                {isZh ? "预置权限隔离" : "RBAC Isolated"}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {publicDemo.personas.map((persona) => {
                const busy = demoLoadingUser === persona.username;
                return (
                  <button
                    key={persona.username}
                    type="button"
                    disabled={Boolean(demoLoadingUser) || loading}
                    data-testid={`demo-persona-${persona.username}`}
                    onClick={() => handleDemoPersonaLogin(persona.username)}
                    className="group flex items-center justify-between gap-2 rounded-xl border border-zinc-700/80 light:border-slate-200 bg-zinc-800/75 hover:bg-zinc-800 hover:border-emerald-400/60 light:bg-slate-50 light:hover:bg-sky-50/70 light:hover:border-sky-300 px-3.5 py-2.5 text-left cursor-pointer transition-all disabled:opacity-50 disabled:cursor-wait"
                  >
                    <span className="flex flex-col min-w-0">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white light:text-slate-900">
                        <span>{persona.displayName}</span>
                        <span className="rounded px-1.5 py-0.5 text-[10px] font-medium bg-white/10 text-zinc-300 light:bg-white light:text-slate-600 light:border light:border-slate-200">
                          {isZh ? persona.roleZh : persona.roleEn}
                        </span>
                      </span>
                      <span className="text-[11px] text-zinc-400 light:text-slate-500 truncate mt-0.5">
                        {isZh ? persona.scopeZh : persona.scopeEn}
                      </span>
                    </span>
                    <ArrowRight
                      size={14}
                      weight="bold"
                      className={`shrink-0 text-zinc-400 group-hover:text-emerald-400 light:group-hover:text-sky-600 transition-transform ${
                        busy ? "animate-pulse" : "group-hover:translate-x-0.5"
                      }`}
                    />
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setShowPasswordLogin((prev) => !prev)}
              className="mt-3 pt-2.5 border-t border-zinc-800 light:border-slate-100 w-full flex items-center justify-center gap-1.5 text-xs text-zinc-400 hover:text-zinc-200 light:text-slate-500 light:hover:text-slate-800 bg-transparent border-x-0 border-b-0 cursor-pointer"
            >
              <span>
                {isZh
                  ? "管理员或账号密码登录"
                  : "Administrator / Password Sign-In"}
              </span>
              <CaretDown
                size={12}
                weight="bold"
                className={`transition-transform duration-150 ${
                  showPasswordLogin ? "rotate-180" : ""
                }`}
              />
            </button>
          </div>
        )}

        {(!hasPublicDemo || showPasswordLogin) && (
          <form
            onSubmit={handleLogin}
            className="flex flex-col justify-center items-center w-full"
          >
            <div className="w-full flex justify-center">
              <div className="w-[300px] flex flex-col gap-y-3">
                <div className="w-full flex flex-col gap-y-2">
                  <label className="text-zinc-300 light:text-slate-800 text-sm">
                    {t("login.multi-user.placeholder-username")}
                  </label>
                  <input
                    name="username"
                    type="text"
                    className="border-none bg-zinc-800 light:bg-slate-200 text-zinc-200 light:text-zinc-600 text-sm rounded-lg p-2.5 w-[300px] h-[34px] focus:outline-none focus:ring-1 focus:ring-sky-300"
                    required={true}
                    autoComplete="off"
                  />
                </div>
                <div className="w-full px-0 flex flex-col gap-y-2">
                  <label className="text-zinc-300 light:text-slate-800 text-sm">
                    {t("login.multi-user.placeholder-password")}
                  </label>
                  <PasswordInput
                    name="password"
                    containerClassName="w-[300px]"
                    className="border-none bg-zinc-800 light:bg-slate-200 text-zinc-200 light:text-zinc-600 text-sm rounded-lg p-2.5 w-full h-[34px] focus:outline-none focus:ring-1 focus:ring-sky-300"
                    required={true}
                    autoComplete="off"
                  />
                </div>
                {error && (
                  <p className="text-red-400 text-sm max-w-[300px] break-words">
                    Error: {error}
                  </p>
                )}
              </div>
            </div>
            <div className="flex items-center mt-7 w-[300px] flex-col gap-y-5">
              <button
                disabled={loading}
                type="submit"
                className="text-zinc-950 bg-white hover:bg-zinc-300 light:bg-sky-200 light:text-slate-950 light:hover:bg-sky-300 text-sm font-semibold rounded-lg border-primary-button h-[34px] w-full"
              >
                {loading
                  ? t("login.multi-user.validating")
                  : t("login.multi-user.login")}
              </button>
              <button
                type="button"
                className="text-zinc-200 light:text-zinc-600 hover:text-sky-300 light:hover:text-sky-600 hover:underline text-sm flex gap-x-1"
                onClick={handleResetPassword}
              >
                {t("login.multi-user.forgot-pass")}?
                <b className="font-semibold text-sky-300 light:text-sky-600">
                  {t("login.multi-user.reset")}
                </b>
              </button>
            </div>
          </form>
        )}

        {hasPublicDemo && !showPasswordLogin && error && (
          <p className="text-red-400 text-sm max-w-[360px] text-center mt-2 break-words">
            Error: {error}
          </p>
        )}
      </div>

      <Modal
        isOpen={isRecoveryCodeModalOpen}
        noPortal={true}
        onClose={closeRecoveryCodeModal}
      >
        <RecoveryCodeModal
          recoveryCodes={recoveryCodes}
          onDownloadComplete={handleDownloadComplete}
          onClose={closeRecoveryCodeModal}
        />
      </Modal>
    </>
  );
}

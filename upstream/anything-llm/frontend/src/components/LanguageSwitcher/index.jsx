import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { CaretDown, Check, Translate, UsersThree } from "@phosphor-icons/react";
import { useLanguageOptions } from "@/hooks/useLanguageOptions";
import System from "@/models/system";
import { userFromStorage } from "@/utils/request";
import { activatePublicDemoSession } from "@/utils/publicDemoSession";
import showToast from "@/utils/toast";

const LANGUAGE_CHOICES = [
  { code: "zh", label: "中文 (简体)", short: "中文" },
  { code: "en", label: "English", short: "EN" },
];

/**
 * 全局右上角工具栏：
 * 1. Languages 按钮：在任意页面一键切换整站中英文界面；
 * 2. Switch Role 按钮（仅在 CKB_PUBLIC_DEMO=1 沙箱模式且已登录时显示）：访客一键切换不同部门演示角色。
 */
export default function LanguageSwitcher() {
  const location = useLocation();
  const { i18n } = useTranslation();
  const { changeLanguage } = useLanguageOptions();
  const [langOpen, setLangOpen] = useState(false);
  const [roleOpen, setRoleOpen] = useState(false);
  const [switchingUser, setSwitchingUser] = useState(null);
  const [publicDemo, setPublicDemo] = useState({
    enabled: false,
    personas: [],
  });
  const containerRef = useRef(null);

  useEffect(() => {
    let mounted = true;
    System.fetchPublicDemo().then((meta) => {
      if (mounted && meta?.enabled && Array.isArray(meta.personas)) {
        setPublicDemo(meta);
      }
    });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (!langOpen && !roleOpen) return;
    function onPointerDown(e) {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setLangOpen(false);
        setRoleOpen(false);
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [langOpen, roleOpen]);

  const path = location.pathname || "/";
  if (path.includes("/agent-builder")) return null;

  const isAuthFreePage =
    path.startsWith("/login") || path.startsWith("/onboarding");
  const hasChatSettings =
    path === "/" ||
    (path.startsWith("/workspace/") && !path.includes("/settings/"));

  let positionClass = "top-3 right-[56px] md:top-9 md:right-[84px]";
  if (isAuthFreePage) {
    positionClass = "top-4 right-4 md:top-8 md:right-8";
  } else if (hasChatSettings) {
    positionClass = "top-3 right-[96px] md:top-9 md:right-[126px]";
  }

  const isZh = String(i18n.language || "")
    .toLowerCase()
    .startsWith("zh");
  const activeCode = isZh ? "zh" : "en";
  const activeChoice =
    LANGUAGE_CHOICES.find((item) => item.code === activeCode) ||
    LANGUAGE_CHOICES[1];

  const currentUser = userFromStorage();
  const activePersonaUsername =
    currentUser?.demoPersona ||
    currentUser?.username?.match(/^demo_([a-z]+)_[0-9a-f]+$/)?.[1] ||
    currentUser?.username;
  const showRoleSwitcher =
    !isAuthFreePage &&
    publicDemo.enabled &&
    Array.isArray(publicDemo.personas) &&
    publicDemo.personas.length > 0;
  const activePersona = publicDemo.personas.find(
    (p) => p.username === activePersonaUsername
  );

  function selectLanguage(code) {
    changeLanguage(code);
    setLangOpen(false);
  }

  async function handleRoleSwitch(username) {
    if (username === activePersonaUsername) {
      setRoleOpen(false);
      return;
    }
    setSwitchingUser(username);
    const res = await activatePublicDemoSession(username);
    if (!res.ok) {
      setSwitchingUser(null);
      setRoleOpen(false);
      showToast(res.message, "error", { clear: true });
    }
  }

  return (
    <div
      ref={containerRef}
      className={`fixed ${positionClass} z-40 flex items-center gap-x-1 sm:gap-x-2`}
    >
      {showRoleSwitcher && (
        <div className="relative">
          <button
            type="button"
            data-testid="global-demo-role-switcher"
            aria-expanded={roleOpen}
            onClick={() => {
              setRoleOpen((prev) => !prev);
              setLangOpen(false);
            }}
            className={`h-[32px] sm:h-[35px] px-2 sm:px-2.5 rounded-full border cursor-pointer inline-flex items-center gap-x-1 sm:gap-x-1.5 text-xs font-medium transition-all shadow-sm ${
              roleOpen
                ? "bg-zinc-700 border-emerald-400/60 text-white light:bg-white light:border-sky-300 light:text-slate-900"
                : "bg-zinc-800/90 border-zinc-700/80 text-zinc-200 hover:bg-zinc-700 hover:text-white light:bg-slate-100/95 light:border-slate-200/90 light:text-slate-700 light:hover:bg-white"
            }`}
          >
            <UsersThree
              size={15}
              weight="duotone"
              className="text-emerald-400 light:text-sky-600 shrink-0"
            />
            <span className="hidden lg:inline">
              {isZh ? "切换角色" : "Switch Role"}
            </span>
            <span className="rounded px-1.5 py-0.5 text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 light:bg-sky-50 light:text-sky-700">
              {activePersona ? (
                <>
                  <span>{activePersona.displayName}</span>
                  <span className="hidden sm:inline">
                    {" · "}
                    {isZh ? activePersona.roleZh : activePersona.roleEn}
                  </span>
                </>
              ) : (
                activePersonaUsername || "Demo"
              )}
            </span>
            <CaretDown
              size={10}
              weight="bold"
              className={`shrink-0 opacity-75 transition-transform duration-150 ${
                roleOpen ? "rotate-180" : ""
              }`}
            />
          </button>

          {roleOpen && (
            <div
              data-testid="global-demo-role-menu"
              className="absolute right-0 top-[42px] min-w-[236px] py-1.5 rounded-xl bg-zinc-800 light:bg-white border border-zinc-700 light:border-slate-200 shadow-xl overflow-hidden"
            >
              <p className="px-3 pt-1 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 light:text-slate-400">
                {isZh
                  ? "一键切换部门身份（验证隔离边界）"
                  : "1-Click Persona Switch (Test RBAC)"}
              </p>
              {publicDemo.personas.map((persona) => {
                const selected = persona.username === activePersonaUsername;
                const busy = switchingUser === persona.username;
                return (
                  <button
                    key={persona.username}
                    type="button"
                    disabled={Boolean(switchingUser)}
                    data-demo-role={persona.username}
                    onClick={() => handleRoleSwitch(persona.username)}
                    className={`w-full px-3 py-2 flex items-center justify-between gap-x-3 text-left text-xs border-none cursor-pointer transition-colors disabled:opacity-50 ${
                      selected
                        ? "bg-zinc-700/70 text-white light:bg-sky-50 light:text-sky-800"
                        : "bg-transparent text-zinc-200 hover:bg-zinc-700/50 light:text-slate-700 light:hover:bg-slate-50"
                    }`}
                  >
                    <span className="flex flex-col min-w-0">
                      <span className="font-semibold truncate">
                        {persona.displayName} ·{" "}
                        {isZh ? persona.roleZh : persona.roleEn}
                      </span>
                      <span className="text-[11px] text-zinc-400 light:text-slate-500 truncate">
                        {busy
                          ? isZh
                            ? "正在切换工作区..."
                            : "Switching workspace..."
                          : isZh
                            ? persona.scopeZh
                            : persona.scopeEn}
                      </span>
                    </span>
                    {selected && (
                      <Check
                        size={13}
                        weight="bold"
                        className="text-emerald-400 light:text-sky-600 shrink-0"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      <div className="relative">
        <button
          type="button"
          data-testid="global-language-switcher"
          aria-expanded={langOpen}
          aria-label="Switch interface language"
          onClick={() => {
            setLangOpen((prev) => !prev);
            setRoleOpen(false);
          }}
          className={`h-[32px] sm:h-[35px] px-2 sm:px-2.5 rounded-full border cursor-pointer inline-flex items-center gap-x-1 sm:gap-x-1.5 text-xs font-medium transition-all shadow-sm ${
            langOpen
              ? "bg-zinc-700 border-zinc-500 text-white light:bg-white light:border-sky-300 light:text-slate-900"
              : "bg-zinc-800/90 border-zinc-700/80 text-zinc-200 hover:bg-zinc-700 hover:text-white light:bg-slate-100/95 light:border-slate-200/90 light:text-slate-700 light:hover:bg-white"
          }`}
        >
          <Translate size={15} weight="duotone" className="shrink-0" />
          <span className="hidden sm:inline">Languages</span>
          <span className="rounded px-1.5 py-0.5 text-[10px] font-semibold bg-white/10 text-zinc-200 light:bg-sky-50 light:text-sky-700">
            {activeChoice.short}
          </span>
          <CaretDown
            size={10}
            weight="bold"
            className={`shrink-0 opacity-75 transition-transform duration-150 ${
              langOpen ? "rotate-180" : ""
            }`}
          />
        </button>

        {langOpen && (
          <div
            data-testid="global-language-menu"
            className="absolute right-0 top-[42px] min-w-[152px] py-1.5 rounded-xl bg-zinc-800 light:bg-white border border-zinc-700 light:border-slate-200 shadow-xl overflow-hidden"
          >
            {LANGUAGE_CHOICES.map((item) => {
              const selected = item.code === activeCode;
              return (
                <button
                  key={item.code}
                  type="button"
                  data-lang-option={item.code}
                  onClick={() => selectLanguage(item.code)}
                  className={`w-full px-3 py-2 flex items-center justify-between gap-x-3 text-left text-xs border-none cursor-pointer transition-colors ${
                    selected
                      ? "bg-zinc-700/70 text-white font-semibold light:bg-sky-50 light:text-sky-700"
                      : "bg-transparent text-zinc-200 hover:bg-zinc-700/50 light:text-slate-700 light:hover:bg-slate-50"
                  }`}
                >
                  <span>{item.label}</span>
                  {selected && (
                    <Check
                      size={13}
                      weight="bold"
                      className="text-emerald-400 light:text-sky-600 shrink-0"
                    />
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

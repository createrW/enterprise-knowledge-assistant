import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { CaretDown, Check, Translate } from "@phosphor-icons/react";
import { useLanguageOptions } from "@/hooks/useLanguageOptions";

const LANGUAGE_CHOICES = [
  { code: "zh", label: "中文 (简体)", short: "中文" },
  { code: "en", label: "English", short: "EN" },
];

/**
 * 全局右上角语言切换按钮（Languages）：支持在任意页面一键切换整站中英文界面，
 * 并根据当前路由自动避让右上角的用户头像菜单与聊天设置按钮。
 */
export default function LanguageSwitcher() {
  const location = useLocation();
  const { i18n } = useTranslation();
  const { changeLanguage } = useLanguageOptions();
  const [open, setOpen] = useState(false);
  const menuRef = useRef(null);
  const btnRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e) {
      if (
        menuRef.current &&
        !menuRef.current.contains(e.target) &&
        btnRef.current &&
        !btnRef.current.contains(e.target)
      ) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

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

  function selectLanguage(code) {
    changeLanguage(code);
    setOpen(false);
  }

  return (
    <div className={`fixed ${positionClass} z-40`}>
      <button
        ref={btnRef}
        type="button"
        data-testid="global-language-switcher"
        aria-expanded={open}
        aria-label="Switch interface language"
        onClick={() => setOpen((prev) => !prev)}
        className={`h-[35px] px-2.5 rounded-full border cursor-pointer inline-flex items-center gap-x-1.5 text-xs font-medium transition-all shadow-sm ${
          open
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
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open && (
        <div
          ref={menuRef}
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
  );
}

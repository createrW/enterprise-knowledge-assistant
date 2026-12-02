import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Compass, X } from "@phosphor-icons/react";
import System from "@/models/system";

const DISMISS_KEY = "ckb_demo_guide_dismissed";

/**
 * 公开在线演示沙箱（CKB_PUBLIC_DEMO=1）的 3 步交互导览条（仅在公网演示开关开启且未折叠时显示）。
 */
export default function PublicDemoGuide() {
  const { i18n } = useTranslation();
  const isZh = String(i18n.language || "")
    .toLowerCase()
    .startsWith("zh");
  const [enabled, setEnabled] = useState(false);
  const [dismissed, setDismissed] = useState(() => {
    try {
      return window.sessionStorage.getItem(DISMISS_KEY) === "1";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    let mounted = true;
    System.fetchPublicDemo().then((meta) => {
      if (mounted && meta?.enabled) setEnabled(true);
    });
    return () => {
      mounted = false;
    };
  }, []);

  if (!enabled || dismissed) return null;

  function dismiss() {
    setDismissed(true);
    try {
      window.sessionStorage.setItem(DISMISS_KEY, "1");
    } catch {}
  }

  const steps = isZh
    ? [
        "1. 提问部门规范并点击「来源 -> 定位原文」校验引用高亮",
        "2. 右上角「切换角色」测试跨部门检索前零泄漏隔离",
        "3. 左上角切换模型，或输入 @agent 查询/审批工单工具",
      ]
    : [
        "1. Ask a policy question & click Sources -> Locate in source",
        "2. Use top-right Switch Role to verify cross-dept isolation",
        "3. Switch models or run @agent for ticket lookup & approval",
      ];

  return (
    <div
      data-testid="public-demo-guide"
      className="mx-3 md:mx-6 mt-[96px] md:mt-14 mb-2 px-3.5 py-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 light:bg-sky-50/90 light:border-sky-200 text-xs text-zinc-200 light:text-slate-700 flex items-start justify-between gap-x-3 shadow-xs"
    >
      <div className="flex items-start gap-x-2 min-w-0">
        <Compass
          size={16}
          weight="duotone"
          className="text-emerald-400 light:text-sky-600 shrink-0 mt-0.5"
        />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-semibold text-emerald-300 light:text-sky-800">
            {isZh ? "沙箱 3 步导览：" : "3-Step Sandbox Tour:"}
          </span>
          {steps.map((step) => (
            <span key={step} className="text-[11px] opacity-90">
              {step}
            </span>
          ))}
        </div>
      </div>
      <button
        type="button"
        onClick={dismiss}
        aria-label={isZh ? "收起导览" : "Dismiss guide"}
        className="border-none bg-transparent cursor-pointer p-0.5 rounded text-zinc-400 hover:text-white light:text-slate-500 light:hover:text-slate-900 shrink-0"
      >
        <X size={14} weight="bold" />
      </button>
    </div>
  );
}

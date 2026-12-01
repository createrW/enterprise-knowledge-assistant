import { useCallback, useEffect, useMemo, useState } from "react";
import { isMobile } from "react-device-detect";
import { useTranslation } from "react-i18next";
import { ArrowsClockwise, ChartBar } from "@phosphor-icons/react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import SettingsSidebar from "@/components/SettingsSidebar";
import Admin from "@/models/admin";
import { numberWithCommas } from "@/utils/numbers";

const REFRESH_INTERVAL_MS = 10_000;

function formatMs(value) {
  if (value === null || value === undefined || !Number.isFinite(value))
    return "—";
  if (value >= 1000) return `${(value / 1000).toFixed(2)} s`;
  return `${Math.round(value)} ms`;
}

function formatPct(rate) {
  if (!Number.isFinite(rate)) return "0.0%";
  return `${(rate * 100).toFixed(1)}%`;
}

export default function ModelStats() {
  const { t } = useTranslation();
  const [state, setState] = useState({
    loading: true,
    data: null,
    error: null,
  });

  const load = useCallback(async (silent = false) => {
    if (!silent) setState((prev) => ({ ...prev, loading: true }));
    const res = await Admin.modelStats();
    if (res?.error) {
      setState((prev) => ({
        loading: false,
        data: prev.data,
        error: res.error,
      }));
      return;
    }
    setState({ loading: false, data: res, error: null });
  }, []);

  useEffect(() => {
    load(false);
    const timer = setInterval(() => load(true), REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [load]);

  const models = useMemo(() => state.data?.models || [], [state.data]);

  const summary = useMemo(() => {
    let total = 0;
    let failed = 0;
    let maxTtftP95 = null;
    for (const m of models) {
      const reqs = m.requests || {};
      total += reqs.total || 0;
      failed += (reqs.error || 0) + (reqs.timeout || 0) + (reqs.aborted || 0);
      const p95 = m.ttftMs?.p95;
      if (Number.isFinite(p95)) {
        maxTtftP95 = maxTtftP95 === null ? p95 : Math.max(maxTtftP95, p95);
      }
    }
    return {
      total,
      failed,
      errorRate: total > 0 ? failed / total : 0,
      ttftP95: maxTtftP95,
    };
  }, [models]);

  const chartData = useMemo(
    () =>
      models.map((m) => ({
        name: m.model,
        label: m.label || m.provider,
        p50: m.ttftMs?.p50 ?? 0,
        p95: m.ttftMs?.p95 ?? 0,
        p99: m.ttftMs?.p99 ?? 0,
      })),
    [models]
  );

  const updatedLabel = state.data?.generatedAt
    ? new Date(state.data.generatedAt).toLocaleTimeString()
    : "—";

  return (
    <div className="w-screen h-screen overflow-hidden bg-theme-bg-container flex">
      <SettingsSidebar />
      <div
        style={{ height: isMobile ? "100%" : "calc(100% - 32px)" }}
        className="relative md:ml-[2px] md:mr-[16px] md:my-[16px] md:rounded-[16px] bg-theme-bg-secondary w-full h-full overflow-y-scroll p-4 md:p-0"
      >
        <div className="flex flex-col w-full px-1 md:pl-6 md:pr-[50px] md:py-6 py-16">
          <div className="w-full flex flex-wrap items-start justify-between gap-4 pb-6 border-white/10 light:border-slate-200 border-b-2">
            <div>
              <div className="flex items-center gap-x-2">
                <ChartBar className="h-5 w-5 text-sky-400 light:text-sky-600" />
                <h1 className="text-lg leading-6 font-bold text-theme-text-primary">
                  {t("model_stats.title")}
                </h1>
              </div>
              <p className="text-xs leading-[18px] text-theme-text-secondary mt-2">
                {t("model_stats.description")}
              </p>
              <p className="text-[11px] text-theme-text-secondary/80 mt-1">
                {t("model_stats.since_process_start", { time: updatedLabel })}
              </p>
            </div>
            <button
              type="button"
              onClick={() => load(false)}
              disabled={state.loading}
              className="inline-flex items-center gap-x-1.5 rounded-lg border border-white/15 light:border-slate-300 bg-theme-bg-primary px-3 py-1.5 text-xs font-medium text-theme-text-primary hover:bg-white/10 light:hover:bg-slate-100 disabled:opacity-50"
            >
              <ArrowsClockwise
                className={`h-4 w-4 ${state.loading ? "animate-spin" : ""}`}
              />
              {t("model_stats.refresh")}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mt-6">
            <SummaryCard
              title={t("model_stats.cards.total_requests")}
              value={numberWithCommas(summary.total)}
              hint={t("model_stats.cards.models_count", {
                count: models.length,
              })}
            />
            <SummaryCard
              title={t("model_stats.cards.error_rate")}
              value={formatPct(summary.errorRate)}
              tone={
                summary.errorRate > 0.05
                  ? "text-red-400 light:text-red-600"
                  : "text-emerald-400 light:text-emerald-600"
              }
              hint={t("model_stats.cards.failed_count", {
                count: summary.failed,
              })}
            />
            <SummaryCard
              title={t("model_stats.cards.ttft_p95")}
              value={formatMs(summary.ttftP95)}
              hint={t("model_stats.cards.ttft_hint")}
            />
          </div>

          {state.error && !state.data && (
            <div
              role="alert"
              className="mt-6 flex items-center gap-x-4 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300 light:text-red-700"
            >
              <span>{t("model_stats.load_failed")}</span>
              <button
                type="button"
                onClick={() => load(false)}
                className="rounded-lg border border-red-400/40 px-3 py-1 text-xs font-medium hover:bg-red-500/20"
              >
                {t("model_stats.retry")}
              </button>
            </div>
          )}

          {!state.loading && !state.error && models.length === 0 && (
            <div className="mt-6 rounded-xl border border-white/10 light:border-slate-200 bg-theme-bg-primary/50 p-8 text-center">
              <p className="text-sm font-medium text-theme-text-primary">
                {t("model_stats.empty_title")}
              </p>
              <p className="text-xs text-theme-text-secondary mt-2">
                {t("model_stats.empty_description")}
              </p>
            </div>
          )}

          {models.length > 0 && (
            <>
              <div className="mt-6 rounded-xl border border-white/10 light:border-slate-200 bg-theme-bg-primary/60 p-4">
                <h2 className="text-sm font-semibold text-theme-text-primary mb-4">
                  {t("model_stats.chart_title")}
                </h2>
                <div className="w-full h-[280px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={chartData}
                      margin={{ top: 8, right: 16, left: 4, bottom: 8 }}
                    >
                      <CartesianGrid
                        strokeDasharray="3 3"
                        stroke="rgba(148,163,184,0.2)"
                      />
                      <XAxis
                        dataKey="name"
                        tick={{ fontSize: 12, fill: "#94a3b8" }}
                      />
                      <YAxis
                        unit=" ms"
                        tick={{ fontSize: 12, fill: "#94a3b8" }}
                      />
                      <Tooltip
                        formatter={(val) => [`${Math.round(val)} ms`]}
                        contentStyle={{
                          backgroundColor: "#18181b",
                          border: "1px solid rgba(255,255,255,0.12)",
                          borderRadius: "8px",
                          color: "#f8fafc",
                          fontSize: "12px",
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: "12px" }} />
                      <Bar
                        dataKey="p50"
                        name="TTFT p50"
                        fill="#38bdf8"
                        radius={[4, 4, 0, 0]}
                      />
                      <Bar
                        dataKey="p95"
                        name="TTFT p95"
                        fill="#f59e0b"
                        radius={[4, 4, 0, 0]}
                      />
                      <Bar
                        dataKey="p99"
                        name="TTFT p99"
                        fill="#f43f5e"
                        radius={[4, 4, 0, 0]}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="mt-6 overflow-x-auto rounded-xl border border-white/10 light:border-slate-200">
                <table className="w-full text-xs text-left min-w-[760px]">
                  <thead className="bg-theme-bg-primary/80 text-theme-text-secondary border-b border-white/10 light:border-slate-200">
                    <tr>
                      <th className="px-4 py-3">
                        {t("model_stats.columns.provider")}
                      </th>
                      <th className="px-4 py-3">
                        {t("model_stats.columns.model")}
                      </th>
                      <th className="px-4 py-3 text-right">
                        {t("model_stats.columns.requests")}
                      </th>
                      <th className="px-4 py-3 text-right">
                        {t("model_stats.columns.error_rate")}
                      </th>
                      <th className="px-4 py-3 text-right">
                        {t("model_stats.columns.ttft")}
                      </th>
                      <th className="px-4 py-3 text-right">
                        {t("model_stats.columns.latency")}
                      </th>
                      <th className="px-4 py-3 text-right">
                        {t("model_stats.columns.tokens")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5 light:divide-slate-100 text-theme-text-primary">
                    {models.map((row) => (
                      <tr
                        key={`${row.provider}/${row.model}`}
                        className="hover:bg-white/5 light:hover:bg-slate-50"
                      >
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className="inline-flex items-center gap-x-1.5 rounded-full bg-sky-500/15 px-2.5 py-0.5 text-[11px] font-medium text-sky-300 light:text-sky-700">
                            {row.label || row.provider}
                          </span>
                          {row.label && row.label !== row.provider && (
                            <span className="ml-1.5 text-[11px] text-theme-text-secondary">
                              ({row.provider})
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono font-medium">
                          {row.model}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums">
                          {numberWithCommas(row.requests?.total || 0)}{" "}
                          <span className="text-theme-text-secondary">
                            ({row.requests?.success || 0}/
                            {(row.requests?.error || 0) +
                              (row.requests?.timeout || 0) +
                              (row.requests?.aborted || 0)}
                            )
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums">
                          {formatPct(row.errorRate)}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
                          {formatMs(row.ttftMs?.p50)} /{" "}
                          {formatMs(row.ttftMs?.p95)} /{" "}
                          {formatMs(row.ttftMs?.p99)}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
                          {formatMs(row.latencyMs?.p50)} /{" "}
                          {formatMs(row.latencyMs?.p95)} /{" "}
                          {formatMs(row.latencyMs?.p99)}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
                          {numberWithCommas(row.tokens?.input || 0)} /{" "}
                          {numberWithCommas(row.tokens?.output || 0)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function SummaryCard({ title, value, hint, tone = "text-theme-text-primary" }) {
  return (
    <div className="rounded-xl border border-white/10 light:border-slate-200 bg-theme-bg-primary/60 p-4">
      <p className="text-xs font-medium text-theme-text-secondary">{title}</p>
      <p className={`text-2xl font-bold tabular-nums mt-2 ${tone}`}>{value}</p>
      {hint && (
        <p className="text-[11px] text-theme-text-secondary/80 mt-1">{hint}</p>
      )}
    </div>
  );
}

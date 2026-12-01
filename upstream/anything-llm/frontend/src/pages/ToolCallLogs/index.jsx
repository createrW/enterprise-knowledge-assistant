import { Fragment, useEffect, useRef, useState } from "react";
import { isMobile } from "react-device-detect";
import { useTranslation } from "react-i18next";
import moment from "moment";
import { CaretDown, CaretRight } from "@phosphor-icons/react";
import SettingsSidebar from "@/components/SettingsSidebar";
import Sidebar, { SidebarMobileHeader } from "@/components/Sidebar";
import ToolCallLogsModel from "@/models/toolCallLogs";
import Admin from "@/models/admin";

/** 已存储的工具调用可能处于的状态（服务端的 KTD10 列表）。 */
const STATUSES = [
  "succeeded",
  "failed",
  "denied",
  "credential_missing",
  "approval_required",
  "approval_rejected",
  "approval_timeout",
  "timeout",
];

const STATUS_TONES = {
  succeeded:
    "border border-green-500/30 bg-green-500/15 text-green-300 light:text-green-700",
  failed:
    "border border-red-500/30 bg-red-500/15 text-red-300 light:text-red-700",
  denied:
    "border border-red-500/30 bg-red-500/15 text-red-300 light:text-red-700",
  timeout:
    "border border-red-500/30 bg-red-500/15 text-red-300 light:text-red-700",
  credential_missing:
    "border border-amber-500/30 bg-amber-500/15 text-amber-300 light:text-amber-700",
  approval_required:
    "border border-amber-500/30 bg-amber-500/15 text-amber-300 light:text-amber-700",
  approval_timeout:
    "border border-amber-500/30 bg-amber-500/15 text-amber-300 light:text-amber-700",
  approval_rejected:
    "border border-white/15 light:border-slate-300 bg-white/10 light:bg-slate-200 text-zinc-300 light:text-slate-700",
};

const STATUS_DOTS = {
  succeeded: "bg-green-400 light:bg-green-600",
  failed: "bg-red-400 light:bg-red-600",
  denied: "bg-red-400 light:bg-red-600",
  timeout: "bg-red-400 light:bg-red-600",
  credential_missing: "bg-amber-400 light:bg-amber-600",
  approval_required: "bg-amber-400 light:bg-amber-600",
  approval_timeout: "bg-amber-400 light:bg-amber-600",
  approval_rejected: "bg-zinc-400 light:bg-slate-500",
};

/**
 * 当前登录用户自己的 MCP 工具调用，从用户菜单打开。即使是
 * 管理员，在此也只能看到自己的调用。
 */
export default function ToolCallLogs() {
  return (
    <div className="w-screen h-screen overflow-hidden bg-zinc-950 light:bg-slate-50 flex">
      {!isMobile ? <Sidebar /> : <SidebarMobileHeader />}
      <ToolCallLogsPanel admin={false} />
    </div>
  );
}

/** 所有人的 MCP 工具调用，带用户与状态筛选（管理员，设置页）。 */
export function AdminToolCallLogs() {
  return (
    <div className="w-screen h-screen overflow-hidden bg-zinc-950 light:bg-slate-50 flex">
      <SettingsSidebar />
      <ToolCallLogsPanel admin={true} />
    </div>
  );
}

function ToolCallLogsPanel({ admin }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState("");
  const [userId, setUserId] = useState("");
  const [page, setPage] = useState(1);
  const [users, setUsers] = useState([]);
  const [state, setState] = useState({ loading: true, data: null });
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(0);

  useEffect(() => {
    if (admin) Admin.users().then(setUsers);
  }, [admin]);

  useEffect(() => {
    const request = ++latest.current;
    setState((current) => ({ ...current, loading: true }));
    ToolCallLogsModel.list({
      page,
      status,
      userId: admin ? userId : "",
      scope: admin ? null : "mine",
    }).then((data) => {
      // 忽略筛选条件已变化后才返回的响应。
      if (request === latest.current) setState({ loading: false, data });
    });
  }, [admin, page, status, userId, attempt]);

  const filterBy = (setter) => (event) => {
    setter(event.target.value);
    setPage(1);
  };

  const filtered = !!status || (admin && !!userId);
  const data = state.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div
      style={{ height: isMobile ? "100%" : "calc(100% - 32px)" }}
      className="relative md:ml-[2px] md:mr-[16px] md:my-[16px] md:rounded-[16px] bg-zinc-900 light:bg-white w-full h-full overflow-y-scroll p-4 md:p-0"
    >
      <div className="flex flex-col w-full px-1 md:pl-6 md:pr-[50px] md:py-6 py-16">
        <div className="w-full flex flex-col gap-y-1 pb-6 border-white/10 light:border-slate-200 border-b-2">
          <h1 className="text-lg leading-6 font-bold text-theme-text-primary">
            {t("tool_calls.logs.title")}
          </h1>
          <p className="text-xs leading-[18px] font-base text-theme-text-secondary mt-2">
            {admin
              ? t("tool_calls.logs.description_all")
              : t("tool_calls.logs.description_mine")}
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-4 mt-6">
          <FilterSelect
            id="tool-call-status"
            label={t("tool_calls.logs.filter_status")}
            value={status}
            onChange={filterBy(setStatus)}
          >
            <option value="">{t("tool_calls.logs.all_statuses")}</option>
            {STATUSES.map((value) => (
              <option key={value} value={value}>
                {t(`tool_calls.status.${value}`)}
              </option>
            ))}
          </FilterSelect>
          {admin && (
            <FilterSelect
              id="tool-call-user"
              label={t("tool_calls.logs.filter_user")}
              value={userId}
              onChange={filterBy(setUserId)}
            >
              <option value="">{t("tool_calls.logs.all_users")}</option>
              {users.map((user) => (
                <option key={user.id} value={String(user.id)}>
                  {user.username}
                </option>
              ))}
            </FilterSelect>
          )}
        </div>

        {data && !data.error && <SummaryCards data={data} />}

        <div className="overflow-x-auto mt-6" aria-busy={state.loading}>
          <LogsBody
            admin={admin}
            loading={state.loading}
            data={data}
            filtered={filtered}
            onRetry={() => setAttempt((n) => n + 1)}
          />
        </div>

        {data && !data.error && data.total > 0 && (
          <nav
            className="flex items-center justify-between gap-x-4 mt-4 text-xs text-theme-text-secondary"
            aria-label={t("tool_calls.logs.title")}
          >
            <span>
              {t("tool_calls.logs.page", {
                page: data.page,
                pages,
                total: data.total,
              })}
            </span>
            <div className="flex gap-x-2">
              <PageButton
                disabled={state.loading || data.page <= 1}
                onClick={() => setPage(data.page - 1)}
              >
                {t("tool_calls.logs.previous")}
              </PageButton>
              <PageButton
                disabled={state.loading || data.page >= pages}
                onClick={() => setPage(data.page + 1)}
              >
                {t("tool_calls.logs.next")}
              </PageButton>
            </div>
          </nav>
        )}
      </div>
    </div>
  );
}

function FilterSelect({ id, label, value, onChange, children }) {
  return (
    <div className="flex flex-col gap-y-1">
      <label
        htmlFor={id}
        className="text-xs font-medium text-theme-text-secondary"
      >
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={onChange}
        className="min-w-[180px] rounded-lg border border-zinc-700 light:border-slate-300 bg-zinc-800 light:bg-white px-3 py-2 text-sm text-white light:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
      >
        {children}
      </select>
    </div>
  );
}

function PageButton({ disabled, onClick, children }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="rounded-lg border border-zinc-700 light:border-slate-300 px-3 py-1.5 text-white light:text-slate-900 hover:bg-white/5 light:hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
    >
      {children}
    </button>
  );
}

function LogsBody({ admin, loading, data, filtered, onRetry }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(null);

  if (!data) {
    return (
      <p role="status" className="py-10 text-sm text-theme-text-secondary">
        {t("tool_calls.logs.loading")}
      </p>
    );
  }
  if (data.error) {
    return (
      <div
        role="alert"
        className="flex items-center gap-x-4 py-10 text-sm text-red-300 light:text-red-700"
      >
        <span>{t("tool_calls.logs.load_failed")}</span>
        <PageButton disabled={loading} onClick={onRetry}>
          {t("tool_calls.logs.retry")}
        </PageButton>
      </div>
    );
  }
  if (data.logs.length === 0) {
    return (
      <p className="py-10 text-sm text-theme-text-secondary">
        {filtered
          ? t("tool_calls.logs.empty_filtered")
          : t("tool_calls.logs.empty")}
      </p>
    );
  }

  const columns = admin ? 7 : 6;
  return (
    <>
      {loading && (
        <p role="status" className="sr-only">
          {t("tool_calls.logs.loading")}
        </p>
      )}
      <table
        className={`w-full text-xs text-left min-w-[720px] border-spacing-0 ${loading ? "opacity-60" : ""}`}
      >
        <thead className="text-theme-text-secondary text-xs leading-[18px] font-bold border-white/10 light:border-slate-200 border-b">
          <tr>
            <th scope="col" className="w-8 px-2 py-3">
              <span className="sr-only">
                {t("tool_calls.logs.columns.details")}
              </span>
            </th>
            <th scope="col" className="px-4 py-3">
              {t("tool_calls.logs.columns.time")}
            </th>
            {admin && (
              <th scope="col" className="px-4 py-3">
                {t("tool_calls.logs.columns.user")}
              </th>
            )}
            <th scope="col" className="px-4 py-3">
              {t("tool_calls.logs.columns.tool")}
            </th>
            <th scope="col" className="px-4 py-3">
              {t("tool_calls.logs.columns.channel")}
            </th>
            <th scope="col" className="px-4 py-3">
              {t("tool_calls.logs.columns.status")}
            </th>
            <th scope="col" className="px-4 py-3">
              {t("tool_calls.logs.columns.duration")}
            </th>
          </tr>
        </thead>
        <tbody>
          {data.logs.map((log) => (
            <LogRow
              key={log.id}
              log={log}
              admin={admin}
              columns={columns}
              open={expanded === log.id}
              onToggle={() =>
                setExpanded((current) => (current === log.id ? null : log.id))
              }
            />
          ))}
        </tbody>
      </table>
    </>
  );
}

function LogRow({ log, admin, columns, open, onToggle }) {
  const { t } = useTranslation();
  const time = moment(log.createdAt).format("YYYY-MM-DD HH:mm:ss");
  const tool = `${log.serverName} · ${log.toolName}`;
  const detailsId = `tool-call-${log.id}-details`;
  const Caret = open ? CaretDown : CaretRight;

  return (
    <Fragment>
      <tr className="border-b border-white/5 light:border-slate-100 text-theme-text-primary">
        <td className="px-2 py-3 align-top">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            aria-controls={detailsId}
            aria-label={t("tool_calls.logs.details", { tool, time })}
            className="rounded p-1 hover:bg-white/10 light:hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
          >
            <Caret size={14} weight="bold" />
          </button>
        </td>
        <td className="px-4 py-3 whitespace-nowrap align-top">{time}</td>
        {admin && (
          <td className="px-4 py-3 align-top">
            {log.username ??
              (log.userId ? t("tool_calls.logs.deleted_user") : "—")}
          </td>
        )}
        <td className="px-4 py-3 align-top break-all">{tool}</td>
        <td className="px-4 py-3 whitespace-nowrap align-top">
          {t(`tool_calls.channel.${log.channel === "api" ? "api" : "web"}`)}
        </td>
        <td className="px-4 py-3 align-top">
          <span
            className={`inline-flex items-center gap-x-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-medium ${STATUS_TONES[log.status] ?? ""}`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${STATUS_DOTS[log.status] ?? "bg-zinc-400"}`}
            />
            {t(`tool_calls.status.${log.status}`)}
          </span>
        </td>
        <td className="px-4 py-3 whitespace-nowrap align-top">
          {Number.isFinite(log.durationMs)
            ? t("tool_calls.duration", { ms: log.durationMs })
            : "—"}
        </td>
      </tr>
      {open && (
        <tr
          id={detailsId}
          className="border-b border-white/5 light:border-slate-100"
        >
          <td />
          <td colSpan={columns - 1} className="px-4 pb-4">
            <LogDetails log={log} />
          </td>
        </tr>
      )}
    </Fragment>
  );
}

/** 已存储的错误能补充细节的状态；其余状态由状态本身即可说明。 */
const ERROR_DETAIL_STATUSES = ["failed", "timeout", "denied"];

function LogDetails({ log }) {
  const { t } = useTranslation();
  let args = log.arguments ?? "{}";
  try {
    args = JSON.stringify(JSON.parse(args), null, 2);
  } catch {
    // 按存储的原样显示。
  }
  return (
    <div className="grid gap-y-3 text-xs text-theme-text-primary">
      {log.approved && (
        <p className="text-green-300 light:text-green-700">
          {t("tool_calls.logs.approved")}
        </p>
      )}
      <dl className="grid gap-y-3">
        {log.channel === "api" && log.apiKeyPrefix && (
          <div>
            <dt className="font-medium text-theme-text-secondary">
              {t("tool_calls.logs.api_key")}
            </dt>
            <dd className="font-mono">{`${log.apiKeyPrefix}…`}</dd>
          </div>
        )}
        {log.error && ERROR_DETAIL_STATUSES.includes(log.status) && (
          <div>
            <dt className="font-medium text-theme-text-secondary">
              {t("tool_calls.logs.error")}
            </dt>
            <dd className="whitespace-pre-wrap break-words text-red-300 light:text-red-700">
              {log.error}
            </dd>
          </div>
        )}
        <div>
          <dt className="font-medium text-theme-text-secondary">
            {t("tool_calls.logs.arguments")}
          </dt>
          <dd>
            <pre className="mt-1 max-h-60 overflow-auto rounded-lg bg-zinc-950 light:bg-slate-100 p-3 font-mono whitespace-pre-wrap break-words">
              {args}
            </pre>
          </dd>
        </div>
        <div>
          <dt className="font-medium text-theme-text-secondary">
            {t("tool_calls.logs.result")}
          </dt>
          <dd>
            {log.resultPreview ? (
              <pre className="mt-1 max-h-60 overflow-auto rounded-lg bg-zinc-950 light:bg-slate-100 p-3 font-mono whitespace-pre-wrap break-words">
                {log.resultPreview}
              </pre>
            ) : (
              <span className="text-theme-text-secondary">
                {t("tool_calls.logs.no_result")}
              </span>
            )}
          </dd>
        </div>
      </dl>
    </div>
  );
}

function SummaryCards({ data }) {
  const { t } = useTranslation();
  const logs = data.logs || [];
  const counts = { succeeded: 0, pending: 0, failed: 0 };
  for (const item of logs) {
    if (item.status === "succeeded") counts.succeeded += 1;
    else if (
      ["approval_required", "approval_timeout", "credential_missing"].includes(
        item.status
      )
    )
      counts.pending += 1;
    else counts.failed += 1;
  }

  const cards = [
    {
      label: t("tool_calls.logs.summary.total"),
      value: data.total ?? 0,
      hint: t("tool_calls.logs.summary.total_hint", { count: logs.length }),
      tone: "text-theme-text-primary",
    },
    {
      label: t("tool_calls.logs.summary.succeeded"),
      value: counts.succeeded,
      tone: "text-emerald-400 light:text-emerald-600",
    },
    {
      label: t("tool_calls.logs.summary.pending"),
      value: counts.pending,
      tone: "text-amber-400 light:text-amber-600",
    },
    {
      label: t("tool_calls.logs.summary.failed"),
      value: counts.failed,
      tone: "text-red-400 light:text-red-600",
    },
  ];

  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-5">
      {cards.map((card) => (
        <div
          key={card.label}
          className="rounded-xl border border-white/10 light:border-slate-200 bg-zinc-950/60 light:bg-slate-50 px-4 py-3"
        >
          <p className="text-[11px] font-medium text-theme-text-secondary">
            {card.label}
          </p>
          <p className={`text-xl font-bold tabular-nums mt-1 ${card.tone}`}>
            {card.value}
          </p>
          {card.hint && (
            <p className="text-[10px] text-theme-text-secondary/80 mt-0.5">
              {card.hint}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}

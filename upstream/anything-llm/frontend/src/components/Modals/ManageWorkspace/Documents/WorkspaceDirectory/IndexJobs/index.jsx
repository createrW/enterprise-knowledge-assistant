import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowClockwise,
  CircleNotch,
  Clock,
  File,
  UploadSimple,
  XCircle,
} from "@phosphor-icons/react";
import Workspace from "@/models/workspace";
import showToast from "@/utils/toast";
import { middleTruncate } from "@/utils/directories";

const VISIBLE_STATUSES = ["queued", "processing", "failed"];
const POLL_MS = 5_000;

/**
 * Persistent indexing jobs of a workspace. Loaded on open, refreshed whenever the
 * live progress stream reports something, and polled every few seconds while the
 * panel is open (the stream is only a live view of jobs started from this page;
 * the job table is the source of truth and survives reloads and restarts).
 * @param {{slug: string}} workspace
 * @param {object|null} liveProgress - this workspace's entry of the embedding progress context
 */
export function useIndexJobs(workspace, liveProgress = null) {
  const [jobs, setJobs] = useState([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const refresh = useCallback(async () => {
    const found = await Workspace.indexJobs(workspace.slug);
    // 请求失败时保留上一次的任务列表，避免失败行与重试入口被清空。
    setLoadFailed(found === null);
    if (found !== null) setJobs(found);
  }, [workspace.slug]);

  // Refetch when a file's status changes, not on every chunk progress event.
  const liveStatuses = liveProgress
    ? Object.entries(liveProgress)
        .map(([file, info]) => `${file}:${info.status}:${info.retryAttempt}`)
        .join("|")
    : "";
  useEffect(() => {
    refresh();
  }, [refresh, liveStatuses]);

  // Jobs can also be started elsewhere (API, other admins): keep polling while
  // the panel is open, not only while a known job is active.
  useEffect(() => {
    const timer = setInterval(refresh, POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  return { jobs, refresh, loadFailed };
}

/** Newest job per docpath, without finished, cancelled or internal (purge) jobs. */
export function visibleJobs(jobs = [], operation) {
  const seen = new Set();
  const visible = [];
  for (const job of jobs) {
    if (job.operation !== operation) continue;
    const key = operation === "replace" ? job.replacesDocpath : job.docpath;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (VISIBLE_STATUSES.includes(job.status)) visible.push(job);
  }
  return visible;
}

/** Human readable status of a job, used for the badge and screen reader announcements. */
export function jobStatusLabel(t, job) {
  const attempt = { current: job.attempts, max: job.maxAttempts };
  if (job.status === "failed") return t("connectors.index.status.failed");
  if (job.status === "processing")
    return job.attempts > 1
      ? t("connectors.index.status.processing_attempt", attempt)
      : t("connectors.index.status.processing");
  if (job.status === "queued" && job.attempts > 0)
    return t("connectors.index.status.retrying", {
      current: job.attempts + 1,
      max: job.maxAttempts,
    });
  return t("connectors.index.status.queued");
}

/** Last segment of a provider error ("X failed: 500 upstream down" -> "500 upstream down"). */
function shortReason(error = "") {
  return error.split(": ").pop().trim() || error;
}

/**
 * Status of one job: a text label (never colour alone), the failure reason with a
 * keyboard-operable details toggle, and a retry button for failed jobs.
 */
export function IndexJobStatus({
  job,
  workspace,
  onChange,
  prefix = null,
  inlineReason = false,
}) {
  const { t } = useTranslation();
  const [showDetails, setShowDetails] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const detailsId = useId();
  const failed = job.status === "failed";
  const busy = ["queued", "processing"].includes(job.status);

  const retry = async (e) => {
    e.stopPropagation();
    setRetrying(true);
    const { job: retried, error } = await Workspace.retryIndexJob(
      workspace.slug,
      job.id
    );
    setRetrying(false);
    if (!retried)
      showToast(t("connectors.index.retry_failed", { error }), "error");
    onChange?.();
  };

  const Icon = failed
    ? XCircle
    : job.status === "processing"
      ? CircleNotch
      : Clock;
  return (
    <span
      className="flex items-center gap-x-1.5 min-w-0"
      onClick={(e) => e.stopPropagation()}
    >
      <span
        className={`flex items-center gap-x-1 whitespace-nowrap px-1.5 py-0.5 rounded-full text-[11px] ${
          failed
            ? "bg-red-500/20 text-red-300 light:text-red-700"
            : "bg-white/10 text-theme-text-secondary light:bg-slate-200"
        }`}
      >
        <Icon
          size={12}
          weight="bold"
          className={job.status === "processing" ? "animate-spin" : ""}
        />
        {prefix ? `${prefix}${jobStatusLabel(t, job)}` : jobStatusLabel(t, job)}
      </span>
      {failed && job.lastError && inlineReason && (
        <span
          className="truncate max-w-[150px] text-[11px] text-red-300 light:text-red-700"
          title={job.lastError}
        >
          {shortReason(job.lastError)}
        </span>
      )}
      {failed && job.lastError && (
        <button
          type="button"
          className="text-[11px] underline text-theme-text-secondary hover:text-theme-text-primary whitespace-nowrap"
          aria-expanded={showDetails}
          aria-controls={detailsId}
          onClick={(e) => {
            e.stopPropagation();
            setShowDetails((open) => !open);
          }}
        >
          {t("connectors.index.details")}
        </button>
      )}
      {failed && (
        <button
          type="button"
          onClick={retry}
          disabled={retrying || busy}
          className="flex items-center gap-x-1 text-[11px] text-blue-300 light:text-blue-600 hover:underline disabled:opacity-50 whitespace-nowrap"
        >
          <ArrowClockwise size={12} weight="bold" />
          {t("connectors.index.retry")}
        </button>
      )}
      {showDetails && (
        <span
          id={detailsId}
          role="note"
          className="absolute right-4 mt-14 z-20 max-w-[420px] whitespace-normal break-words rounded-lg border border-white/20 bg-theme-bg-secondary light:bg-white p-2 text-[11px] text-theme-text-primary shadow-lg"
        >
          {job.lastError}
        </span>
      )}
    </span>
  );
}

/** A document that has a job but no workspace record yet (queued, embedding or failed). */
export function IndexJobRow({ job, workspace, onChange }) {
  const name = job.title || job.docpath.split("/").pop();
  return (
    <div className="relative text-theme-text-primary text-xs grid grid-cols-12 py-2 pl-3.5 pr-4 h-[34px] items-center border-b border-white/5">
      <div className="col-span-6 flex items-center gap-x-[2px] min-w-0">
        <div className="shrink-0 w-3 h-3" />
        <File
          className="shrink-0 text-base font-bold w-4 h-4 mr-[3px] ml-1 opacity-60"
          weight="fill"
        />
        <p className="whitespace-nowrap overflow-hidden text-ellipsis opacity-80">
          {middleTruncate(name, 40)}
        </p>
      </div>
      <div className="col-span-6 flex justify-end min-w-0">
        <IndexJobStatus
          job={job}
          workspace={workspace}
          onChange={onChange}
          inlineReason
        />
      </div>
    </div>
  );
}

/** Pick a file and queue it as the new version of an active document. */
export function ReplaceDocumentButton({ workspace, docPath, onReplaced }) {
  const { t } = useTranslation();
  const inputRef = useRef(null);
  const [uploading, setUploading] = useState(false);

  const onFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploading(true);
    const { success, error } = await Workspace.replaceDocument(
      workspace.slug,
      docPath,
      file
    );
    setUploading(false);
    showToast(
      success
        ? t("connectors.index.replace_queued")
        : t("connectors.index.replace_failed", { error }),
      success ? "success" : "error"
    );
    onReplaced?.();
  };

  return (
    <>
      <button
        type="button"
        aria-label={t("connectors.index.replace")}
        title={t("connectors.index.replace")}
        disabled={uploading}
        onClick={(e) => {
          e.stopPropagation();
          inputRef.current?.click();
        }}
        className="ml-2 p-[2px] rounded hover:bg-theme-file-picker-hover disabled:opacity-50"
      >
        <UploadSimple size={16} weight="regular" />
      </button>
      <input
        ref={inputRef}
        type="file"
        className="hidden"
        data-replace-for={docPath}
        onChange={onFile}
        onClick={(e) => e.stopPropagation()}
      />
    </>
  );
}

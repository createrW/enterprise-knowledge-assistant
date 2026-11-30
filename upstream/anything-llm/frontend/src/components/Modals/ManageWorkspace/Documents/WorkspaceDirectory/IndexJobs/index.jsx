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
// 连续失败时的轮询间隔上限（U7，frontend-7）。
const MAX_POLL_MS = 60_000;
// 首次失败即判定为永久、不会重试的分类（镜像 server 的
// utils/DocumentIndexWorker/errorClassification.js 的 PERMANENT_KINDS；
// 两边需要保持一致）。其余分类属于可重试类，failed 状态下只会在
// attempts 达到 maxAttempts 后出现（R2）。
const PERMANENT_ERROR_KINDS = new Set(["missing_source", "embedder_config"]);

/**
 * 工作区的持久化索引任务。打开时加载，实时进度流有任何上报时刷新，
 * 面板打开期间每隔几秒轮询一次（进度流只是本页面所启动任务的
 * 实时视图；任务表才是事实来源，
 * 刷新页面和重启后依然保留）。
 * @param {{slug: string}} workspace
 * @param {object|null} liveProgress - 嵌入进度 context 中该工作区的条目
 */
export function useIndexJobs(workspace, liveProgress = null) {
  const [jobs, setJobs] = useState([]);
  const [loadFailed, setLoadFailed] = useState(false);
  // 在途请求：轮询、进度事件与手动刷新共用一个请求，不叠加（U7，frontend-7）。
  const inFlight = useRef(null);
  const controller = useRef(null);
  const failures = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controller.current?.abort();
    };
  }, []);

  const refresh = useCallback(() => {
    if (inFlight.current) return inFlight.current;
    controller.current = new AbortController();
    const request = Workspace.indexJobs(workspace.slug, {
      signal: controller.current.signal,
    })
      .then((found) => {
        if (!mounted.current) return;
        // 请求失败时保留上一次的任务列表，避免失败行与重试入口被清空。
        setLoadFailed(found === null);
        failures.current = found === null ? failures.current + 1 : 0;
        if (found !== null) setJobs(found);
      })
      .finally(() => {
        inFlight.current = null;
      });
    inFlight.current = request;
    return request;
  }, [workspace.slug]);

  // 文件状态变化时重新获取，不在每个 chunk 进度事件上获取。
  const liveStatuses = liveProgress
    ? Object.entries(liveProgress)
        .map(([file, info]) => `${file}:${info.status}:${info.retryAttempt}`)
        .join("|")
    : "";
  useEffect(() => {
    refresh();
  }, [refresh, liveStatuses]);

  // 任务也可能从别处启动（API、其他管理员）：面板打开期间持续轮询，
  // 而不只是在已知任务活动时轮询。上一次请求结束后才排下一次；失败时间隔加倍
  // （封顶 60 秒）；页面隐藏时暂停，回到前台立即刷新。
  useEffect(() => {
    let timer = null;
    let stopped = false;
    const schedule = () => {
      if (stopped) return;
      const delay = Math.min(POLL_MS * 2 ** failures.current, MAX_POLL_MS);
      timer = setTimeout(tick, delay);
    };
    const tick = async () => {
      if (stopped || document.visibilityState === "hidden") return;
      await refresh();
      schedule();
    };
    const onVisibility = () => {
      if (document.visibilityState !== "visible" || stopped) return;
      clearTimeout(timer);
      tick();
    };
    document.addEventListener("visibilitychange", onVisibility);
    schedule();
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refresh]);

  return { jobs, refresh, loadFailed };
}

/** 每个 docpath 的最新任务，排除已完成、已取消或内部（purge）任务。 */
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

/** 任务的可读状态，用于徽标和屏幕阅读器播报。 */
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

/** 提供方错误的最后一段（"X failed: 500 upstream down" -> "500 upstream down"）。 */
function shortReason(error = "") {
  return error.split(": ").pop().trim() || error;
}

/**
 * failed 任务的分类文案（R2，errorKind）：永久分类（attempts 不一定是 1，
 * 见 errorClassification.js 的说明）不会重试；其余分类在 failed 状态下
 * 走到这里就意味着 attempts 已达 maxAttempts，已重试耗尽。
 * errorKind 为 null（purge 失败、未知 operation，或打断次数超限的 failed）
 * 时返回 null，调用方据此回退到展示原始 lastError（如果有）。
 * @returns {string|null}
 */
function failureReasonLabel(t, job) {
  if (job.status !== "failed" || !job.errorKind) return null;
  const category = t(`connectors.index.error_kind.${job.errorKind}`);
  if (PERMANENT_ERROR_KINDS.has(job.errorKind))
    return t("connectors.index.failure_permanent", { category });
  if (Number.isFinite(job.maxAttempts) && job.attempts >= job.maxAttempts)
    return t("connectors.index.failure_exhausted", { category });
  return category;
}

/**
 * 单个任务的状态：文字标签（不只依靠颜色）、带键盘可操作详情开关的失败原因，
 * 以及失败任务的重试按钮。普通成员看不到 lastError（仅管理员可见），
 * 但 errorKind/attempts/maxAttempts 对所有成员可见（R2），所以分类文案
 * 与原始错误文本分别判断是否展示，成员也能看到分类，即使看不到原文。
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
  const reason = failureReasonLabel(t, job);
  const hasDetail = failed && (reason || job.lastError);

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
      {failed && inlineReason && (reason || job.lastError) && (
        <span
          className="truncate max-w-[150px] text-[11px] text-red-300 light:text-red-700"
          title={reason || job.lastError}
        >
          {reason || shortReason(job.lastError)}
        </span>
      )}
      {hasDetail && (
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
          {/* 分类文案所有成员可见；原始错误文本仅管理员可见（job.lastError
              只在服务端 includeErrors 为真时才会出现在响应里）。 */}
          {reason && <span className="block font-medium">{reason}</span>}
          {job.lastError && <span className="block">{job.lastError}</span>}
        </span>
      )}
    </span>
  );
}

/** 已有任务但尚无工作区记录的文档（排队中、嵌入中或失败）。 */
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

/** 选择文件，并将其排队为活动文档的新版本。 */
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

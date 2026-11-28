import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import {
  ArrowSquareOut,
  DownloadSimple,
  FileX,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import Modal from "@/components/lib/Modal";
import Workspace from "@/models/workspace";

/** 已删除或无权访问的文档的引用，用什么代替正文显示。 */
export function UnavailableNotice() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center gap-y-2 py-8 text-center">
      <FileX size={32} className="text-zinc-400 light:text-slate-500" />
      <p className="text-sm font-semibold text-slate-50 light:text-slate-900">
        {t("chat_window.citation.unavailable")}
      </p>
      <p className="max-w-sm text-xs text-zinc-400 light:text-slate-600">
        {t("chat_window.citation.unavailable_detail")}
      </p>
    </div>
  );
}

/** 窗口所在位置的标签：其页码，文本文档则没有页码。 */
// 原件请求的超时：网关或网络卡住时不能一直显示“加载中”。
const ORIGINAL_TIMEOUT_MS = 60_000;

function locationLabel(t, textWindow) {
  if (!textWindow?.pages) return t("chat_window.citation.no_pages");
  const { from, to } = textWindow.pages;
  return from === to
    ? t("chat_window.citation.page", { page: from })
    : t("chat_window.citation.page_range", { from, to });
}

/**
 * 被引用文档的文本视图：围绕被引用 chunk 的页面或一段文本，
 * chunk 高亮显示，并附原件。任何请求返回 404（文档已删除，
 * 或查看期间失去访问权限）时，
 * 查看器会变成与墓碑引用相同的提示。
 * @param {Object} props
 * @param {{docId: string, title: string, chunkStart?: number, chunkEnd?: number, page?: number}} props.citation
 * @param {() => void} props.onClose
 */
export default function DocumentViewerModal({ citation, onClose }) {
  const { t } = useTranslation();
  const { slug } = useParams();
  const titleId = useId();
  const dialogRef = useRef(null);
  const markRef = useRef(null);
  const [view, setView] = useState({ status: "loading", content: null });
  const [busy, setBusy] = useState(null);
  const [actionError, setActionError] = useState(null);
  // 原件请求可取消，并有超时（U7，frontend-8）；关闭对话框时一并取消。
  const originalRequest = useRef(null);
  useEffect(() => () => originalRequest.current?.abort(), []);

  const load = useCallback(async () => {
    setView({ status: "loading", content: null });
    const { status, content } = await Workspace.documentContent(
      slug,
      citation.docId,
      {
        chunkStart: citation.chunkStart,
        chunkEnd: citation.chunkEnd,
        page: citation.page,
      }
    );
    if (content) return setView({ status: "ready", content });
    setView({
      status: status === 404 ? "unavailable" : "error",
      content: null,
    });
  }, [slug, citation]);

  useEffect(() => {
    load();
  }, [load]);

  // 对话框打开时焦点移入其中，关闭时回到打开它的元素。
  useEffect(() => {
    const opener = document.activeElement;
    dialogRef.current?.focus();
    return () => opener?.focus?.();
  }, []);

  useLayoutEffect(() => {
    if (view.status === "ready")
      markRef.current?.scrollIntoView?.({ block: "center" });
  }, [view.status]);

  async function fetchOriginal(action) {
    setActionError(null);
    // 在点击事件内打开，避免浏览器将其拦截为弹出窗口。
    const tab = action === "open" ? window.open("", "_blank") : null;
    if (action === "open" && !tab)
      return setActionError(t("chat_window.citation.popup_blocked"));
    setBusy(action);
    const request = new AbortController();
    originalRequest.current = request;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      request.abort();
    }, ORIGINAL_TIMEOUT_MS);
    const { status, blob, filename } = await Workspace.documentOriginal(
      slug,
      citation.docId,
      { signal: request.signal }
    );
    clearTimeout(timer);
    if (originalRequest.current === request) originalRequest.current = null;
    setBusy(null);
    if (!blob) {
      tab?.close();
      if (request.signal.aborted)
        return timedOut
          ? setActionError(t("chat_window.citation.download_timeout"))
          : null;
      if (status === 404)
        return setView({ status: "unavailable", content: null });
      return setActionError(t("chat_window.citation.download_failed"));
    }

    if (action === "open") {
      const url = URL.createObjectURL(
        new Blob([blob], { type: "application/pdf" })
      );
      const page = view.content?.window?.pages?.from ?? 1;
      if (tab) tab.location.href = `${url}#page=${page}`;
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      return;
    }

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename || view.content?.document?.title || "document";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  const content = view.content;
  const textWindow = content?.window;
  const original = content?.document?.original;
  const announcement = {
    loading: t("chat_window.citation.loading"),
    ready: textWindow ? locationLabel(t, textWindow) : "",
    unavailable: t("chat_window.citation.unavailable"),
    error: t("chat_window.citation.load_failed"),
  }[view.status];

  return (
    <Modal isOpen={true} onClose={onClose} variant="bare">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={view.status === "loading"}
        tabIndex={-1}
        className="relative w-full max-w-[868px] mx-4 flex flex-col gap-y-4 p-6 rounded-lg shadow-xs max-h-[90vh] bg-zinc-900 light:bg-white border border-zinc-800 light:border-slate-300 outline-none"
      >
        <div className="flex items-start justify-between gap-x-2">
          <div className="flex flex-col gap-y-1 min-w-0">
            <h3
              id={titleId}
              className="text-base font-semibold text-slate-50 light:text-slate-900 break-words"
            >
              {content?.document?.title || citation.title}
            </h3>
            {view.status === "ready" && (
              <p className="text-xs text-zinc-400 light:text-slate-600">
                {locationLabel(t, textWindow)}
                {textWindow.highlight &&
                  ` · ${t("chat_window.citation.highlighted")}`}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("chat_window.citation.close")}
            className="border-none bg-transparent p-1 -m-1 rounded-lg text-slate-50 light:text-slate-900 hover:bg-zinc-800 light:hover:bg-slate-100 transition-colors duration-200"
          >
            <X size={16} weight="bold" />
          </button>
        </div>

        <p role="status" aria-live="polite" className="sr-only">
          {announcement}
        </p>

        {view.status === "loading" && (
          <div className="flex flex-col gap-y-3 py-2" aria-hidden="true">
            {[92, 100, 85, 97, 70, 88].map((width, i) => (
              <div
                key={i}
                className="h-3 rounded bg-zinc-800 light:bg-slate-200 animate-pulse"
                style={{ width: `${width}%` }}
              />
            ))}
          </div>
        )}

        {view.status === "unavailable" && <UnavailableNotice />}

        {view.status === "error" && (
          <div className="flex flex-col items-center gap-y-3 py-8 text-center">
            <WarningCircle
              size={32}
              className="text-amber-400 light:text-amber-600"
            />
            <p className="text-sm text-slate-50 light:text-slate-900">
              {t("chat_window.citation.load_failed")}
            </p>
            <button
              type="button"
              onClick={load}
              className="rounded-lg border border-zinc-700 light:border-slate-300 px-3 py-1.5 text-xs text-slate-50 light:text-slate-900 hover:bg-zinc-800 light:hover:bg-slate-100"
            >
              {t("chat_window.citation.retry")}
            </button>
          </div>
        )}

        {view.status === "ready" && (
          <>
            <div className="overflow-y-auto max-h-[60vh] rounded-lg bg-zinc-950/60 light:bg-slate-50 p-4 text-sm leading-6 text-zinc-100 light:text-slate-900 whitespace-pre-wrap break-words">
              {!textWindow.pages && textWindow.start > 0 && "…"}
              {textWindow.highlight ? (
                <>
                  {textWindow.text.slice(0, textWindow.highlight.start)}
                  <mark
                    ref={markRef}
                    className="rounded-sm bg-amber-300/40 light:bg-amber-200 text-inherit"
                  >
                    {textWindow.text.slice(
                      textWindow.highlight.start,
                      textWindow.highlight.end
                    )}
                  </mark>
                  {textWindow.text.slice(textWindow.highlight.end)}
                </>
              ) : (
                textWindow.text
              )}
              {!textWindow.pages && textWindow.end < textWindow.length && "…"}
            </div>
            {(original || actionError) && (
              <div className="flex items-center justify-end gap-x-2">
                {actionError && (
                  <p role="alert" className="mr-auto text-xs text-red-400">
                    {actionError}
                  </p>
                )}
                {busy && (
                  <button
                    type="button"
                    onClick={() => originalRequest.current?.abort()}
                    className="rounded-lg px-3 py-1.5 text-xs text-zinc-300 light:text-slate-600 hover:underline"
                  >
                    {t("chat_window.citation.cancel_download")}
                  </button>
                )}
                {original?.type === "pdf" && (
                  <button
                    type="button"
                    disabled={!!busy}
                    onClick={() => fetchOriginal("open")}
                    className="flex items-center gap-x-1.5 rounded-lg border border-zinc-700 light:border-slate-300 px-3 py-1.5 text-xs text-slate-50 light:text-slate-900 hover:bg-zinc-800 light:hover:bg-slate-100 disabled:opacity-50"
                  >
                    <ArrowSquareOut size={14} />
                    {t("chat_window.citation.open_original")}
                  </button>
                )}
                {original && (
                  <button
                    type="button"
                    disabled={!!busy}
                    onClick={() => fetchOriginal("download")}
                    className="flex items-center gap-x-1.5 rounded-lg bg-white light:bg-slate-900 px-3 py-1.5 text-xs font-medium text-zinc-900 light:text-white hover:opacity-90 disabled:opacity-50"
                  >
                    <DownloadSimple size={14} />
                    {t("chat_window.citation.download")}
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

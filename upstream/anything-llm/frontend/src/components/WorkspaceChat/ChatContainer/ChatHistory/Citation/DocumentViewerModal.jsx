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

/** What a citation of a removed or inaccessible document shows instead of text. */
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

/** Label of the window's location: its page(s), or no pages for text documents. */
function locationLabel(t, textWindow) {
  if (!textWindow?.pages) return t("chat_window.citation.no_pages");
  const { from, to } = textWindow.pages;
  return from === to
    ? t("chat_window.citation.page", { page: from })
    : t("chat_window.citation.page_range", { from, to });
}

/**
 * Text view of a cited document: the page(s), or a window of text, around the
 * cited chunk with the chunk highlighted, plus its original file. A 404 from any
 * request (the document was deleted, or access was lost while viewing) turns the
 * viewer into the same notice a tombstoned citation shows.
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

  // Focus moves into the dialog when it opens and back to the opener on close.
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
    setBusy(action);
    setActionError(null);
    // Opened within the click so the browser does not block it as a popup.
    const tab = action === "open" ? window.open("", "_blank") : null;
    const { status, blob, filename } = await Workspace.documentOriginal(
      slug,
      citation.docId
    );
    setBusy(null);
    if (!blob) {
      tab?.close();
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

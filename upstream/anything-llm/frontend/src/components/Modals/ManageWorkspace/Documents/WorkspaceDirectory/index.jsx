import PreLoader from "@/components/Preloader";
import WorkspaceFileRow from "./WorkspaceFileRow";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import Modal, {
  ModalHeader,
  ModalBody,
  ModalFooter,
  ModalPrimaryButton,
} from "@/components/lib/Modal";
import { Eye, PushPin } from "@phosphor-icons/react";
import { SEEN_DOC_PIN_ALERT, SEEN_WATCH_ALERT } from "@/utils/constants";
import paths from "@/utils/paths";
import { Link } from "react-router-dom";
import Workspace from "@/models/workspace";
import { Tooltip } from "react-tooltip";
import { safeJsonParse } from "@/utils/request";
import { useTranslation } from "react-i18next";
import { useEmbeddingProgress } from "@/EmbeddingProgressContext";
import EmbeddingFileRow from "@/components/EmbeddingFileRow";
import MobileWorkspaceDirectory from "./MobileWorkspaceDirectory";
import {
  rowsBetween,
  isSelectAllShortcut,
  isClearSelectionKey,
} from "@/utils/directories";
import {
  IndexJobRow,
  jobStatusLabel,
  useIndexJobs,
  visibleJobs,
} from "./IndexJobs";

function WorkspaceDirectory({
  workspace,
  files,
  highlightWorkspace,
  loading,
  loadingMessage,
  setLoadingMessage,
  setLoading,
  fetchKeys,
  hasChanges,
  saveChanges,
  movedItems,
  variant = "default",
}) {
  const { t } = useTranslation();
  const { embeddingProgressMap, removeQueuedFile } = useEmbeddingProgress();
  const embeddingProgress = embeddingProgressMap[workspace.slug] || null;
  const [selectedItems, setSelectedItems] = useState({});
  const {
    jobs,
    refresh: refreshJobs,
    loadFailed: jobsLoadFailed,
  } = useIndexJobs(workspace, embeddingProgress);
  const [announcement, setAnnouncement] = useState("");
  const lastStatuses = useRef(null);

  // Announce job status changes to screen readers, and reload the document list
  // when a job finishes (a replaced document changes its path).
  useEffect(() => {
    const previous = lastStatuses.current;
    lastStatuses.current = new Map(jobs.map((job) => [job.id, job.status]));
    if (!previous) return;
    const changed = jobs.filter(
      (job) => previous.has(job.id) && previous.get(job.id) !== job.status
    );
    if (changed.length === 0) return;
    setAnnouncement(
      changed
        .map(
          (job) =>
            `${job.title || job.docpath.split("/").pop()}: ${
              job.status === "succeeded"
                ? t("connectors.index.status.succeeded")
                : job.status === "cancelled"
                  ? t("connectors.index.status.cancelled")
                  : jobStatusLabel(t, job)
            }`
        )
        .join("; ")
    );
    if (changed.some((job) => ["succeeded", "cancelled"].includes(job.status)))
      fetchKeys(true);
  }, [jobs]);
  const embeddedDocCount = (files?.items ?? []).reduce(
    (sum, folder) => sum + (folder.items?.length ?? 0),
    0
  );

  // Staged for embedding first, then pinned, then the rest.
  const orderedFiles = useMemo(() => {
    const isMoved = (item) =>
      movedItems.some((movedItem) => movedItem.id === item.id);
    const isPinned = (item) => item.pinnedWorkspaces?.includes(workspace.id);
    return files.items
      .flatMap((folder) => folder.items.map((item) => ({ item, folder })))
      .sort((a, b) => {
        if (isMoved(a.item) && !isMoved(b.item)) return -1;
        if (!isMoved(a.item) && isMoved(b.item)) return 1;
        if (isPinned(a.item) && !isPinned(b.item)) return -1;
        if (!isPinned(a.item) && isPinned(b.item)) return 1;
        return 0;
      });
  }, [files, movedItems, workspace.id]);
  const rangeAnchor = useRef(null);

  // Jobs for documents that have no workspace record yet (queued, embedding,
  // failed) are listed as their own rows; replacements are shown on the row of
  // the document they replace.
  const listedPaths = useMemo(
    () =>
      new Set(
        orderedFiles.map(({ item, folder }) => `${folder.name}/${item.name}`)
      ),
    [orderedFiles]
  );
  const pendingJobs = useMemo(
    () =>
      visibleJobs(jobs, "embed").filter((job) => !listedPaths.has(job.docpath)),
    [jobs, listedPaths]
  );
  const replaceJobs = useMemo(
    () =>
      new Map(
        visibleJobs(jobs, "replace").map((job) => [job.replacesDocpath, job])
      ),
    [jobs]
  );
  const jobTitles = useMemo(
    () => new Map(jobs.map((job) => [job.docpath, job.title])),
    [jobs]
  );

  const setItems = (items, on) => {
    setSelectedItems((prevSelectedItems) => {
      const newSelectedItems = { ...prevSelectedItems };
      for (const item of items) {
        if (on) newSelectedItems[item.id] = true;
        else delete newSelectedItems[item.id];
      }
      return newSelectedItems;
    });
  };

  const handleRowClick = (item, event) => {
    const anchor = rangeAnchor.current;
    const range =
      event.shiftKey && anchor
        ? rowsBetween(
            orderedFiles.map((row) => row.item),
            anchor,
            item.id
          )
        : null;
    if (range) return setItems(range, !!selectedItems[anchor]);
    rangeAnchor.current = item.id;
    setItems([item], !selectedItems[item.id]);
  };

  const selectAll = () =>
    setItems(
      files.items.flatMap((folder) => folder.items),
      true
    );

  const toggleSelectAll = () => {
    const allItems = files.items.flatMap((folder) => folder.items);
    const allSelected = allItems.every((item) => selectedItems[item.id]);
    if (allSelected) {
      setSelectedItems({});
    } else {
      selectAll();
    }
  };

  const handleKeyDown = (event) => {
    if (hasChanges) return;
    if (isClearSelectionKey(event) && Object.keys(selectedItems).length > 0) {
      // Otherwise the modal's Escape handler closes the modal.
      event.stopPropagation();
      return setSelectedItems({});
    }
    if (!isSelectAllShortcut(event)) return;
    event.preventDefault();
    selectAll();
  };

  const removeSelectedItems = () => removeItems(Object.keys(selectedItems));

  const removeItems = async (itemIds) => {
    setLoading(true);
    setLoadingMessage("Removing selected files from workspace");

    const itemsToRemove = itemIds.map((itemId) => {
      const folder = files.items.find((f) =>
        f.items.some((i) => i.id === itemId)
      );
      const item = folder.items.find((i) => i.id === itemId);
      return `${folder.name}/${item.name}`;
    });

    try {
      await Workspace.modifyEmbeddings(workspace.slug, {
        adds: [],
        deletes: itemsToRemove,
      });
      await fetchKeys(true);
      setSelectedItems({});
    } catch (error) {
      console.error("Failed to remove documents:", error);
    }

    setLoadingMessage("");
    setLoading(false);
  };

  const handleSaveChanges = (e) => {
    setSelectedItems({});
    saveChanges(e);
  };

  if (variant === "mobile")
    return (
      <>
        <MobileWorkspaceDirectory
          workspace={workspace}
          orderedFiles={orderedFiles}
          loading={loading}
          loadingMessage={loadingMessage}
          embeddingProgress={embeddingProgress}
          onRemoveQueued={(filename) =>
            removeQueuedFile(workspace.slug, filename)
          }
          hasChanges={hasChanges}
          movedItems={movedItems}
          selectedItems={selectedItems}
          allSelected={
            orderedFiles.length > 0 &&
            orderedFiles.every(({ item }) => selectedItems[item.id])
          }
          onToggleItem={(item) => setItems([item], !selectedItems[item.id])}
          onToggleSelectAll={toggleSelectAll}
          onRemoveItems={removeItems}
          onSave={handleSaveChanges}
        />
        <PinAlert />
        <DocumentWatchAlert />
      </>
    );

  if (loading) {
    return (
      <div className="px-8">
        <div className="flex items-center justify-start w-[560px]">
          <h3 className="text-white text-base font-bold ml-5">
            {workspace.name}
          </h3>
        </div>
        <div className="relative w-[560px] h-[445px] bg-theme-settings-input-bg rounded-2xl mt-5 border border-theme-modal-border">
          <div className="w-full h-[calc(100%-40px)] flex items-center justify-center flex-col gap-y-5">
            <PreLoader />
            <p className="text-theme-text-primary text-sm font-semibold animate-pulse text-center w-1/3">
              {loadingMessage}
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (embeddingProgress) {
    return (
      <div className="px-8">
        <div className="flex items-center justify-start w-[560px]">
          <h3 className="text-white text-base font-bold ml-5">
            {workspace.name}
          </h3>
        </div>
        <div className="relative w-[560px] h-[445px] bg-theme-settings-input-bg rounded-2xl mt-5 border border-theme-modal-border">
          <div className="text-white/80 text-xs grid grid-cols-12 py-2 px-3.5 border-b border-white/20 light:border-theme-modal-border bg-theme-settings-input-bg sticky top-0 z-10 rounded-t-2xl">
            <div className="col-span-8 flex items-center gap-x-[4px]">
              <div className="shrink-0 w-3 h-3" />
              <p className="ml-[7px] text-theme-text-primary">Name</p>
            </div>
            <p className="col-span-4 text-right text-theme-text-primary pr-1">
              Status
            </p>
          </div>
          <div className="overflow-y-auto h-[calc(100%-40px)]">
            {Object.entries(embeddingProgress).map(([filename, fileStatus]) => (
              <EmbeddingFileRow
                key={filename}
                filename={filename}
                title={jobTitles.get(filename)}
                status={fileStatus}
                onRemove={
                  fileStatus.status === "pending"
                    ? () => removeQueuedFile(workspace.slug, filename)
                    : null
                }
              />
            ))}
          </div>
        </div>
        {hasChanges && movedItems.length > 0 && (
          <div className="flex items-center justify-between w-[560px] mt-3">
            <p className="text-theme-text-secondary text-sm">
              {movedItems.length} additional file(s) ready to embed
            </p>
            <button
              onClick={handleSaveChanges}
              className="border border-slate-200 px-5 py-1.5 rounded-lg text-white text-sm items-center flex gap-x-2 hover:bg-slate-200 hover:text-slate-800 focus:ring-gray-800"
            >
              Add to queue
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <div className="px-8">
        <div className="flex items-center justify-start w-[560px]">
          <h3 className="text-white text-base font-bold ml-5">
            {workspace.name}
          </h3>
        </div>
        <div className="relative w-[560px] h-[445px] mt-5">
          <div
            className={`absolute inset-0 rounded-2xl  ${
              highlightWorkspace ? "border-4 border-cyan-300/80 z-[999]" : ""
            }`}
          />
          {/* Focusable so shortcuts apply to the last-clicked panel. */}
          <div
            className="relative w-full h-full bg-theme-settings-input-bg rounded-2xl overflow-hidden border border-theme-modal-border outline-none focus-within:border-cyan-300/80"
            tabIndex={-1}
            onKeyDown={handleKeyDown}
          >
            <div className="text-white/80 text-xs grid grid-cols-12 py-2 px-3.5 border-b border-white/20 light:border-theme-modal-border bg-theme-settings-input-bg sticky top-0 z-10">
              <div className="col-span-10 flex items-center gap-x-[4px]">
                {!hasChanges &&
                files.items.some((folder) => folder.items.length > 0) ? (
                  <div
                    className={`shrink-0 w-3 h-3 rounded border-[1px] border-solid border-white text-theme-text-primary light:invert flex justify-center items-center cursor-pointer`}
                    role="checkbox"
                    aria-checked={
                      Object.keys(selectedItems).length ===
                      files.items.reduce(
                        (sum, folder) => sum + folder.items.length,
                        0
                      )
                    }
                    tabIndex={0}
                    onClick={toggleSelectAll}
                  >
                    {Object.keys(selectedItems).length ===
                      files.items.reduce(
                        (sum, folder) => sum + folder.items.length,
                        0
                      ) && <div className="w-2 h-2 bg-white rounded-[2px]" />}
                  </div>
                ) : (
                  <div className="shrink-0 w-3 h-3" />
                )}
                <p className="ml-[7px] text-theme-text-primary">Name</p>
              </div>
              {embeddedDocCount > 0 && (
                <p className="col-span-2 text-right text-theme-text-secondary pr-2">
                  {t(`connectors.directory.total-documents`, {
                    count: embeddedDocCount,
                  })}
                </p>
              )}
            </div>
            <p role="status" aria-live="polite" className="sr-only">
              {announcement}
            </p>
            {jobsLoadFailed && (
              <div
                role="alert"
                className="flex items-center justify-between gap-x-2 px-3.5 py-1 text-xs text-red-300 light:text-red-600"
              >
                <span>{t("connectors.index.load_failed")}</span>
                <button
                  type="button"
                  onClick={refreshJobs}
                  className="underline whitespace-nowrap hover:text-theme-text-primary"
                >
                  {t("connectors.index.reload")}
                </button>
              </div>
            )}
            <div className="overflow-y-auto h-[calc(100%-40px)] select-none">
              {pendingJobs.map((job) => (
                <IndexJobRow
                  key={`job-${job.id}`}
                  job={job}
                  workspace={workspace}
                  onChange={refreshJobs}
                />
              ))}
              {orderedFiles.length > 0 ? (
                orderedFiles.map(({ item, folder }) => (
                  <WorkspaceFileRow
                    key={item.id}
                    item={item}
                    folderName={folder.name}
                    workspace={workspace}
                    setLoading={setLoading}
                    setLoadingMessage={setLoadingMessage}
                    fetchKeys={fetchKeys}
                    hasChanges={hasChanges}
                    movedItems={movedItems}
                    selected={selectedItems[item.id]}
                    toggleSelection={(event) => handleRowClick(item, event)}
                    disableSelection={hasChanges}
                    setSelectedItems={setSelectedItems}
                    replaceJob={replaceJobs.get(`${folder.name}/${item.name}`)}
                    onJobsChange={refreshJobs}
                  />
                ))
              ) : pendingJobs.length > 0 ? null : (
                <div className="w-full h-full flex items-center justify-center">
                  <p className="text-white text-opacity-40 text-sm font-medium">
                    {t("connectors.directory.no_docs")}
                  </p>
                </div>
              )}
            </div>

            {Object.keys(selectedItems).length > 0 && !hasChanges && (
              <div className="absolute bottom-[12px] left-0 right-0 flex justify-center pointer-events-none">
                <div className="mx-auto bg-white/40 light:bg-white rounded-lg py-1 px-2 pointer-events-auto light:shadow-lg">
                  <div className="flex flex-row items-center gap-x-2">
                    <button
                      onClick={toggleSelectAll}
                      className="border-none text-sm font-semibold bg-white light:bg-[#E0F2FE] h-[30px] px-2.5 rounded-lg hover:bg-neutral-800/80 hover:text-white light:text-[#026AA2] light:hover:bg-[#026AA2] light:hover:text-white"
                    >
                      {Object.keys(selectedItems).length ===
                      files.items.reduce(
                        (sum, folder) => sum + folder.items.length,
                        0
                      )
                        ? t("connectors.directory.deselect_all")
                        : t("connectors.directory.select_all")}
                    </button>
                    <button
                      onClick={removeSelectedItems}
                      className="border-none text-sm font-semibold bg-white light:bg-[#E0F2FE] h-[30px] px-2.5 rounded-lg hover:bg-neutral-800/80 hover:text-white light:text-[#026AA2] light:hover:bg-[#026AA2] light:hover:text-white"
                    >
                      {t("connectors.directory.remove_selected")}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
        {hasChanges && (
          <div className="flex items-center justify-end py-6">
            <button
              onClick={(e) => handleSaveChanges(e)}
              className="border border-slate-200 px-5 py-2.5 rounded-lg text-white text-sm items-center flex gap-x-2 hover:bg-slate-200 hover:text-slate-800 focus:ring-gray-800"
            >
              {t("connectors.directory.save_embed")}
            </button>
          </div>
        )}
      </div>
      <PinAlert />
      <DocumentWatchAlert />
      <WorkspaceDocumentTooltips />
    </>
  );
}

const PinAlert = memo(() => {
  const { t } = useTranslation();
  const [showAlert, setShowAlert] = useState(false);
  function dismissAlert() {
    setShowAlert(false);
    window.localStorage.setItem(SEEN_DOC_PIN_ALERT, "1");
    window.removeEventListener(handlePinEvent);
  }

  function handlePinEvent() {
    if (!!window?.localStorage?.getItem(SEEN_DOC_PIN_ALERT)) return;
    setShowAlert(true);
  }

  useEffect(() => {
    if (!window || !!window?.localStorage?.getItem(SEEN_DOC_PIN_ALERT)) return;
    window?.addEventListener("pinned_document", handlePinEvent);
  }, []);

  return (
    <Modal isOpen={showAlert} noPortal={true} onClose={dismissAlert}>
      <ModalHeader
        title={
          <span className="flex items-center gap-x-2">
            <PushPin className="w-6 h-6" weight="regular" />
            {t("connectors.pinning.what_pinning")}
          </span>
        }
        onClose={dismissAlert}
      />
      <ModalBody>
        <div className="w-full text-zinc-300 light:text-slate-700 text-md flex flex-col gap-y-2">
          <p>
            <span
              dangerouslySetInnerHTML={{
                __html: t("connectors.pinning.pin_explained_block1"),
              }}
            />
          </p>
          <p>
            <span
              dangerouslySetInnerHTML={{
                __html: t("connectors.pinning.pin_explained_block2"),
              }}
            />
          </p>
          <p>{t("connectors.pinning.pin_explained_block3")}</p>
        </div>
      </ModalBody>
      <ModalFooter className="justify-end">
        <ModalPrimaryButton onClick={dismissAlert}>
          {t("connectors.pinning.accept")}
        </ModalPrimaryButton>
      </ModalFooter>
    </Modal>
  );
});

const DocumentWatchAlert = memo(() => {
  const { t } = useTranslation();
  const [showAlert, setShowAlert] = useState(false);
  function dismissAlert() {
    setShowAlert(false);
    window.localStorage.setItem(SEEN_WATCH_ALERT, "1");
    window.removeEventListener(handlePinEvent);
  }

  function handlePinEvent() {
    if (!!window?.localStorage?.getItem(SEEN_WATCH_ALERT)) return;
    setShowAlert(true);
  }

  useEffect(() => {
    if (!window || !!window?.localStorage?.getItem(SEEN_WATCH_ALERT)) return;
    window?.addEventListener("watch_document_for_changes", handlePinEvent);
  }, []);

  return (
    <Modal isOpen={showAlert} noPortal={true} onClose={dismissAlert}>
      <ModalHeader
        title={
          <span className="flex items-center gap-x-2">
            <Eye className="w-6 h-6" weight="regular" />
            {t("connectors.watching.what_watching")}
          </span>
        }
        onClose={dismissAlert}
      />
      <ModalBody>
        <div className="w-full text-zinc-300 light:text-slate-700 text-md flex flex-col gap-y-2">
          <p>
            <span
              dangerouslySetInnerHTML={{
                __html: t("connectors.watching.watch_explained_block1"),
              }}
            />
          </p>
          <p>{t("connectors.watching.watch_explained_block2")}</p>
          <p>
            {t("connectors.watching.watch_explained_block3_start")}
            <Link
              to={paths.experimental.liveDocumentSync.manage()}
              className="text-blue-600 underline"
            >
              {t("connectors.watching.watch_explained_block3_link")}
            </Link>
            {t("connectors.watching.watch_explained_block3_end")}
          </p>
        </div>
      </ModalBody>
      <ModalFooter className="justify-end">
        <ModalPrimaryButton onClick={dismissAlert}>
          {t("connectors.watching.accept")}
        </ModalPrimaryButton>
      </ModalFooter>
    </Modal>
  );
});

/**
 * Tooltips for the workspace directory components. Renders when the workspace directory is shown
 * or updated so that tooltips are attached as the items are changed.
 */
function WorkspaceDocumentTooltips() {
  return (
    <>
      <Tooltip
        id="ws-directory-item"
        place="bottom"
        delayShow={800}
        className="tooltip invert light:invert-0 z-99 max-w-[200px]"
        render={({ content }) => {
          const data = safeJsonParse(content, null);
          if (!data) return null;
          return (
            <div className="text-xs">
              <p className="text-white light:invert font-medium break-all">
                {data.title}
              </p>
              <div className="flex mt-1 gap-x-2">
                <p className="">
                  Date: <b>{data.date}</b>
                </p>
                <p className="">
                  Type: <b>{data.extension}</b>
                </p>
              </div>
            </div>
          );
        }}
      />
      <Tooltip
        id="watch-changes"
        place="bottom"
        delayShow={300}
        className="tooltip invert !text-xs"
      />
      <Tooltip
        id="pin-document"
        place="bottom"
        delayShow={300}
        className="tooltip invert !text-xs"
      />
      <Tooltip
        id="remove-document"
        place="bottom"
        delayShow={300}
        className="tooltip invert !text-xs"
      />
    </>
  );
}

export default memo(WorkspaceDirectory);

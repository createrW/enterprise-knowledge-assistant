import { useEffect, useState } from "react";
import Sidebar from "@/components/SettingsSidebar";
import { isMobile } from "react-device-detect";
import * as Skeleton from "react-loading-skeleton";
import "react-loading-skeleton/dist/skeleton.css";
import { PlusCircle } from "@phosphor-icons/react";
import Admin from "@/models/admin";
import ApiKeyRow from "./ApiKeyRow";
import NewApiKeyModal from "./NewApiKeyModal";
import AssignOwnerModal from "./AssignOwnerModal";
import paths from "@/utils/paths";
import { userFromStorage } from "@/utils/request";
import System from "@/models/system";
import Modal from "@/components/lib/Modal";
import { useModal } from "@/hooks/useModal";
import CTAButton from "@/components/lib/CTAButton";
import { useTranslation } from "react-i18next";

export default function AdminApiKeys() {
  const { isOpen, openModal, closeModal } = useModal();
  const { t } = useTranslation();
  const [loading, setLoading] = useState(true);
  const [apiKeys, setApiKeys] = useState([]);
  // 加载失败与“还没有 key”分开显示，并提供重试（U7，frontend-6）。
  const [loadError, setLoadError] = useState(null);
  // 多用户模式下每个 key 都属于某个用户：管理员可以把 key 签发给用户，
  // 并确认此要求出现之前所创建 key 的归属用户。
  const multiUser = !!userFromStorage();
  const [owners, setOwners] = useState([]);
  const [assigning, setAssigning] = useState(null);

  const fetchExistingKeys = async () => {
    const Model = multiUser ? Admin : System;
    const { apiKeys: foundKeys, error } = await Model.getApiKeys();
    setLoadError(error || null);
    // 失败时保留上一次的列表：刚吊销失败的行不能因为重新拉取失败而消失。
    if (!error) setApiKeys(foundKeys ?? []);
    setLoading(false);
  };

  useEffect(() => {
    fetchExistingKeys();
    if (multiUser) Admin.users().then(setOwners);
  }, []);

  const removeApiKey = (id) => {
    setApiKeys((prevKeys) => prevKeys.filter((apiKey) => apiKey.id !== id));
    fetchExistingKeys();
  };

  return (
    <div className="w-screen h-screen overflow-hidden bg-zinc-950 light:bg-slate-50 flex">
      <Sidebar />
      <div
        style={{ height: isMobile ? "100%" : "calc(100% - 32px)" }}
        className="relative md:ml-[2px] md:mr-[16px] md:my-[16px] md:rounded-[16px] bg-zinc-900 light:bg-white w-full h-full overflow-y-scroll p-4 md:p-0"
      >
        <div className="flex flex-col w-full px-1 md:pl-6 md:pr-[50px] md:py-6 py-16">
          <div className="w-full flex flex-col gap-y-1 pb-6 border-white/10 border-b-2">
            <div className="items-center flex gap-x-4">
              <p className="text-lg leading-6 font-bold text-theme-text-primary">
                {t("api.title")}
              </p>
            </div>
            <p className="text-xs leading-[18px] font-base text-theme-text-secondary mt-2">
              {t("api.description")}
            </p>
            <a
              href={paths.apiDocs()}
              target="_blank"
              rel="noreferrer"
              className="text-xs leading-[18px] font-base text-blue-300 light:text-blue-500 hover:underline mt-1"
            >
              {t("api.link")} &rarr;
            </a>
          </div>
          <div className="w-full justify-end flex">
            <CTAButton
              onClick={openModal}
              className="mt-3 mr-0 mb-4 md:-mb-14 z-10"
            >
              <PlusCircle className="h-4 w-4" weight="bold" />{" "}
              {t("api.generate")}
            </CTAButton>
          </div>
          <div className="overflow-x-auto mt-6">
            {loading ? (
              <Skeleton.default
                height="80vh"
                width="100%"
                highlightColor="var(--theme-bg-primary)"
                baseColor="var(--theme-bg-secondary)"
                count={1}
                className="w-full p-4 rounded-b-2xl rounded-tr-2xl rounded-tl-sm"
                containerClassName="flex w-full"
              />
            ) : (
              <table className="w-full text-xs text-left rounded-lg min-w-[720px] border-spacing-0 md:mt-6 mt-0">
                <thead className="text-theme-text-secondary text-xs leading-[18px] font-bold uppercase border-white/10 border-b">
                  <tr>
                    <th scope="col" className="px-4 py-3 rounded-tl-lg">
                      {t("api.table.name")}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      {t("api.table.key")}
                    </th>
                    {multiUser && (
                      <th scope="col" className="px-4 py-3">
                        {t("api.table.owner")}
                      </th>
                    )}
                    <th scope="col" className="px-4 py-3">
                      {t("api.table.by")}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      {t("api.table.created")}
                    </th>
                    <th scope="col" className="px-4 py-3">
                      {t("api.table.lastUsed")}
                    </th>
                    {multiUser && (
                      <th scope="col" className="px-4 py-3">
                        {t("api.table.status")}
                      </th>
                    )}
                    <th scope="col" className="px-4 py-3 rounded-tr-lg">
                      {t("api.actions")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {loadError && (
                    <tr className="bg-transparent text-sm font-medium">
                      <td
                        colSpan={multiUser ? 8 : 6}
                        className="px-4 py-4 text-center"
                      >
                        <span
                          role="alert"
                          className="text-red-400 light:text-red-600"
                        >
                          {t("api.load_failed", { error: loadError })}
                        </span>{" "}
                        <button
                          type="button"
                          onClick={fetchExistingKeys}
                          className="ml-2 text-blue-300 light:text-blue-600 hover:underline"
                        >
                          {t("api.retry")}
                        </button>
                      </td>
                    </tr>
                  )}
                  {loadError && apiKeys.length === 0 ? null : apiKeys.length ===
                    0 ? (
                    <tr className="bg-transparent text-theme-text-secondary text-sm font-medium">
                      <td
                        colSpan={multiUser ? 8 : 6}
                        className="px-4 py-4 text-center"
                      >
                        {t("api.empty")}
                      </td>
                    </tr>
                  ) : (
                    apiKeys.map((apiKey) => (
                      <ApiKeyRow
                        key={apiKey.id}
                        apiKey={apiKey}
                        removeApiKey={removeApiKey}
                        multiUser={multiUser}
                        onAssignOwner={setAssigning}
                      />
                    ))
                  )}
                </tbody>
              </table>
            )}
          </div>
        </div>
        {/* Escape 不能绕过“密钥尚未复制”的确认。 */}
        <Modal isOpen={isOpen} onClose={closeModal} closeOnEsc={false}>
          <NewApiKeyModal
            closeModal={closeModal}
            onSuccess={fetchExistingKeys}
            owners={multiUser ? owners : null}
          />
        </Modal>
        <Modal isOpen={!!assigning} onClose={() => setAssigning(null)}>
          {assigning && (
            <AssignOwnerModal
              apiKey={assigning}
              owners={owners}
              closeModal={() => setAssigning(null)}
              onSuccess={fetchExistingKeys}
            />
          )}
        </Modal>
      </div>
    </div>
  );
}

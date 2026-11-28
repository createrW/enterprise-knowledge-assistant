import moment from "moment";
import useInFlightGuard from "@/hooks/useInFlightGuard";
import Admin from "@/models/admin";
import { Trash, UserCheck } from "@phosphor-icons/react";
import { userFromStorage } from "@/utils/request";
import System from "@/models/system";
import { useTranslation } from "react-i18next";
import showToast from "@/utils/toast";

/**
 * 密钥只在创建时显示一次，列表只显示非机密的前缀，
 * 以便仍能辨认某个 key。
 * @param {{secretPrefix?: string|null}} apiKey
 * @returns {string}
 */
export function maskedSecret(apiKey) {
  return `${apiKey?.secretPrefix || ""}••••••••`;
}

function KeyStatus({ apiKey }) {
  const { t } = useTranslation();
  if (!apiKey.user)
    return (
      <span className="px-2 py-0.5 rounded-full bg-red-500/20 text-red-300 light:text-red-700">
        {t("api.row.status.unbound")}
      </span>
    );
  if (apiKey.legacyDisabled)
    return (
      <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 light:text-amber-700">
        {t("api.row.status.legacy")}
      </span>
    );
  return (
    <span className="px-2 py-0.5 rounded-full bg-green-500/20 text-green-300 light:text-green-700">
      {t("api.row.status.active")}
    </span>
  );
}

export default function ApiKeyRow({
  apiKey,
  removeApiKey,
  multiUser = false,
  onAssignOwner = null,
}) {
  const { t } = useTranslation();
  const [revoking, guarded] = useInFlightGuard();
  // 根据返回结果决定是否移除该行：失败时保留并提示（U7，frontend-1）。
  const handleDelete = () =>
    guarded(async () => {
      if (!window.confirm(t("api.row.revokeConfirm"))) return false;
      const Model = !!userFromStorage() ? Admin : System;
      const revoked = await Model.deleteApiKey(apiKey.id);
      if (!revoked) {
        showToast(t("api.row.revokeFailed"), "error", { clear: true });
        return false;
      }
      removeApiKey(apiKey.id);
      return true;
    });

  const needsOwner = multiUser && (!apiKey.user || apiKey.legacyDisabled);

  return (
    <>
      <tr className="bg-transparent text-white text-opacity-80 text-xs font-medium border-b border-white/10">
        <td scope="row" className="px-4 py-3 align-middle">
          {/* 长名称自动换行，使操作列始终可见。 */}
          <div className="max-w-[200px] break-words">
            {apiKey.name || t("api.row.unnamed")}
          </div>
        </td>
        <td scope="row" className="px-4 py-3 align-middle">
          <code className="font-mono text-[11px] whitespace-nowrap text-theme-text-primary">
            {maskedSecret(apiKey)}
          </code>
        </td>
        {multiUser && (
          <td className="px-4 py-3 text-left align-middle">
            {apiKey.user?.username || "--"}
          </td>
        )}
        <td className="px-4 py-3 text-left align-middle">
          {apiKey.createdBy?.username || "--"}
        </td>
        <td className="px-4 py-3 whitespace-nowrap align-middle">
          {moment(apiKey.createdAt).format("lll")}
        </td>
        <td className="px-4 py-3 align-middle">
          {apiKey.lastUsedAt
            ? moment(apiKey.lastUsedAt).fromNow()
            : t("api.row.neverUsed")}
        </td>
        {multiUser && (
          <td className="px-4 py-3 whitespace-nowrap align-middle">
            <KeyStatus apiKey={apiKey} />
          </td>
        )}
        <td className="px-4 py-3 align-middle">
          <div className="flex items-center gap-x-2">
            {needsOwner && onAssignOwner && (
              <button
                type="button"
                onClick={() => onAssignOwner(apiKey)}
                aria-label={t("api.row.assignOwner")}
                title={t("api.row.assignOwner")}
                className="text-xs font-medium text-blue-300 light:text-blue-600 rounded-lg px-2 py-1 hover:bg-white hover:light:bg-blue-50 hover:bg-opacity-10"
              >
                <UserCheck className="h-5 w-5" />
              </button>
            )}
            <button
              type="button"
              onClick={handleDelete}
              disabled={revoking}
              aria-busy={revoking}
              aria-label={t("api.row.revoke")}
              title={t("api.row.revoke")}
              className="text-xs font-medium text-white/80 light:text-black/80 hover:light:text-red-500 hover:text-red-300 rounded-lg px-2 py-1 hover:bg-white hover:light:bg-red-50 hover:bg-opacity-10 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Trash className="h-5 w-5" />
            </button>
          </div>
        </td>
      </tr>
    </>
  );
}

import moment from "moment";
import Admin from "@/models/admin";
import { Trash, UserCheck } from "@phosphor-icons/react";
import { userFromStorage } from "@/utils/request";
import System from "@/models/system";
import { useTranslation } from "react-i18next";

/**
 * Secrets are only shown once, when a key is created. Listings show the
 * non-secret prefix so a key can still be recognised.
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
  const handleDelete = async () => {
    if (!window.confirm(t("api.row.revokeConfirm"))) return false;

    const user = userFromStorage();
    const Model = !!user ? Admin : System;
    await Model.deleteApiKey(apiKey.id);
    removeApiKey(apiKey.id);
  };

  const needsOwner = multiUser && (!apiKey.user || apiKey.legacyDisabled);

  return (
    <>
      <tr className="bg-transparent text-white text-opacity-80 text-xs font-medium border-b border-white/10">
        <td scope="row" className="px-4 py-3 align-middle">
          {/* Long names wrap so the actions column stays in view. */}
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
              aria-label={t("api.row.revoke")}
              title={t("api.row.revoke")}
              className="text-xs font-medium text-white/80 light:text-black/80 hover:light:text-red-500 hover:text-red-300 rounded-lg px-2 py-1 hover:bg-white hover:light:bg-red-50 hover:bg-opacity-10"
            >
              <Trash className="h-5 w-5" />
            </button>
          </div>
        </td>
      </tr>
    </>
  );
}

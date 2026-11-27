import React, { useState } from "react";
import { Copy, Check, WarningCircle } from "@phosphor-icons/react";
import Admin from "@/models/admin";
import paths from "@/utils/paths";
import { userFromStorage } from "@/utils/request";
import System from "@/models/system";
import { useTranslation } from "react-i18next";
import {
  ModalHeader,
  ModalBody,
  ModalFooter,
  ModalPrimaryButton,
  ModalSecondaryButton,
  ModalInput,
  ModalLabel,
  ModalHint,
} from "@/components/lib/Modal";

const SECRET_INPUT_ID = "new-api-key-secret";

async function createWithInstanceEndpoint(data) {
  const Model = !!userFromStorage() ? Admin : System;
  return Model.generateApiKey(data);
}

/**
 * Create an API key and show its secret exactly once.
 * The secret cannot be retrieved later, so closing before it was copied asks for
 * confirmation, and when the clipboard is unavailable the secret stays on screen
 * selected for manual copying.
 * @param {Object} props
 * @param {() => void} props.closeModal
 * @param {() => void} [props.onSuccess] - called once the key exists
 * @param {(data: {name: string, userId?: number}) => Promise<{apiKey: object|null, error: string|null}>} [props.createKey]
 *   defaults to the instance endpoint (admin in multi-user mode, system otherwise)
 * @param {{id: number, username: string}[]|null} [props.owners] - lets admins issue the key to another user
 */
export default function NewApiKeyModal({
  closeModal,
  onSuccess,
  createKey = createWithInstanceEndpoint,
  owners = null,
}) {
  const { t } = useTranslation();
  const [apiKey, setApiKey] = useState(null);
  const [name, setName] = useState("");
  const [ownerId, setOwnerId] = useState("");
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [creating, setCreating] = useState(false);

  const handleCreate = async (e) => {
    e.preventDefault();
    // React bubbles events through portals: keep this submit from reaching a form
    // the modal was opened from (e.g. the account settings form).
    e.stopPropagation();
    // 在途期间拒绝重复提交，否则会生成明文丢失的孤儿密钥。
    if (creating) return;
    setCreating(true);
    setError(null);
    try {
      const data = { name };
      if (owners && ownerId) data.userId = Number(ownerId);
      const { apiKey: newApiKey, error } = await createKey(data);
      if (!!newApiKey) {
        setApiKey(newApiKey);
        onSuccess?.();
      }
      setError(error);
    } finally {
      setCreating(false);
    }
  };

  const copyApiKey = async () => {
    try {
      await window.navigator.clipboard.writeText(apiKey.secret);
      setCopied(true);
      setCopyFailed(false);
    } catch {
      setCopyFailed(true);
      document.getElementById(SECRET_INPUT_ID)?.select();
    }
  };

  const handleClose = () => {
    // 创建请求在途时密钥明文尚未返回，关闭会使其丢失。
    if (creating) return;
    if (apiKey && !copied && !window.confirm(t("api.secret.unsavedConfirm")))
      return;
    closeModal();
  };

  return (
    <form onSubmit={handleCreate} className="flex flex-col gap-y-5">
      <ModalHeader
        title={apiKey ? t("api.secret.title") : t("api.modal.title")}
        onClose={handleClose}
      />
      <ModalBody>
        {error && (
          <p className="text-red-400 text-sm" role="alert">
            {t("api.messages.error", { error })}
          </p>
        )}
        {!apiKey && (
          <>
            <ModalInput
              label={t("api.modal.name.label")}
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("api.modal.name.placeholder")}
              hint={t("api.modal.name.helper")}
            />
            {owners && (
              <div className="flex flex-col gap-y-1.5">
                <ModalLabel htmlFor="api-key-owner">
                  {t("api.modal.owner.label")}
                </ModalLabel>
                <select
                  id="api-key-owner"
                  value={ownerId}
                  onChange={(e) => setOwnerId(e.target.value)}
                  className="bg-zinc-800 border border-zinc-800 light:bg-white light:border-slate-300 px-3.5 outline-none focus:border-sky-500 text-zinc-100 light:text-slate-900 text-sm rounded-lg block h-[34px]"
                >
                  <option value="">{t("api.modal.owner.self")}</option>
                  {owners.map((owner) => (
                    <option key={owner.id} value={owner.id}>
                      {owner.username}
                    </option>
                  ))}
                </select>
                <ModalHint>{t("api.modal.owner.helper")}</ModalHint>
              </div>
            )}
            <p className="text-xs text-zinc-400 light:text-slate-600">
              {t("api.modal.helper")}
            </p>
          </>
        )}
        {apiKey && (
          <>
            <p
              className="flex items-start gap-x-2 text-sm text-amber-300 light:text-amber-700"
              role="note"
            >
              <WarningCircle size={18} className="shrink-0 mt-0.5" />
              {t("api.secret.warning")}
            </p>
            <div className="relative">
              <input
                id={SECRET_INPUT_ID}
                type="text"
                readOnly={true}
                value={apiKey.secret}
                aria-label={t("api.secret.label")}
                onFocus={(e) => e.target.select()}
                className="border-none bg-zinc-800 text-zinc-100 light:bg-white light:text-slate-900 font-mono text-sm rounded-lg outline-none block w-full p-2.5 pr-10"
              />
              <button
                type="button"
                onClick={copyApiKey}
                aria-label={t("api.secret.copy")}
                className="border-none absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-md bg-transparent hover:bg-zinc-800 light:hover:bg-slate-100 transition-all duration-300"
              >
                {copied ? (
                  <Check size={20} className="text-green-400" weight="bold" />
                ) : (
                  <Copy
                    size={20}
                    className="text-slate-50 light:text-slate-900"
                    weight="bold"
                  />
                )}
              </button>
            </div>
            <p className="text-xs" role="status" aria-live="polite">
              {copied && (
                <span className="text-green-400">{t("api.secret.copied")}</span>
              )}
              {copyFailed && (
                <span className="text-red-400">
                  {t("api.secret.copyFailed")}
                </span>
              )}
            </p>
          </>
        )}
        <a
          href={paths.apiDocs()}
          target="_blank"
          rel="noreferrer"
          className="text-blue-400 hover:underline"
        >
          {t("api.link")} &rarr;
        </a>
      </ModalBody>
      <ModalFooter className={apiKey ? "justify-end" : undefined}>
        {!apiKey ? (
          <>
            <ModalSecondaryButton
              onClick={closeModal}
              type="button"
              disabled={creating}
            >
              {t("api.modal.cancel")}
            </ModalSecondaryButton>
            <ModalPrimaryButton type="submit" disabled={creating}>
              {t("api.modal.create")}
            </ModalPrimaryButton>
          </>
        ) : (
          <ModalPrimaryButton onClick={handleClose} type="button">
            {t("api.secret.done")}
          </ModalPrimaryButton>
        )}
      </ModalFooter>
    </form>
  );
}

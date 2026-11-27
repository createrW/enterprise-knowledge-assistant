import { useState } from "react";
import Admin from "@/models/admin";
import { useTranslation } from "react-i18next";
import {
  ModalHeader,
  ModalBody,
  ModalFooter,
  ModalPrimaryButton,
  ModalSecondaryButton,
  ModalLabel,
  ModalHint,
} from "@/components/lib/Modal";
import { maskedSecret } from "../ApiKeyRow";

/**
 * Confirm (or reassign) who a key belongs to and enable it. Keys created before
 * keys were tied to users stay disabled until an administrator does this.
 * @param {Object} props
 * @param {object} props.apiKey
 * @param {{id: number, username: string}[]} props.owners
 * @param {() => void} props.closeModal
 * @param {() => void} props.onSuccess
 */
export default function AssignOwnerModal({
  apiKey,
  owners = [],
  closeModal,
  onSuccess,
}) {
  const { t } = useTranslation();
  const [ownerId, setOwnerId] = useState(String(apiKey?.user?.id ?? ""));
  const [error, setError] = useState(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    const { apiKey: updated, error } = await Admin.assignApiKeyOwner(
      apiKey.id,
      Number(ownerId)
    );
    if (!updated) return setError(error);
    onSuccess();
    closeModal();
  };

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-y-5">
      <ModalHeader
        title={t("api.assign.title")}
        subtitle={`${apiKey.name || t("api.row.unnamed")} · ${maskedSecret(apiKey)}`}
        onClose={closeModal}
      />
      <ModalBody>
        {error && (
          <p className="text-red-400 text-sm" role="alert">
            {t("api.messages.error", { error })}
          </p>
        )}
        <p className="text-sm text-zinc-300 light:text-slate-700">
          {t("api.assign.description")}
        </p>
        <div className="flex flex-col gap-y-1.5">
          <ModalLabel htmlFor="api-key-assign-owner">
            {t("api.assign.label")}
          </ModalLabel>
          <select
            id="api-key-assign-owner"
            required={true}
            value={ownerId}
            onChange={(e) => setOwnerId(e.target.value)}
            className="bg-zinc-800 border border-zinc-800 light:bg-white light:border-slate-300 px-3.5 outline-none focus:border-sky-500 text-zinc-100 light:text-slate-900 text-sm rounded-lg block h-[34px]"
          >
            <option value="" disabled={true}>
              {t("api.assign.placeholder")}
            </option>
            {owners.map((owner) => (
              <option key={owner.id} value={owner.id}>
                {owner.username}
              </option>
            ))}
          </select>
          <ModalHint>{t("api.modal.owner.helper")}</ModalHint>
        </div>
      </ModalBody>
      <ModalFooter>
        <ModalSecondaryButton onClick={closeModal} type="button">
          {t("api.modal.cancel")}
        </ModalSecondaryButton>
        <ModalPrimaryButton type="submit" disabled={!ownerId}>
          {t("api.assign.submit")}
        </ModalPrimaryButton>
      </ModalFooter>
    </form>
  );
}

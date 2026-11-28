import { useState } from "react";
import Admin from "@/models/admin";
import useInFlightGuard from "@/hooks/useInFlightGuard";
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
 * 确认（或重新指定）key 的归属用户并启用它。在 key 与用户绑定之前创建的 key
 * 保持禁用，直到管理员执行此操作。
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
  const [saving, guarded] = useInFlightGuard();

  const handleSubmit = async (e) => {
    e.preventDefault();
    // 在途守卫：连点或回车重复提交时只发出一次请求（U7，frontend-10）。
    await guarded(async () => {
      setError(null);
      const { apiKey: updated, error } = await Admin.assignApiKeyOwner(
        apiKey.id,
        Number(ownerId)
      );
      if (!updated) return setError(error);
      onSuccess();
      closeModal();
    });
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
        <ModalPrimaryButton type="submit" disabled={!ownerId || saving}>
          {t("api.assign.submit")}
        </ModalPrimaryButton>
      </ModalFooter>
    </form>
  );
}

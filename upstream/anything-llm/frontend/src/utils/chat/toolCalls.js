/** 在某个分区打开账号设置，例如从“缺少凭证”卡片进入。 */
export const OPEN_ACCOUNT_SETTINGS_EVENT = "open-account-settings";

/** 显示用户的工具凭证（账号设置，“Tool credentials”）。 */
export function openToolCredentials() {
  window.dispatchEvent(
    new CustomEvent(OPEN_ACCOUNT_SETTINGS_EVENT, {
      detail: { section: "tool-credentials" },
    })
  );
}

/** Opens the account settings at a section, e.g. from a "credential missing" card. */
export const OPEN_ACCOUNT_SETTINGS_EVENT = "open-account-settings";

/** Show the user's tool credentials (account settings, "Tool credentials"). */
export function openToolCredentials() {
  window.dispatchEvent(
    new CustomEvent(OPEN_ACCOUNT_SETTINGS_EVENT, {
      detail: { section: "tool-credentials" },
    })
  );
}

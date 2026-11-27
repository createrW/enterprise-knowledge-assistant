import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import MCPServers from "@/models/mcpServers";
import useUser from "@/hooks/useUser";
import { SavedIndicator, useAutosaveForm } from "@/components/AutosaveForm";
import { safeJsonParse } from "@/utils/request";

/**
 * Administrators choose the MCP tool services this workspace (department) may
 * use in agent sessions; with none, its agents get no MCP tools. Options are
 * the MCP servers configured on this instance. The server refuses anything
 * else and the reason is shown here (`error`).
 * @param {Object} props
 * @param {{allowedMcpServers?: string|null}} props.workspace
 * @param {string|null} props.error - why the last save was refused
 */
export default function AllowedMcpServers({ workspace, error = null }) {
  const { t } = useTranslation();
  const { user } = useUser();
  const { markDirty, save } = useAutosaveForm();
  const headingId = useId();
  const [servers, setServers] = useState(null);
  const [selected, setSelected] = useState(
    () => safeJsonParse(workspace?.allowedMcpServers, []) ?? []
  );
  const canEdit = !user || user.role === "admin";

  useEffect(() => {
    if (!canEdit) return;
    MCPServers.listServers().then(({ servers: found = [] }) =>
      setServers(found)
    );
  }, [canEdit]);

  function toggle(name) {
    setSelected((list) =>
      list.includes(name) ? list.filter((n) => n !== name) : [...list, name]
    );
    markDirty("allowedMcpServers");
    save();
  }

  return (
    <div className="flex flex-col gap-y-[8px]">
      <p id={headingId} className="block input-label">
        {t("agent.mcp_access.title")}
        <SavedIndicator name="allowedMcpServers" />
      </p>
      <p className="text-white text-opacity-60 text-xs font-medium">
        {t("agent.mcp_access.description")}
      </p>
      <input
        type="hidden"
        name="allowedMcpServers"
        value={JSON.stringify(selected)}
      />
      {canEdit ? (
        <div
          role="group"
          aria-labelledby={headingId}
          className="flex flex-col gap-y-2 rounded-lg bg-theme-settings-input-bg p-3"
        >
          {servers?.length === 0 && (
            <p className="text-xs text-white text-opacity-60">
              {t("agent.mcp_access.none")}
            </p>
          )}
          {(servers ?? []).map(({ name, config, running }) => (
            <label
              key={name}
              className="flex items-center gap-x-2 text-sm text-white light:text-slate-900 cursor-pointer"
            >
              <input
                type="checkbox"
                checked={selected.includes(name)}
                // The hidden field carries the list; keep these out of the form.
                onChange={(e) => {
                  e.stopPropagation();
                  toggle(name);
                }}
              />
              {name}
              {config?.anythingllm?.credential?.mode === "per_user" && (
                <span className="rounded-full bg-white/10 light:bg-slate-200 px-1.5 py-0.5 text-[11px] text-white text-opacity-80 light:text-slate-700">
                  {t("agent.mcp_access.per_user")}
                </span>
              )}
              {!running && (
                <span className="text-[11px] text-amber-300 light:text-amber-700">
                  {t("agent.mcp_access.not_running")}
                </span>
              )}
            </label>
          ))}
        </div>
      ) : (
        <p className="text-sm text-white light:text-slate-900">
          {selected.length ? selected.join(", ") : t("agent.mcp_access.empty")}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-400 light:text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}

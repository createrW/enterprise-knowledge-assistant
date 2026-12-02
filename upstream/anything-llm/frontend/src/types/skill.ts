/**
 * Frontend TypeScript contracts for workspace-scoped Skills UI & state.
 * Keep aligned with server/types/skill.ts.
 */

export type SkillScope = "system" | "workspace";
export type SkillApprovalMode = "none" | "web_confirm" | "blocked_non_web";

export interface SkillListItem {
  id: number;
  slug: string;
  name: string;
  description: string;
  scope: SkillScope;
  allowedTools: readonly string[];
  approvalMode: SkillApprovalMode;
  enabled: boolean;
  pinned: boolean;
  updatedAt: string;
}

export interface UpsertWorkspaceSkillPayload {
  enabled?: boolean;
  pinned?: boolean;
}

export interface SkillChipToken {
  slug: string;
  name: string;
  rawInput: string;
}

export interface SkillStateSnapshot {
  workspaceSlug: string | null;
  loading: boolean;
  savingSlug: string | null;
  error: string | null;
  items: readonly SkillListItem[];
  selectedSlug: string | null;
}

export interface WorkspaceSkillsApiResult {
  skills: readonly SkillListItem[];
  error: string | null;
}

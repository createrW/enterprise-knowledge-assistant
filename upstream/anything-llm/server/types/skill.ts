/**
 * Backend TypeScript contracts for workspace-scoped Skills.
 * Note: Concrete Prisma migration, request validation middleware, and API handlers
 * are intentionally left for hands-on implementation (see docs/plans/2026-12-02-typescript-skills-handson-guide.md).
 */

export type SkillScope = "system" | "workspace";

/**
 * Mirrors CKB's MCP channel-safety policy:
 * write-capable tools triggered from skills must never auto-approve outside interactive web sessions.
 */
export type SkillApprovalMode = "none" | "web_confirm" | "blocked_non_web";

export interface SkillInputFieldSchema {
  name: string;
  label: string;
  required: boolean;
  type: "string" | "number" | "boolean" | "enum";
  enumValues?: readonly string[];
  maxLength?: number;
}

export interface SkillDefinition {
  id: number;
  slug: string;
  name: string;
  description: string;
  scope: SkillScope;
  promptTemplate: string;
  allowedTools: readonly string[];
  approvalMode: SkillApprovalMode;
  inputFields: readonly SkillInputFieldSchema[];
  createdByUserId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceSkillBinding {
  id: number;
  workspaceId: number;
  skillId: number;
  enabled: boolean;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  skill?: SkillDefinition;
}

export interface CreateSkillInput {
  slug: string;
  name: string;
  description: string;
  scope: SkillScope;
  promptTemplate: string;
  allowedTools: readonly string[];
  approvalMode: SkillApprovalMode;
  inputFields?: readonly SkillInputFieldSchema[];
}

export interface UpdateWorkspaceSkillBindingInput {
  enabled?: boolean;
  pinned?: boolean;
}

export interface SkillExecutionContext {
  workspaceId: number;
  workspaceSlug: string;
  userId: number;
  userRole: "admin" | "manager" | "default";
  channel: "web" | "api_v1" | "cli";
  workspaceAllowedMcpServers: readonly string[];
  resolvedAllowedTools: readonly string[];
}

export interface SkillValidationIssue {
  field: keyof CreateSkillInput | "workspaceId" | "allowedTools";
  code:
    | "REQUIRED"
    | "INVALID_SLUG"
    | "RESERVED_SLUG"
    | "TOO_LONG"
    | "INVALID_TEMPLATE"
    | "TOOL_NOT_ALLOWLISTED"
    | "UNSUPPORTED_APPROVAL_MODE";
  message: string;
}

export interface SkillValidationResult {
  valid: boolean;
  issues: readonly SkillValidationIssue[];
}

export interface WorkspaceSkillsResponse {
  skills: readonly WorkspaceSkillBinding[];
}

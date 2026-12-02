const SEED_BIO_PREFIX = "[ckb-demo-seed]";

/**
 * 公开在线演示沙箱（CKB_PUBLIC_DEMO=1）允许一键体验的普通员工角色清单。
 * 安全不变量：
 * 1. 默认完全关闭（CKB_PUBLIC_DEMO 未设为 1/true 时绝不启用，不影响日常开发、测试与正式生产部署）；
 * 2. 硬编码仅包含普通部门角色（alice/bob/carol/dave），绝不包含 admin/manager；
 * 3. 数据库记录必须同时满足 role === "default"、未停用、且携带播种标记 [ckb-demo-seed]。
 */
const DEMO_PERSONAS = Object.freeze([
  {
    username: "alice",
    displayName: "Alice",
    roleEn: "R&D Engineer",
    roleZh: "研发工程师",
    scopeEn: "R&D · Engineering SOPs",
    scopeZh: "研发部 · 工程规范库",
    preferredSlugs: ["rd", "abc-rnd", "abc-all"],
  },
  {
    username: "bob",
    displayName: "Bob",
    roleEn: "Finance Analyst",
    roleZh: "财务专员",
    scopeEn: "Finance · Expense Policy",
    scopeZh: "财务部 · 报销预算库",
    preferredSlugs: ["finance", "abc-all"],
  },
  {
    username: "carol",
    displayName: "Carol",
    roleEn: "People & HR",
    roleZh: "人力行政专员",
    scopeEn: "HR · Onboarding & Leave",
    scopeZh: "人力行政库 · 考勤入职",
    preferredSlugs: ["abc-hr", "abc-all"],
  },
  {
    username: "dave",
    displayName: "Dave",
    roleEn: "Security Engineer",
    roleZh: "安全合规工程师",
    scopeEn: "SecOps · 4-Tier Data Matrix",
    scopeZh: "安全合规库 · 数据分级",
    preferredSlugs: ["abc-sec", "abc-all"],
  },
]);

function isPublicDemoEnabled(env = process.env) {
  const raw = String(env?.CKB_PUBLIC_DEMO || "")
    .trim()
    .toLowerCase();
  return raw === "1" || raw === "true";
}

function findDemoPersona(username) {
  if (typeof username !== "string") return null;
  const clean = username.trim().toLowerCase();
  return DEMO_PERSONAS.find((p) => p.username === clean) || null;
}

function isEligibleDemoSeedUser(user) {
  if (!user || typeof user !== "object") return false;
  if (user.role !== "default") return false;
  if (Boolean(user.suspended)) return false;
  return String(user.bio || "").startsWith(SEED_BIO_PREFIX);
}

function pickTargetWorkspaceSlug(workspaces = [], persona = null) {
  if (!Array.isArray(workspaces) || workspaces.length === 0) return null;
  const bySlug = new Set(
    workspaces.map((ws) => ws?.slug).filter((s) => typeof s === "string" && s)
  );
  for (const candidate of persona?.preferredSlugs || []) {
    if (bySlug.has(candidate)) return candidate;
  }
  return workspaces[0]?.slug || null;
}

function presentDemoPersona(persona, workspaces = []) {
  return {
    username: persona.username,
    displayName: persona.displayName,
    roleEn: persona.roleEn,
    roleZh: persona.roleZh,
    scopeEn: persona.scopeEn,
    scopeZh: persona.scopeZh,
    workspaceCount: Array.isArray(workspaces) ? workspaces.length : 0,
    targetWorkspace: pickTargetWorkspaceSlug(workspaces, persona),
  };
}

module.exports = {
  SEED_BIO_PREFIX,
  DEMO_PERSONAS,
  isPublicDemoEnabled,
  findDemoPersona,
  isEligibleDemoSeedUser,
  pickTargetWorkspaceSlug,
  presentDemoPersona,
};

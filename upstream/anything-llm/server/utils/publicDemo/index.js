const crypto = require("node:crypto");

const SEED_BIO_PREFIX = "[ckb-demo-seed]";
const EPHEMERAL_BIO_PREFIX = "[ckb-demo-ephemeral:";
const DEFAULT_DEMO_TTL_MS = 2 * 60 * 60 * 1000;
const DEFAULT_MAX_EPHEMERAL_USERS = 200;

/**
 * 公开在线演示沙箱（CKB_PUBLIC_DEMO=1）允许一键体验的普通员工角色清单。
 * 安全不变量：
 * 1. 默认完全关闭（CKB_PUBLIC_DEMO 未设为 1/true 时绝不启用，不影响日常开发、测试与正式生产部署）；
 * 2. 硬编码仅包含普通部门角色（alice/bob/carol/dave），绝不包含 admin/manager；
 * 3. 模板账号必须同时满足 role === "default"、未停用、且携带播种标记 [ckb-demo-seed]；
 * 4. 访客会话按 visitorId 派生隔离的临时 default 账号（demo_<persona>_<hash>），到期由 TTL 自动清理。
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

function demoTtlMs(env = process.env) {
  const parsed = Number.parseInt(String(env?.CKB_PUBLIC_DEMO_TTL_MS ?? ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_DEMO_TTL_MS;
}

function demoMaxEphemeralUsers(env = process.env) {
  const parsed = Number.parseInt(
    String(env?.CKB_PUBLIC_DEMO_MAX_USERS ?? ""),
    10
  );
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : DEFAULT_MAX_EPHEMERAL_USERS;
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

/**
 * 规整访客标识并返回用于拼接隔离账号名的短哈希：
 * 合法外部 ID（[a-zA-Z0-9_-]{8,64}）原样回传以便前端持久化，其余情况自动生成新 UUID。
 */
function normalizeVisitorId(rawVisitorId = null) {
  const trimmed = typeof rawVisitorId === "string" ? rawVisitorId.trim() : "";
  const visitorId = /^[a-zA-Z0-9_-]{8,64}$/.test(trimmed)
    ? trimmed
    : crypto.randomUUID();
  const visitorTag = crypto
    .createHash("sha256")
    .update(visitorId)
    .digest("hex")
    .slice(0, 10);
  return { visitorId, visitorTag };
}

function ephemeralUsernameFor(personaUsername, visitorTag) {
  return `demo_${String(personaUsername).toLowerCase()}_${String(visitorTag).toLowerCase()}`;
}

function buildEphemeralBio(personaUsername, nowMs = Date.now()) {
  return `${EPHEMERAL_BIO_PREFIX}${Number(nowMs)}:${personaUsername}]`;
}

function parseEphemeralBio(bio = "") {
  if (typeof bio !== "string" || !bio.startsWith(EPHEMERAL_BIO_PREFIX)) {
    return null;
  }
  const m = bio.match(/^\[ckb-demo-ephemeral:(\d+):([a-z]+)\]/);
  if (!m) return null;
  return { timestampMs: Number(m[1]), persona: m[2] };
}

function personaNameFromUser(user) {
  if (!user || typeof user !== "object") return null;
  if (findDemoPersona(user.username)) return user.username.trim().toLowerCase();
  const fromBio = parseEphemeralBio(user.bio);
  if (fromBio?.persona && findDemoPersona(fromBio.persona)) {
    return fromBio.persona;
  }
  const match = String(user.username || "").match(
    /^demo_([a-z]+)_[0-9a-f]{6,16}$/
  );
  return match && findDemoPersona(match[1]) ? match[1] : null;
}

/** 清理超过 TTL 或超出容量上限的临时演示用户（级联删除其工作区成员关系、对话与凭证）。 */
async function cleanupExpiredEphemeralUsers(
  prisma,
  {
    nowMs = Date.now(),
    ttlMs = demoTtlMs(),
    maxUsers = demoMaxEphemeralUsers(),
  } = {}
) {
  if (!prisma?.users?.findMany) return { deletedIds: [] };
  const ephemeralUsers = await prisma.users.findMany({
    where: {
      role: "default",
      bio: { startsWith: EPHEMERAL_BIO_PREFIX },
    },
    select: { id: true, bio: true, createdAt: true },
  });

  const expiredIds = [];
  const active = [];
  for (const row of ephemeralUsers) {
    const meta = parseEphemeralBio(row.bio);
    const ts =
      meta?.timestampMs ??
      (row.createdAt instanceof Date ? row.createdAt.getTime() : 0);
    if (!Number.isFinite(ts) || nowMs - ts > ttlMs) {
      expiredIds.push(row.id);
    } else {
      active.push({ id: row.id, ts });
    }
  }

  if (active.length > maxUsers) {
    active.sort((a, b) => a.ts - b.ts);
    const overflow = active.length - maxUsers;
    for (let i = 0; i < overflow; i += 1) expiredIds.push(active[i].id);
  }

  if (expiredIds.length > 0) {
    await prisma.users.deleteMany({
      where: {
        id: { in: expiredIds },
        role: "default",
        bio: { startsWith: EPHEMERAL_BIO_PREFIX },
      },
    });
  }
  return { deletedIds: expiredIds };
}

/**
 * 为指定访客创建或复用隔离的临时演示账号（仅绑定该模板角色的普通成员权限）：
 * 同步模板角色的工作区授权与 per_user MCP 凭证，但对话记录与线程完全独立。
 */
async function provisionEphemeralDemoSession({
  persona,
  templateUser,
  visitorId = null,
  prisma,
  bcryptHash = null,
  nowMs = Date.now(),
  ttlMs = demoTtlMs(),
  maxUsers = demoMaxEphemeralUsers(),
}) {
  await cleanupExpiredEphemeralUsers(prisma, { nowMs, ttlMs, maxUsers });

  const normalized = normalizeVisitorId(visitorId);
  const username = ephemeralUsernameFor(
    persona.username,
    normalized.visitorTag
  );
  const bio = buildEphemeralBio(persona.username, nowMs);

  let ephemeralUser = await prisma.users.findUnique({ where: { username } });
  if (!ephemeralUser) {
    const hashFn =
      bcryptHash || ((secret) => require("bcryptjs").hashSync(secret, 10));
    const randomPassword = `Demo-${crypto.randomBytes(16).toString("hex")}!Aa1`;
    try {
      ephemeralUser = await prisma.users.create({
        data: {
          username,
          password: hashFn(randomPassword),
          role: "default",
          suspended: 0,
          dailyMessageLimit: templateUser.dailyMessageLimit ?? null,
          bio,
        },
      });
    } catch (err) {
      if (err?.code === "P2002") {
        ephemeralUser = await prisma.users.findUnique({ where: { username } });
      } else {
        throw err;
      }
    }
  } else {
    if (ephemeralUser.role !== "default" || Boolean(ephemeralUser.suspended)) {
      throw new Error("Invalid ephemeral demo user state.");
    }
    ephemeralUser = await prisma.users.update({
      where: { id: ephemeralUser.id },
      data: { bio },
    });
  }

  if (!ephemeralUser)
    throw new Error("Failed to provision ephemeral demo user.");

  // 同步模板角色的工作区授权
  const templateMemberships = await prisma.workspace_users.findMany({
    where: { user_id: templateUser.id },
    select: { workspace_id: true },
  });
  if (templateMemberships.length > 0) {
    const existingLinks = await prisma.workspace_users.findMany({
      where: { user_id: ephemeralUser.id },
      select: { workspace_id: true },
    });
    const haveWsIds = new Set(existingLinks.map((l) => l.workspace_id));
    const missingWs = templateMemberships
      .map((m) => m.workspace_id)
      .filter((wsId) => !haveWsIds.has(wsId));
    if (missingWs.length > 0) {
      for (const workspace_id of missingWs) {
        await prisma.workspace_users.create({
          data: {
            user_id: ephemeralUser.id,
            workspace_id,
          },
        });
      }
    }
  }

  // 复制模板角色的加密 MCP 凭证，使每个访客可独立体验 @agent 工单工具与确认审批流
  if (prisma.user_mcp_credentials?.findMany) {
    const templateCreds = await prisma.user_mcp_credentials.findMany({
      where: { userId: templateUser.id },
    });
    for (const cred of templateCreds) {
      await prisma.user_mcp_credentials.upsert({
        where: {
          userId_serverName: {
            userId: ephemeralUser.id,
            serverName: cred.serverName,
          },
        },
        update: {},
        create: {
          userId: ephemeralUser.id,
          serverName: cred.serverName,
          credential: cred.credential,
          serverUrlHash: cred.serverUrlHash,
        },
      });
    }
  }

  return {
    user: ephemeralUser,
    visitorId: normalized.visitorId,
    demoPersona: persona.username,
  };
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
  EPHEMERAL_BIO_PREFIX,
  DEFAULT_DEMO_TTL_MS,
  DEFAULT_MAX_EPHEMERAL_USERS,
  DEMO_PERSONAS,
  isPublicDemoEnabled,
  demoTtlMs,
  demoMaxEphemeralUsers,
  findDemoPersona,
  isEligibleDemoSeedUser,
  normalizeVisitorId,
  ephemeralUsernameFor,
  buildEphemeralBio,
  parseEphemeralBio,
  personaNameFromUser,
  cleanupExpiredEphemeralUsers,
  provisionEphemeralDemoSession,
  pickTargetWorkspaceSlug,
  presentDemoPersona,
};

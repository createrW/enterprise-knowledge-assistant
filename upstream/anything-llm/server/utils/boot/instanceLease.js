/**
 * 单实例租约（KTD15）。
 *
 * 同一份数据（同一个 SQLite 库与存储目录）同一时刻只允许一个实例运行：两个实例同时写，
 * 索引任务会被重复执行，进程内的限流与计数也会各算各的。租约存放在 instance_leases 表，一行一个租约。
 *
 * - 取得：在持有写锁的事务内读取当前记录。没有记录则创建；已过期或持有者是自己则改为自己；
 *   否则按轮询间隔重试，最多等待 TTL 加 10 秒（足够让崩溃的旧持有者的租约过期），
 *   仍被占用则抛出 LeaseHeldError，启动任务据此以退出码 75 退出，日志带上持有者的信息。
 * - 续约：独立的定时器每 20 秒一次，条件为“持有者等于自己”，不受单次索引尝试长短的影响。
 *   条件更新返回 0 说明租约已被其他实例取得或被删除，立即视为失去租约。
 *   续约抛出异常（例如数据库忙）时按轮询间隔重试；距离到期不足一个续约周期仍未成功，才视为失去租约。
 *   这样本实例总在租约到期之前停下，其他实例不会在它还在写的时候取得租约。
 * - 释放：只删除自己持有的记录。崩溃时来不及释放，由 TTL 兜底。
 *
 * 只比较本机时钟（同一台主机上的容器共用一个时钟）；共享网络文件系统上的多主机部署不受支持。
 * 租约不能替代正确的部署：它用来发现“两个实例共用一份数据”，让后来者退出、失去租约者尽快停止。
 */
const crypto = require("crypto");
const os = require("os");

const LEASE_EXIT_CODE = 75;
const DEFAULT_LEASE_NAME = "primary";
const DEFAULT_TTL_MS = 60_000;
const DEFAULT_RENEW_EVERY_MS = 20_000;
const DEFAULT_WAIT_EXTRA_MS = 10_000;
const DEFAULT_POLL_MS = 2_000;

function positiveIntFromEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function iso(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

/** 持有者的可读描述：实例 ID、主机名、启动时间与最后心跳。 */
function describeHolder(holder, now = Date.now()) {
  if (!holder) return "unknown holder";
  const heartbeat = new Date(holder.heartbeatAt).getTime();
  const ago = Number.isFinite(heartbeat)
    ? ` (${Math.max(0, Math.round((now - heartbeat) / 1000))}s ago)`
    : "";
  return (
    `instance ${holder.holderId} on ${holder.hostname || "unknown host"}, ` +
    `started ${iso(holder.startedAt)}, last heartbeat ${iso(holder.heartbeatAt)}${ago}, ` +
    `expires ${iso(holder.expiresAt)}`
  );
}

class LeaseHeldError extends Error {
  constructor(holder, waitedMs, now = Date.now()) {
    super(
      `The instance lease is held by another instance: ${describeHolder(holder, now)}. ` +
        `Waited ${Math.round(waitedMs / 1000)}s. Only one instance may use the same storage.`
    );
    this.name = "LeaseHeldError";
    this.holder = holder;
    this.exitCode = LEASE_EXIT_CODE;
  }
}

class InstanceLease {
  #held = false;
  #lost = false;
  #stopped = false;
  #expiresAt = 0;
  #timer = null;
  #onLost = null;

  constructor({
    prisma = require("../prisma"),
    name = DEFAULT_LEASE_NAME,
    holderId = crypto.randomUUID(),
    hostname = os.hostname(),
    startedAt = new Date(),
    ttlMs = positiveIntFromEnv("CKB_LEASE_TTL_MS", DEFAULT_TTL_MS),
    renewEveryMs = positiveIntFromEnv(
      "CKB_LEASE_RENEW_MS",
      DEFAULT_RENEW_EVERY_MS
    ),
    acquireTimeoutMs,
    pollMs = DEFAULT_POLL_MS,
    now = () => Date.now(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    logger = console,
  } = {}) {
    this.prisma = prisma;
    this.name = name;
    this.holderId = holderId;
    this.hostname = hostname;
    this.startedAt = startedAt;
    this.ttlMs = ttlMs;
    // 续约周期必须明显短于 TTL，否则一次续约失败就会过期
    if (renewEveryMs * 2 >= ttlMs) {
      const clamped = Math.max(1, Math.floor(ttlMs / 3));
      logger.warn(
        `[lease] renewal interval ${renewEveryMs}ms is too close to the TTL ${ttlMs}ms; using ${clamped}ms`
      );
      renewEveryMs = clamped;
    }
    this.renewEveryMs = renewEveryMs;
    this.acquireTimeoutMs = acquireTimeoutMs ?? ttlMs + DEFAULT_WAIT_EXTRA_MS;
    this.pollMs = Math.min(pollMs, this.renewEveryMs);
    this.now = now;
    this.sleep = sleep;
    this.logger = logger;
  }

  /** 本实例持有租约、没有失去，且按本机时钟尚未到期。 */
  isHeld() {
    return this.#held && !this.#lost && this.now() < this.#expiresAt;
  }

  /** 以本实例为持有者的记录内容（创建与接管共用）。 */
  #ownRecord(now) {
    return {
      holderId: this.holderId,
      hostname: this.hostname,
      startedAt: this.startedAt,
      heartbeatAt: new Date(now),
      expiresAt: new Date(now + this.ttlMs),
    };
  }

  /**
   * 尝试取得一次。读取与写入在同一个持有写锁的事务里，两个实例不会同时看到“没有记录”。
   * @returns {Promise<{acquired: true, previous: object|null} | {acquired: false, holder: object}>}
   */
  async tryAcquire() {
    const { writeTransaction } = require("../prisma/writeTransaction");
    const now = this.now();
    try {
      return await writeTransaction(
        async (tx) => {
          const current = await tx.instance_leases.findUnique({
            where: { name: this.name },
          });
          if (!current) {
            await tx.instance_leases.create({
              data: { name: this.name, ...this.#ownRecord(now) },
            });
            return { acquired: true, previous: null };
          }
          const mine = current.holderId === this.holderId;
          if (mine || new Date(current.expiresAt).getTime() <= now) {
            await tx.instance_leases.update({
              where: { name: this.name },
              data: this.#ownRecord(now),
            });
            return { acquired: true, previous: mine ? null : current };
          }
          return { acquired: false, holder: current };
        },
        { client: this.prisma }
      ).then((result) => {
        if (result.acquired) {
          this.#held = true;
          this.#lost = false;
          this.#expiresAt = now + this.ttlMs;
        }
        return result;
      });
    } catch (error) {
      // 写锁事务下不会出现主键冲突；万一出现（例如其他客户端绕过了事务），按“被占用”处理，下一轮重读
      if (error?.code === "P2002") {
        const holder = await this.prisma.instance_leases
          .findUnique({ where: { name: this.name } })
          .catch(() => null);
        return { acquired: false, holder };
      }
      throw error;
    }
  }

  /**
   * 取得租约，被占用时等待。超时仍被占用抛出 LeaseHeldError（退出码 75）；
   * 等待期间数据库一直出错则抛出最后一次的错误。
   */
  async acquire() {
    const started = this.now();
    let announced = false;
    for (;;) {
      // 等待期间已开始停止（release 被调用）：不再取得
      if (this.#stopped)
        throw new Error(
          "Instance lease acquisition was cancelled by shutdown."
        );
      let outcome;
      try {
        outcome = await this.tryAcquire();
      } catch (error) {
        outcome = { error };
        this.logger.warn(
          `[lease] could not read the instance lease: ${error?.message}; retrying`
        );
      }
      if (outcome.acquired) {
        if (outcome.previous)
          this.logger.warn(
            `[lease] took over an expired instance lease from ${describeHolder(outcome.previous, this.now())}`
          );
        this.logger.log(
          `[lease] acquired the instance lease as ${this.holderId} (ttl ${Math.round(this.ttlMs / 1000)}s)`
        );
        return;
      }
      if (outcome.holder && !announced) {
        announced = true;
        this.logger.warn(
          `[lease] the instance lease is held by ${describeHolder(outcome.holder, this.now())}; ` +
            `waiting up to ${Math.round(this.acquireTimeoutMs / 1000)}s for it to be released or to expire`
        );
      }
      const elapsed = this.now() - started;
      if (elapsed >= this.acquireTimeoutMs) {
        if (outcome.error) throw outcome.error;
        throw new LeaseHeldError(outcome.holder, elapsed, this.now());
      }
      await this.sleep(Math.min(this.pollMs, this.acquireTimeoutMs - elapsed));
    }
  }

  /**
   * 开始续约。失去租约时调用一次 onLost({reason})。
   * @param {{onLost?: (info: {reason: string}) => any}} [options]
   */
  startRenewal({ onLost } = {}) {
    this.#onLost = onLost || null;
    this.#stopped = false;
    this.#schedule(this.renewEveryMs);
  }

  #schedule(ms) {
    clearTimeout(this.#timer);
    if (this.#stopped || !this.#held || this.#lost) return;
    this.#timer = setTimeout(() => this.#tick(), ms);
    this.#timer.unref?.();
  }

  async #tick() {
    const outcome = await this.renewOnce();
    if (outcome === "renewed") this.#schedule(this.renewEveryMs);
    else if (outcome === "retry") this.#schedule(this.pollMs);
  }

  /**
   * 续约一次。
   * @returns {Promise<"renewed"|"retry"|"lost"|"idle">}
   */
  async renewOnce() {
    if (this.#stopped || !this.#held || this.#lost) return "idle";
    const now = this.now();
    try {
      const { count } = await this.prisma.instance_leases.updateMany({
        where: { name: this.name, holderId: this.holderId },
        data: {
          heartbeatAt: new Date(now),
          expiresAt: new Date(now + this.ttlMs),
        },
      });
      if (this.#stopped) return "idle";
      if (count === 1) {
        this.#expiresAt = now + this.ttlMs;
        return "renewed";
      }
      this.#markLost(
        "the lease record no longer belongs to this instance (another instance took it over or it was removed)"
      );
      return "lost";
    } catch (error) {
      if (this.#stopped) return "idle";
      const remaining = this.#expiresAt - this.now();
      if (remaining < this.renewEveryMs) {
        this.#markLost(
          `renewal kept failing (${error?.message}) and the lease expires in ${Math.max(0, Math.round(remaining / 1000))}s`
        );
        return "lost";
      }
      this.logger.warn(
        `[lease] renewal failed (${error?.message}); retrying, the lease is valid for another ${Math.round(remaining / 1000)}s`
      );
      return "retry";
    }
  }

  #markLost(reason) {
    if (this.#lost) return;
    this.#lost = true;
    this.#held = false;
    clearTimeout(this.#timer);
    this.logger.error(
      `[lease] lost the instance lease: ${reason}. Stopping this instance.`
    );
    try {
      this.#onLost?.({ reason });
    } catch (error) {
      this.logger.error(`[lease] onLost handler failed: ${error?.message}`);
    }
  }

  /** 停止续约，并删除自己持有的记录。释放失败只记录：租约会在 TTL 内自行过期。 */
  async release() {
    this.#stopped = true;
    clearTimeout(this.#timer);
    if (!this.#held || this.#lost) return false;
    this.#held = false;
    try {
      const { count } = await this.prisma.instance_leases.deleteMany({
        where: { name: this.name, holderId: this.holderId },
      });
      if (count > 0) this.logger.log("[lease] released the instance lease");
      return count > 0;
    } catch (error) {
      this.logger.warn(
        `[lease] could not release the instance lease (${error?.message}); it expires on its own within ${Math.round(this.ttlMs / 1000)}s`
      );
      return false;
    }
  }
}

module.exports = {
  InstanceLease,
  LeaseHeldError,
  LEASE_EXIT_CODE,
  describeHolder,
};

/**
 * 内存滑动窗口限流器（支持双维度 IP + 身份组合限流，带桶上限防内存膨胀）
 *
 * 单实例部署（Railway）足够用；多实例部署可平滑替换为 Redis 后端。
 */

export interface RateLimitResult {
  allowed: boolean;
  /** 距离允许再次尝试还有多少秒 */
  retryAfterSeconds: number;
}

export interface RateLimiter {
  /** 检查是否已超限（不计数） */
  peek(key: string, now?: number): RateLimitResult;
  /** 记一次命中 */
  hit(key: string, now?: number): void;
  /** 清空计数（成功时调用） */
  reset(key: string): void;
  /** 当前活跃桶数（用于监控与测试） */
  size(): number;
}

/** 桶数量超过此阈值时清理过期条目 */
const PRUNE_THRESHOLD = 1000;
/** 即使在高频攻击下，单个限流器最多保留的桶数，防止内存被随机 Key 撑爆 */
const DEFAULT_MAX_BUCKETS = 10_000;

export function createRateLimiter(
  windowMs: number,
  max: number,
  maxBuckets = DEFAULT_MAX_BUCKETS
): RateLimiter {
  const buckets = new Map<string, number[]>();

  function prune(now: number) {
    for (const [key, hits] of buckets) {
      const kept = hits.filter((t) => now - t < windowMs);
      if (kept.length === 0) {
        buckets.delete(key);
      } else {
        buckets.set(key, kept);
      }
    }
  }

  function evictIfNeeded(now: number) {
    if (buckets.size > PRUNE_THRESHOLD) {
      prune(now);
    }
    while (buckets.size >= maxBuckets) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
  }

  function liveHits(key: string, now: number): number[] {
    const hits = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
    if (hits.length > 0) {
      buckets.set(key, hits);
    } else {
      buckets.delete(key);
    }
    return hits;
  }

  return {
    peek(key: string, now = Date.now()): RateLimitResult {
      if (buckets.size > PRUNE_THRESHOLD) prune(now);
      const hits = liveHits(key, now);
      if (hits.length >= max) {
        const oldest = hits[0];
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((oldest + windowMs - now) / 1000)),
        };
      }
      return { allowed: true, retryAfterSeconds: 0 };
    },

    hit(key: string, now = Date.now()): void {
      if (!buckets.has(key)) {
        evictIfNeeded(now);
      }
      const hits = liveHits(key, now);
      hits.push(now);
      buckets.set(key, hits);
    },

    reset(key: string): void {
      buckets.delete(key);
    },

    size(): number {
      return buckets.size;
    },
  };
}

/**
 * 双维度限流（身份维度 + IP 维度同时生效）：
 * 防止攻击者通过反复注册新 device_token 绕过单维度设备限流。
 * 任一维度超限即拒绝，且不消耗另一维度配额。
 */
export function checkAndHitDualRateLimit(
  identityLimiter: RateLimiter,
  identityKey: string,
  ipLimiter: RateLimiter,
  ipKey: string,
  now = Date.now()
): RateLimitResult {
  const idRes = identityLimiter.peek(identityKey, now);
  if (!idRes.allowed) return idRes;
  const ipRes = ipLimiter.peek(ipKey, now);
  if (!ipRes.allowed) return ipRes;

  identityLimiter.hit(identityKey, now);
  ipLimiter.hit(ipKey, now);
  return { allowed: true, retryAfterSeconds: 0 };
}

/**
 * 取用于限流的客户端 IP。
 *
 * 优先用 req.ip：Express 在 trust proxy=1 下已经按代理语义算好了
 * （取 x-forwarded-for 最右一项 —— 那是最靠近服务器的可信代理写入的，伪造不了）。
 *
 * 兜底时才自己解析 x-forwarded-for，同样取**最右**一项。
 */
export function clientIp(req: { ip?: string; headers: Record<string, unknown> }): string {
  if (req.ip) return req.ip;
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.length > 0) {
    const parts = forwarded.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  return "unknown";
}

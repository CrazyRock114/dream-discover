import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createRateLimiter, clientIp, checkAndHitDualRateLimit } from "./rate-limit.js";

describe("createRateLimiter", () => {
  test("未超限时放行", () => {
    const limiter = createRateLimiter(1000, 3);
    assert.equal(limiter.peek("k").allowed, true);
  });

  test("达到上限后拒绝，并给出剩余秒数", () => {
    const limiter = createRateLimiter(10_000, 2);
    limiter.hit("k");
    limiter.hit("k");
    const result = limiter.peek("k");
    assert.equal(result.allowed, false);
    assert.ok(result.retryAfterSeconds > 0 && result.retryAfterSeconds <= 10);
  });

  test("peek 不计数，hit 才计数", () => {
    const limiter = createRateLimiter(10_000, 1);
    limiter.peek("k");
    limiter.peek("k");
    assert.equal(limiter.peek("k").allowed, true);
    limiter.hit("k");
    assert.equal(limiter.peek("k").allowed, false);
  });

  test("不同 key 互不影响", () => {
    const limiter = createRateLimiter(10_000, 1);
    limiter.hit("a");
    assert.equal(limiter.peek("a").allowed, false);
    assert.equal(limiter.peek("b").allowed, true);
  });

  test("reset 清空计数", () => {
    const limiter = createRateLimiter(10_000, 1);
    limiter.hit("k");
    assert.equal(limiter.peek("k").allowed, false);
    limiter.reset("k");
    assert.equal(limiter.peek("k").allowed, true);
  });

  test("窗口过期后自动恢复", () => {
    const limiter = createRateLimiter(1000, 1);
    const t0 = 1_000_000;
    limiter.hit("k", t0);
    assert.equal(limiter.peek("k", t0).allowed, false);
    assert.equal(limiter.peek("k", t0 + 500).allowed, false);
    assert.equal(limiter.peek("k", t0 + 1500).allowed, true);
  });

  test("滑动窗口只统计窗口内的命中", () => {
    const limiter = createRateLimiter(1000, 2);
    const t0 = 2_000_000;
    limiter.hit("k", t0);
    limiter.hit("k", t0 + 900);
    assert.equal(limiter.peek("k", t0 + 950).allowed, false);
    assert.equal(limiter.peek("k", t0 + 1100).allowed, true);
  });

  test("桶数超过 maxBuckets 时自动淘汰最旧条目，防止内存膨胀", () => {
    const limiter = createRateLimiter(60_000, 5, 5);
    const t0 = 3_000_000;
    for (let i = 0; i < 20; i++) {
      limiter.hit(`key-${i}`, t0 + i);
    }
    assert.ok(limiter.size() <= 5);
  });
});

describe("checkAndHitDualRateLimit（IP + 身份双维防绕过）", () => {
  test("攻击者不断更换 device key 仍会被 IP 维度限流拦截", () => {
    const idLimiter = createRateLimiter(60_000, 10);
    const ipLimiter = createRateLimiter(60_000, 3);
    const t0 = 4_000_000;

    assert.equal(checkAndHitDualRateLimit(idLimiter, "dev-1", ipLimiter, "1.2.3.4", t0).allowed, true);
    assert.equal(checkAndHitDualRateLimit(idLimiter, "dev-2", ipLimiter, "1.2.3.4", t0 + 1).allowed, true);
    assert.equal(checkAndHitDualRateLimit(idLimiter, "dev-3", ipLimiter, "1.2.3.4", t0 + 2).allowed, true);
    // 第 4 次即使换了全新的 dev-4，仍被同 IP 上限挡下
    const blocked = checkAndHitDualRateLimit(idLimiter, "dev-4", ipLimiter, "1.2.3.4", t0 + 3);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSeconds > 0);
    // dev-4 未被误消耗配额
    assert.equal(idLimiter.peek("dev-4", t0 + 3).allowed, true);
  });

  test("同身份切换 IP 仍会被身份维度限流拦截", () => {
    const idLimiter = createRateLimiter(60_000, 2);
    const ipLimiter = createRateLimiter(60_000, 10);
    const t0 = 5_000_000;

    assert.equal(checkAndHitDualRateLimit(idLimiter, "user-1", ipLimiter, "10.0.0.1", t0).allowed, true);
    assert.equal(checkAndHitDualRateLimit(idLimiter, "user-1", ipLimiter, "10.0.0.2", t0 + 1).allowed, true);
    const blocked = checkAndHitDualRateLimit(idLimiter, "user-1", ipLimiter, "10.0.0.3", t0 + 2);
    assert.equal(blocked.allowed, false);
    // 10.0.0.3 未被误消耗配额
    assert.equal(ipLimiter.peek("10.0.0.3", t0 + 2).allowed, true);
  });
});

describe("clientIp", () => {
  test("优先用 Express 算好的 req.ip", () => {
    assert.equal(
      clientIp({ ip: "1.2.3.4", headers: { "x-forwarded-for": "9.9.9.9, 1.2.3.4" } }),
      "1.2.3.4"
    );
  });

  test("兜底解析 x-forwarded-for 时取最右一项", () => {
    assert.equal(
      clientIp({ headers: { "x-forwarded-for": "6.6.6.6, 5.5.5.5" } }),
      "5.5.5.5"
    );
  });

  test("单条 x-forwarded-for 原样返回", () => {
    assert.equal(clientIp({ headers: { "x-forwarded-for": "7.7.7.7" } }), "7.7.7.7");
  });

  test("没有任何线索时返回 unknown", () => {
    assert.equal(clientIp({ headers: {} }), "unknown");
  });
});

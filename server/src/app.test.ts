import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import type { AddressInfo } from "net";
import { createApp } from "./app.js";
import {
  computeStreakDays,
  formatCursor,
  normalizeMood,
  type DbStore,
  type DreamDto,
  type DreamInterpretationDto,
  type DreamOwner,
  type MessageDto,
  type SessionRecord,
  type UserRecord,
} from "./db.js";
import { createRateLimiter } from "./rate-limit.js";
import { timingSafeHexEqual } from "./crypto-utils.js";
import type { InterpreterId } from "./interpreters.js";
import type { LLMMessage } from "./llm-types.js";

// ─── Faithful In-Memory DbStore (mirrors PostgreSQL v2 ownership & transactions) ───

interface StoredDream {
  id: number;
  device_id: string;
  user_id: string | null;
  content: string;
  mood: "good" | "nightmare" | "neutral";
  interpreter: InterpreterId | null;
  interpretation: string | null;
  tags: string[];
  created_at: string;
  updated_at: string;
}

interface StoredAuthCode {
  email: string;
  codeHash: string;
  attempts: number;
  expiresAt: Date;
}

class MemoryDbStore implements DbStore {
  failPing = false;
  failSessionLookup = false;

  devices = new Map<string, { device_id: string; created_at: string }>(); // tokenHash -> device
  users = new Map<string, UserRecord>(); // email -> user
  authCodes = new Map<string, StoredAuthCode>(); // email -> latest code
  sessions = new Map<string, SessionRecord>(); // tokenHash -> session
  dreams = new Map<number, StoredDream>();
  interpretations = new Map<string, DreamInterpretationDto & { dream_id: number }>(); // `${dreamId}:${interp}`
  messages: MessageDto[] = [];

  private nextDreamId = 1;
  private nextMsgId = 1;
  private nextSessionId = 1;
  private clockOffsetMs = 0;

  private nowIso(): string {
    return new Date(Date.now() + this.clockOffsetMs++).toISOString();
  }

  private isOwnedBy(row: StoredDream, owner: DreamOwner): boolean {
    if (owner.userId && row.user_id === owner.userId) return true;
    if (row.user_id === null && owner.deviceId && row.device_id === owner.deviceId) return true;
    return false;
  }

  private toDto(row: StoredDream, includeInterpretations = false): DreamDto {
    const interps = Array.from(this.interpretations.values())
      .filter((i) => i.dream_id === row.id)
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
      .map(({ interpreter, interpretation, mode, updated_at }) => ({
        interpreter,
        interpretation,
        mode,
        updated_at,
      }));

    const interpreters = interps.map((i) => i.interpreter);
    if (row.interpreter && row.interpretation && !interpreters.includes(row.interpreter)) {
      interpreters.unshift(row.interpreter);
    }

    const dto: DreamDto = {
      id: row.id,
      content: row.content,
      mood: row.mood,
      interpreter: row.interpreter,
      interpreters,
      interpretation: row.interpretation,
      tags: [...row.tags],
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
    if (includeInterpretations) {
      dto.interpretations = interps;
    }
    return dto;
  }

  async ping(): Promise<void> {
    if (this.failPing) throw new Error("FATAL: password authentication failed for user postgres");
  }

  async registerDevice(deviceId: string, tokenHash: string) {
    const rec = { device_id: deviceId, created_at: this.nowIso() };
    this.devices.set(tokenHash, rec);
    return rec;
  }

  async findDeviceByTokenHash(tokenHash: string) {
    return this.devices.get(tokenHash) ?? null;
  }

  async findUserByEmail(email: string) {
    return this.users.get(email) ?? null;
  }

  async upsertUser(id: string, email: string) {
    const existing = this.users.get(email);
    if (existing) return existing;
    const rec = { id, email };
    this.users.set(email, rec);
    return rec;
  }

  async findSupabaseAuthUserIdByEmail() {
    return null;
  }

  async replaceAuthCode(email: string, codeHash: string, expiresAt: Date) {
    this.authCodes.set(email, { email, codeHash, attempts: 0, expiresAt });
  }

  async verifyAndConsumeAuthCode(email: string, codeHash: string, maxAttempts = 5) {
    const row = this.authCodes.get(email);
    if (!row || row.expiresAt.getTime() <= Date.now()) {
      return { ok: false as const, reason: "invalid" as const };
    }
    if (row.attempts >= maxAttempts) {
      this.authCodes.delete(email);
      return { ok: false as const, reason: "locked" as const };
    }
    if (!timingSafeHexEqual(row.codeHash, codeHash)) {
      row.attempts++;
      if (row.attempts >= maxAttempts) {
        this.authCodes.delete(email);
        return { ok: false as const, reason: "locked" as const };
      }
      return { ok: false as const, reason: "invalid" as const };
    }
    this.authCodes.delete(email);
    return { ok: true as const };
  }

  async createSession(tokenHash: string, userId: string, email: string, expiresAt: Date) {
    this.sessions.set(tokenHash, {
      id: this.nextSessionId++,
      user_id: userId,
      email,
      expires_at: expiresAt.toISOString(),
      created_at: this.nowIso(),
    });
  }

  async findSessionByTokenHash(tokenHash: string) {
    if (this.failSessionLookup) throw new Error("connection terminated unexpectedly");
    return this.sessions.get(tokenHash) ?? null;
  }

  async deleteSessionByTokenHash(tokenHash: string) {
    this.sessions.delete(tokenHash);
  }

  async migrateDeviceDreams(deviceId: string, userId: string) {
    let count = 0;
    for (const d of this.dreams.values()) {
      if (d.device_id === deviceId && d.user_id === null) {
        d.user_id = userId;
        d.updated_at = this.nowIso();
        count++;
      }
    }
    return count;
  }

  async listDreams(owner: DreamOwner, opts: Parameters<DbStore["listDreams"]>[1]) {
    let list = Array.from(this.dreams.values()).filter((d) => this.isOwnedBy(d, owner));

    if (opts.mood) list = list.filter((d) => d.mood === opts.mood);
    if (opts.tag) list = list.filter((d) => d.tags.includes(opts.tag!));
    if (opts.interpreter) {
      list = list.filter(
        (d) =>
          d.interpreter === opts.interpreter ||
          this.interpretations.has(`${d.id}:${opts.interpreter}`)
      );
    }
    if (opts.q) {
      const needle = opts.q.toLowerCase();
      list = list.filter((d) => {
        if (d.content.toLowerCase().includes(needle)) return true;
        if (d.interpretation?.toLowerCase().includes(needle)) return true;
        for (const interp of this.interpretations.values()) {
          if (interp.dream_id === d.id && interp.interpretation.toLowerCase().includes(needle)) {
            return true;
          }
        }
        return false;
      });
    }

    list.sort((a, b) => {
      const diff = Date.parse(b.created_at) - Date.parse(a.created_at);
      return diff !== 0 ? diff : b.id - a.id;
    });

    if (opts.cursor) {
      const cTs = Date.parse(opts.cursor.createdAt);
      const cId = opts.cursor.id;
      list = list.filter((d) => {
        const dTs = Date.parse(d.created_at);
        return dTs < cTs || (dTs === cTs && d.id < cId);
      });
    }

    const hasMore = list.length > opts.limit;
    const sliced = hasMore ? list.slice(0, opts.limit) : list;
    const items = sliced.map((d) => this.toDto(d, false));
    const last = items[items.length - 1];
    const nextCursor = hasMore && last ? formatCursor(last.created_at, last.id) : null;
    return { items, hasMore, nextCursor };
  }

  async listAllDreamsForExport(owner: DreamOwner) {
    return Array.from(this.dreams.values())
      .filter((d) => this.isOwnedBy(d, owner))
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id)
      .map((d) => this.toDto(d, true));
  }

  async listTagsWithCounts(owner: DreamOwner) {
    const counts = new Map<string, number>();
    for (const d of this.dreams.values()) {
      if (!this.isOwnedBy(d, owner)) continue;
      for (const tag of d.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  async getDreamStats(owner: DreamOwner) {
    const owned = Array.from(this.dreams.values()).filter((d) => this.isOwnedBy(d, owner));
    const now = new Date();
    const moodDist = { good: 0, nightmare: 0, neutral: 0 };
    let thisMonth = 0;

    for (const d of owned) {
      const dt = new Date(d.created_at);
      if (dt.getUTCFullYear() === now.getUTCFullYear() && dt.getUTCMonth() === now.getUTCMonth()) {
        thisMonth++;
      }
      moodDist[normalizeMood(d.mood)]++;
    }

    const topTags = (await this.listTagsWithCounts(owner)).slice(0, 5);
    const ownedIds = new Set(owned.map((d) => d.id));
    const interpreterUsage: Record<string, number> = {};
    for (const interp of this.interpretations.values()) {
      if (ownedIds.has(interp.dream_id)) {
        interpreterUsage[interp.interpreter] = (interpreterUsage[interp.interpreter] ?? 0) + 1;
      }
    }

    return {
      total_dreams: owned.length,
      this_month_dreams: thisMonth,
      streak_days: computeStreakDays(owned.map((d) => d.created_at), now),
      mood_distribution: moodDist,
      top_tags: topTags,
      interpreter_usage: interpreterUsage,
    };
  }

  async createDream(owner: DreamOwner, input: Parameters<DbStore["createDream"]>[1]) {
    const now = this.nowIso();
    const row: StoredDream = {
      id: this.nextDreamId++,
      device_id: owner.deviceId || `user:${owner.userId}`,
      user_id: owner.userId || null,
      content: input.content,
      mood: input.mood,
      interpreter: input.interpreter ?? null,
      interpretation: null,
      tags: Array.from(new Set(input.tags)),
      created_at: now,
      updated_at: now,
    };
    this.dreams.set(row.id, row);
    return this.toDto(row, true);
  }

  async findDreamByContent(owner: DreamOwner, input: Parameters<DbStore["findDreamByContent"]>[1]) {
    const matches = Array.from(this.dreams.values())
      .filter((d) => this.isOwnedBy(d, owner) && d.content === input.content)
      .filter((d) => {
        if (!input.interpreter) return true;
        return d.interpreter === input.interpreter || this.interpretations.has(`${d.id}:${input.interpreter}`);
      })
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at) || b.id - a.id);

    return matches[0] ? this.toDto(matches[0], true) : null;
  }

  async getDreamById(id: number, owner: DreamOwner) {
    const row = this.dreams.get(id);
    if (!row || !this.isOwnedBy(row, owner)) return null;
    return this.toDto(row, true);
  }

  async updateDream(id: number, owner: DreamOwner, patch: Parameters<DbStore["updateDream"]>[2]) {
    const row = this.dreams.get(id);
    if (!row || !this.isOwnedBy(row, owner)) return null;
    if (patch.content !== undefined) row.content = patch.content;
    if (patch.mood !== undefined) row.mood = patch.mood;
    if (patch.interpreter !== undefined) row.interpreter = patch.interpreter;
    if (patch.tags !== undefined) row.tags = Array.from(new Set(patch.tags));
    row.updated_at = this.nowIso();
    return this.toDto(row, true);
  }

  async deleteDream(id: number, owner: DreamOwner) {
    const row = this.dreams.get(id);
    if (!row || !this.isOwnedBy(row, owner)) return false;
    this.dreams.delete(id);
    this.messages = this.messages.filter((m) => m.dream_id !== id);
    for (const key of Array.from(this.interpretations.keys())) {
      if (key.startsWith(`${id}:`)) this.interpretations.delete(key);
    }
    return true;
  }

  async listMessages(dreamId: number, owner: DreamOwner, interpreter?: InterpreterId) {
    const row = this.dreams.get(dreamId);
    if (!row || !this.isOwnedBy(row, owner)) return null;
    return this.messages
      .filter((m) => m.dream_id === dreamId && (!interpreter || m.interpreter === interpreter))
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id - b.id);
  }

  async saveInterpretationResult(
    dreamId: number,
    owner: DreamOwner,
    input: Parameters<DbStore["saveInterpretationResult"]>[2]
  ) {
    const row = this.dreams.get(dreamId);
    if (!row || !this.isOwnedBy(row, owner)) return;

    if (input.regenerate) {
      this.messages = this.messages.filter(
        (m) => !(m.dream_id === dreamId && m.interpreter === input.interpreter)
      );
    }

    const existing = this.messages.some(
      (m) => m.dream_id === dreamId && m.interpreter === input.interpreter
    );
    if (!existing) {
      this.messages.push({
        id: this.nextMsgId++,
        dream_id: dreamId,
        interpreter: input.interpreter,
        role: "user",
        content: input.dreamContent,
        created_at: this.nowIso(),
      });
    }

    this.messages.push({
      id: this.nextMsgId++,
      dream_id: dreamId,
      interpreter: input.interpreter,
      role: "assistant",
      content: input.assistantContent,
      created_at: this.nowIso(),
    });

    const now = this.nowIso();
    this.interpretations.set(`${dreamId}:${input.interpreter}`, {
      dream_id: dreamId,
      interpreter: input.interpreter,
      interpretation: input.assistantContent,
      mode: input.mode,
      updated_at: now,
    });
    row.interpreter = input.interpreter;
    row.interpretation = input.assistantContent;
    row.updated_at = now;
  }

  async saveChatTurn(
    dreamId: number,
    owner: DreamOwner,
    input: Parameters<DbStore["saveChatTurn"]>[2]
  ) {
    const row = this.dreams.get(dreamId);
    if (!row || !this.isOwnedBy(row, owner)) return;
    this.messages.push({
      id: this.nextMsgId++,
      dream_id: dreamId,
      interpreter: input.interpreter,
      role: "user",
      content: input.userContent,
      created_at: this.nowIso(),
    });
    this.messages.push({
      id: this.nextMsgId++,
      dream_id: dreamId,
      interpreter: input.interpreter,
      role: "assistant",
      content: input.assistantContent,
      created_at: this.nowIso(),
    });
    row.updated_at = this.nowIso();
  }
}

// ─── Test Harness ───

function parseSseEvents(raw: string): Array<Record<string, any>> {
  return raw
    .split("\n\n")
    .map((block) => block.trim())
    .filter((block) => block.startsWith("data: "))
    .map((block) => JSON.parse(block.slice(6)));
}

describe("Dream Discover v2 Backend HTTP & Security Integration Suite", () => {
  let store: MemoryDbStore;
  let server: Server;
  let baseUrl: string;
  let sentEmails: Array<{ email: string; code: string }>;
  let shouldFailEmail: boolean;
  let capturedLlmCalls: Array<{ messages: LLMMessage[]; maxTokens?: number; aborted: boolean }>;
  let customLlmHandler:
    | ((messages: LLMMessage[], opts?: { maxTokens?: number; signal?: AbortSignal }) => AsyncGenerator<{ content: string | null }>)
    | null;

  beforeEach(async () => {
    store = new MemoryDbStore();
    sentEmails = [];
    shouldFailEmail = false;
    capturedLlmCalls = [];
    customLlmHandler = null;

    const app = createApp({
      store,
      corsEnv: { nodeEnv: "production", corsOrigins: "https://dreamdiscover.top" },
      sendLoginCode: async (email, code) => {
        if (shouldFailEmail) {
          throw new Error("Resend upstream 503");
        }
        sentEmails.push({ email, code });
      },
      transcribeBuffer: async (buf) => {
        // 调用真实魔数检测验证集成链路
        const { detectAudioFormat } = await import("./asr.js");
        const { AppError } = await import("./errors.js");
        if (!detectAudioFormat(buf)) {
          throw new AppError(400, "不支持的音频文件格式，请上传有效的音频文件");
        }
        return { text: "昨晚梦见星河坠落" };
      },
      streamChat: async function* (messages, opts) {
        const record = { messages, maxTokens: opts?.maxTokens, aborted: false };
        capturedLlmCalls.push(record);
        if (customLlmHandler) {
          for await (const c of customLlmHandler(messages, opts)) {
            if (opts?.signal?.aborted) {
              record.aborted = true;
              break;
            }
            yield c;
          }
          if (opts?.signal?.aborted) record.aborted = true;
          return;
        }
        yield { content: "这是一段" };
        yield { content: "深入的梦境解析。" };
      },
      rateLimiters: {
        llmPerIdentity: createRateLimiter(60_000, 10),
        llmPerIp: createRateLimiter(60_000, 25),
      },
    });

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function registerDevice(): Promise<{ device_id: string; device_token: string }> {
    const res = await fetch(`${baseUrl}/api/v1/devices/register`, { method: "POST" });
    assert.equal(res.status, 201);
    return (await res.json()) as { device_id: string; device_token: string };
  }

  async function loginViaOtp(
    email: string,
    deviceToken?: string
  ): Promise<{ token: string; user: { id: string; email: string }; migrated_count: number }> {
    const sendRes = await fetch(`${baseUrl}/api/v1/auth/send-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    assert.equal(sendRes.status, 200);
    const code = sentEmails[sentEmails.length - 1].code;

    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (deviceToken) headers["x-device-token"] = deviceToken;

    const verifyRes = await fetch(`${baseUrl}/api/v1/auth/verify-code`, {
      method: "POST",
      headers,
      body: JSON.stringify({ email, code }),
    });
    assert.equal(verifyRes.status, 200);
    return (await verifyRes.json()) as any;
  }

  test("健康检查 (/health/live 200 & /health DB 故障返 503 且不泄露内部报错) + 安全响应头 + CORS", async () => {
    const liveRes = await fetch(`${baseUrl}/api/v1/health/live`);
    assert.equal(liveRes.status, 200);
    assert.deepEqual(await liveRes.json(), { status: "ok" });
    assert.equal(liveRes.headers.get("x-powered-by"), null);
    assert.equal(liveRes.headers.get("x-content-type-options"), "nosniff");
    assert.ok(liveRes.headers.get("x-request-id"));

    const okRes = await fetch(`${baseUrl}/api/v1/health`, {
      headers: { Origin: "https://dreamdiscover.top" },
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get("access-control-allow-origin"), "https://dreamdiscover.top");
    assert.deepEqual(await okRes.json(), { status: "ok", db: "connected" });

    // 非白名单 Origin 不放行
    const evilCors = await fetch(`${baseUrl}/api/v1/health`, {
      headers: { Origin: "https://evil.example.com" },
    });
    assert.equal(evilCors.headers.get("access-control-allow-origin"), null);

    // DB 异常必须返 503 且不泄露密码/报错详情
    store.failPing = true;
    const downRes = await fetch(`${baseUrl}/api/v1/health`);
    assert.equal(downRes.status, 503);
    const body = (await downRes.json()) as Record<string, unknown>;
    assert.deepEqual(body, { status: "degraded", db: "disconnected" });
    assert.equal("error" in body, false);
  });

  test("废弃接口返回 410 Gone；/interpreters 返回 4 位解梦师及缓存头", async () => {
    for (const path of ["/api/v1/upload/audio", "/api/v1/asr"]) {
      const res = await fetch(`${baseUrl}${path}`, { method: "POST" });
      assert.equal(res.status, 410);
      const body = (await res.json()) as any;
      assert.ok(body.error.includes("/api/v1/asr/transcribe"));
    }

    const interpRes = await fetch(`${baseUrl}/api/v1/interpreters`);
    assert.equal(interpRes.status, 200);
    assert.equal(interpRes.headers.get("cache-control"), "public, max-age=3600");
    const { data } = (await interpRes.json()) as any;
    assert.equal(data.length, 4);
    assert.deepEqual(
      data.map((i: any) => i.id),
      ["freud", "zhougong", "jung", "linxi"]
    );
  });

  test("optionalAuth DB 异常不崩溃且脱敏返 500；过期/无效 Bearer 严格返 401 SESSION_EXPIRED；无效设备令牌返 401 INVALID_DEVICE_TOKEN", async () => {
    // 无凭据访问受保护接口 → 401 INVALID_DEVICE_TOKEN（即使带 ?device_id= 也不认！）
    const noAuth = await fetch(`${baseUrl}/api/v1/dreams?device_id=forged-id`);
    assert.equal(noAuth.status, 401);
    assert.equal(((await noAuth.json()) as any).code, "INVALID_DEVICE_TOKEN");

    // 伪造未注册的 x-device-token → 401 INVALID_DEVICE_TOKEN
    const badDev = await fetch(`${baseUrl}/api/v1/dreams`, {
      headers: { "x-device-token": "not-registered-token" },
    });
    assert.equal(badDev.status, 401);
    assert.equal(((await badDev.json()) as any).code, "INVALID_DEVICE_TOKEN");

    // 带无效/过期 Bearer Token 绝不静默降级为匿名，即使同时携带合法 x-device-token 也必须 401 SESSION_EXPIRED
    const dev = await registerDevice();
    const expiredRes = await fetch(`${baseUrl}/api/v1/dreams`, {
      headers: {
        Authorization: "Bearer invalid-or-expired-token",
        "x-device-token": dev.device_token,
      },
    });
    assert.equal(expiredRes.status, 401);
    assert.equal(((await expiredRes.json()) as any).code, "SESSION_EXPIRED");

    // DB 在 optionalAuth 阶段抛错 → Express 4 不崩溃，返回脱敏 500 + request_id
    store.failSessionLookup = true;
    const dbErrRes = await fetch(`${baseUrl}/api/v1/dreams`, {
      headers: { Authorization: "Bearer some-token" },
    });
    assert.equal(dbErrRes.status, 500);
    const errBody = (await dbErrRes.json()) as any;
    assert.equal(errBody.error, "服务器内部错误，请稍后重试");
    assert.ok(errBody.request_id);
    assert.ok(!JSON.stringify(errBody).includes("connection terminated"));
  });

  test("核心越权修复证明：已绑定账号的梦境无法被原匿名 device_token 越权访问、修改或删除，且防设备数据劫持", async () => {
    // 1. Alice 在匿名设备 A 创建梦境
    const devA = await registerDevice();
    const createRes = await fetch(`${baseUrl}/api/v1/dreams`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-token": devA.device_token },
      body: JSON.stringify({ content: "Alice 的私密梦境", mood: "bad", tags: ["星河", "秘密"] }),
    });
    assert.equal(createRes.status, 201);
    const { data: dream } = (await createRes.json()) as any;
    assert.equal(dream.mood, "nightmare", "历史 bad 应归一化为 nightmare");
    assert.equal(dream.device_id, undefined, "响应中严禁暴露 device_id");

    // 2. 攻击者 B 持不同设备无法访问该匿名梦境
    const devB = await registerDevice();
    const stolenReadAnon = await fetch(`${baseUrl}/api/v1/dreams/${dream.id}`, {
      headers: { "x-device-token": devB.device_token },
    });
    assert.equal(stolenReadAnon.status, 404);

    // 3. Alice 登录并原子迁移设备 A 的匿名梦境
    const aliceLogin = await loginViaOtp("  Alice@Example.COM  ", devA.device_token);
    assert.equal(aliceLogin.user.email, "alice@example.com");
    assert.equal(aliceLogin.migrated_count, 1);

    // 4. 【关键验证】现在即使攻击者拿到了旧设备 A 的合法 x-device-token（未登录），也完全无法访问已绑定 Alice 账号的梦境！
    for (const [method, path, body] of [
      ["GET", `/api/v1/dreams/${dream.id}`, undefined],
      ["PATCH", `/api/v1/dreams/${dream.id}`, { mood: "good" }],
      ["DELETE", `/api/v1/dreams/${dream.id}`, undefined],
      ["GET", `/api/v1/dreams/${dream.id}/messages`, undefined],
      ["POST", `/api/v1/dreams/${dream.id}/interpret`, { interpreter: "freud" }],
      ["POST", `/api/v1/dreams/${dream.id}/chat`, { interpreter: "freud", message: "套取内容" }],
    ] as const) {
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          "Content-Type": "application/json",
          "x-device-token": devA.device_token,
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      assert.equal(res.status, 404, `旧 device_token 访问已绑定账号的 ${method} ${path} 必须返回 404`);
    }

    // 5. 另一登录用户 Bob 即使拿到旧设备 A 的 x-device-token 也无法访问 Alice 的梦境
    const bobLogin = await loginViaOtp("bob@example.com");
    const bobSteal = await fetch(`${baseUrl}/api/v1/dreams/${dream.id}`, {
      headers: {
        Authorization: `Bearer ${bobLogin.token}`,
        "x-device-token": devA.device_token,
      },
    });
    assert.equal(bobSteal.status, 404);

    // 6. Bob 尝试用伪造 x-device-token 调用 migrate-device-data 劫持数据 → 401 INVALID_DEVICE_TOKEN
    const hijackRes = await fetch(`${baseUrl}/api/v1/migrate-device-data`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${bobLogin.token}`,
        "x-device-token": "forged-victim-id",
      },
      body: JSON.stringify({ device_id: devA.device_id }),
    });
    assert.equal(hijackRes.status, 401);
    assert.equal(((await hijackRes.json()) as any).code, "INVALID_DEVICE_TOKEN");

    // 7. Alice 本人正常访问与登出吊销会话
    const meRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${aliceLogin.token}` },
    });
    assert.equal(meRes.status, 200);
    assert.equal(((await meRes.json()) as any).user.email, "alice@example.com");

    const logoutRes = await fetch(`${baseUrl}/api/v1/auth/logout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${aliceLogin.token}` },
    });
    assert.equal(logoutRes.status, 200);

    // 登出后原 Token 立即失效
    const afterLogout = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${aliceLogin.token}` },
    });
    assert.equal(afterLogout.status, 401);
    assert.equal(((await afterLogout.json()) as any).code, "SESSION_EXPIRED");
  });

  test("OTP 安全流：发信失败不锁冷却、发新码作废旧码、单次消费防重放、连续 5 次输错锁定", async () => {
    // 发信失败不消耗 60s 冷却
    shouldFailEmail = true;
    const failRes = await fetch(`${baseUrl}/api/v1/auth/send-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "otp@example.com" }),
    });
    assert.equal(failRes.status, 500);

    // 恢复后立即重发成功（未被上次失败误锁）
    shouldFailEmail = false;
    const okSend = await fetch(`${baseUrl}/api/v1/auth/send-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "OTP@Example.com" }),
    });
    assert.equal(okSend.status, 200);
    assert.deepEqual(await okSend.json(), { success: true, expires_in: 600, cooldown: 60 });

    // 60s 内再次发送同邮箱（即使大小写/空格不同）被 429 拦截
    const tooSoon = await fetch(`${baseUrl}/api/v1/auth/send-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: " otp@example.com " }),
    });
    assert.equal(tooSoon.status, 429);

    const validCode = sentEmails[0].code;
    // 验证成功后再次重放同一验证码被拒
    const v1 = await fetch(`${baseUrl}/api/v1/auth/verify-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "otp@example.com", code: validCode }),
    });
    assert.equal(v1.status, 200);

    const replay = await fetch(`${baseUrl}/api/v1/auth/verify-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "otp@example.com", code: validCode }),
    });
    assert.equal(replay.status, 400);

    // 另一邮箱连续输错 5 次锁定 429
    const send2 = await fetch(`${baseUrl}/api/v1/auth/send-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "brute@example.com" }),
    });
    assert.equal(send2.status, 200);

    for (let i = 0; i < 4; i++) {
      const r = await fetch(`${baseUrl}/api/v1/auth/verify-code`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "brute@example.com", code: "000000" }),
      });
      assert.equal(r.status, 400);
    }
    const fifth = await fetch(`${baseUrl}/api/v1/auth/verify-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "brute@example.com", code: "000000" }),
    });
    assert.equal(fifth.status, 429);
  });

  test("1 梦多解梦师会话隔离、SSE 格式、regenerate、历史窗口截断与客户端断连中止", async () => {
    const dev = await registerDevice();
    const createRes = await fetch(`${baseUrl}/api/v1/dreams`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-token": dev.device_token },
      body: JSON.stringify({ content: "梦见自己站在深蓝色海洋上行走", mood: "neutral", tags: ["海洋"] }),
    });
    const { data: dream } = (await createRes.json()) as any;

    // 1. 弗洛伊德解读（concise）
    const freudRes = await fetch(`${baseUrl}/api/v1/dreams/${dream.id}/interpret`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-token": dev.device_token },
      body: JSON.stringify({ interpreter: "freud", mode: "concise" }),
    });
    assert.equal(freudRes.status, 200);
    assert.equal(freudRes.headers.get("x-accel-buffering"), "no");
    const freudEvents = parseSseEvents(await freudRes.text());
    assert.equal(freudEvents[0].type, "chunk");
    assert.equal(freudEvents[freudEvents.length - 1].type, "done");
    assert.equal(freudEvents[freudEvents.length - 1].interpreter, "freud");
    assert.ok(Array.isArray(freudEvents[freudEvents.length - 1].suggested_questions));
    assert.equal(capturedLlmCalls[0].maxTokens, 900);

    // 2. 同一梦境换荣格解读（detailed）
    const jungRes = await fetch(`${baseUrl}/api/v1/dreams/${dream.id}/interpret`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-token": dev.device_token },
      body: JSON.stringify({ interpreter: "jung", mode: "detailed" }),
    });
    assert.equal(jungRes.status, 200);
    assert.equal(capturedLlmCalls[1].maxTokens, 2200);

    // 3. 详情返回全部 2 位解梦师解读，且各自消息列表完全隔离
    const detailRes = await fetch(`${baseUrl}/api/v1/dreams/${dream.id}`, {
      headers: { "x-device-token": dev.device_token },
    });
    const { data: detail } = (await detailRes.json()) as any;
    assert.equal(detail.interpretations.length, 2);
    assert.deepEqual(new Set(detail.interpreters), new Set(["freud", "jung"]));

    // 在荣格下追问 1 轮
    const chatRes = await fetch(`${baseUrl}/api/v1/dreams/${dream.id}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-token": dev.device_token },
      body: JSON.stringify({ interpreter: "jung", message: "深蓝色的海像我的阴影吗？", mode: "detailed" }),
    });
    assert.equal(chatRes.status, 200);
    await chatRes.text();

    const freudMsgs = ((await (await fetch(`${baseUrl}/api/v1/dreams/${dream.id}/messages?interpreter=freud`, {
      headers: { "x-device-token": dev.device_token },
    })).json()) as any).data;
    const jungMsgs = ((await (await fetch(`${baseUrl}/api/v1/dreams/${dream.id}/messages?interpreter=jung`, {
      headers: { "x-device-token": dev.device_token },
    })).json()) as any).data;

    assert.equal(freudMsgs.length, 2); // user + assistant
    assert.equal(jungMsgs.length, 4); // initial user + assistant + followup user + assistant
    assert.ok(jungMsgs.every((m: any) => m.interpreter === "jung"));

    // 4. regenerate 荣格会话仅清空荣格消息，不影响弗洛伊德
    const regenRes = await fetch(`${baseUrl}/api/v1/dreams/${dream.id}/interpret`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-token": dev.device_token },
      body: JSON.stringify({ interpreter: "jung", regenerate: true }),
    });
    assert.equal(regenRes.status, 200);
    await regenRes.text();

    const jungMsgsAfter = ((await (await fetch(`${baseUrl}/api/v1/dreams/${dream.id}/messages?interpreter=jung`, {
      headers: { "x-device-token": dev.device_token },
    })).json()) as any).data;
    const freudMsgsAfter = ((await (await fetch(`${baseUrl}/api/v1/dreams/${dream.id}/messages?interpreter=freud`, {
      headers: { "x-device-token": dev.device_token },
    })).json()) as any).data;
    assert.equal(jungMsgsAfter.length, 2);
    assert.equal(freudMsgsAfter.length, 2);

    // 5. 客户端中途断开连接 → 触发上游 AbortSignal 且不写入半残消息
    customLlmHandler = async function* (_msgs, opts) {
      yield { content: "一半的内容" };
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 5000);
        opts?.signal?.addEventListener("abort", () => {
          clearTimeout(t);
          resolve();
        });
      });
      yield { content: "不应送达" };
    };

    const abortCtrl = new AbortController();
    const abortPromise = fetch(`${baseUrl}/api/v1/dreams/${dream.id}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-token": dev.device_token },
      body: JSON.stringify({ interpreter: "linxi", message: "我中途要断开" }),
      signal: abortCtrl.signal,
    })
      .then(async (r) => {
        const reader = r.body!.getReader();
        await reader.read(); // 读到首包后立即中断
        abortCtrl.abort();
      })
      .catch(() => {});

    await abortPromise;
    await new Promise((r) => setTimeout(r, 80));

    const lastCall = capturedLlmCalls[capturedLlmCalls.length - 1];
    assert.equal(lastCall.aborted, true, "客户端断开后必须中止上游 LLM 流");
    const linxiMsgs = ((await (await fetch(`${baseUrl}/api/v1/dreams/${dream.id}/messages?interpreter=linxi`, {
      headers: { "x-device-token": dev.device_token },
    })).json()) as any).data;
    assert.equal(linxiMsgs.length, 0, "中途断连的回复不应写入孤立或半残消息");
  });

  test("搜索 q、复合游标分页、标签计数、统计面板、JSON/Markdown 导出与 POST /dreams/find", async () => {
    const dev = await registerDevice();
    const headers = { "Content-Type": "application/json", "x-device-token": dev.device_token };

    const d1 = ((await (await fetch(`${baseUrl}/api/v1/dreams`, {
      method: "POST",
      headers,
      body: JSON.stringify({ content: "梦见极光森林", mood: "good", tags: ["自然", "治愈"] }),
    })).json()) as any).data;

    const d2 = ((await (await fetch(`${baseUrl}/api/v1/dreams`, {
      method: "POST",
      headers,
      body: JSON.stringify({ content: "梦见迷宫考试", mood: "nightmare", tags: ["焦虑", "自然"] }),
    })).json()) as any).data;

    await (await fetch(`${baseUrl}/api/v1/dreams/${d1.id}/interpret`, {
      method: "POST",
      headers,
      body: JSON.stringify({ interpreter: "linxi" }),
    })).text();

    // 复合分页 limit=1
    const page1 = (await (await fetch(`${baseUrl}/api/v1/dreams?limit=1`, { headers })).json()) as any;
    assert.equal(page1.data.length, 1);
    assert.equal(page1.has_more, true);
    assert.ok(page1.next_cursor);

    const page2 = (await (
      await fetch(`${baseUrl}/api/v1/dreams?limit=1&cursor=${encodeURIComponent(page1.next_cursor)}`, { headers })
    ).json()) as any;
    assert.equal(page2.data.length, 1);
    assert.equal(page2.has_more, false);
    assert.notEqual(page1.data[0].id, page2.data[0].id);

    // 搜索 q 同时匹配原文与解读文本
    const searchByInterp = (await (
      await fetch(`${baseUrl}/api/v1/dreams?q=${encodeURIComponent("深入的梦境解析")}`, { headers })
    ).json()) as any;
    assert.equal(searchByInterp.data.length, 1);
    assert.equal(searchByInterp.data[0].id, d1.id);

    // POST /dreams/find（不再走 URL Query）
    const findRes = (await (
      await fetch(`${baseUrl}/api/v1/dreams/find`, {
        method: "POST",
        headers,
        body: JSON.stringify({ content: "梦见极光森林", interpreter: "linxi" }),
      })
    ).json()) as any;
    assert.equal(findRes.data.id, d1.id);

    // PATCH 更新内容与标签
    const patchRes = (await (
      await fetch(`${baseUrl}/api/v1/dreams/${d2.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ content: "梦见迷宫考试（补充）", tags: ["自然"] }),
      })
    ).json()) as any;
    assert.equal(patchRes.data.content, "梦见迷宫考试（补充）");
    assert.deepEqual(patchRes.data.tags, ["自然"]);

    // GET /dreams/tags
    const tagsRes = (await (await fetch(`${baseUrl}/api/v1/dreams/tags`, { headers })).json()) as any;
    assert.equal(tagsRes.data[0].tag, "自然");
    assert.equal(tagsRes.data[0].count, 2);

    // GET /dreams/stats
    const statsRes = (await (await fetch(`${baseUrl}/api/v1/dreams/stats`, { headers })).json()) as any;
    assert.equal(statsRes.data.total_dreams, 2);
    assert.equal(statsRes.data.mood_distribution.good, 1);
    assert.equal(statsRes.data.mood_distribution.nightmare, 1);
    assert.equal(statsRes.data.streak_days, 1);
    assert.equal(statsRes.data.interpreter_usage.linxi, 1);

    // Export JSON & Markdown（不含 device_id）
    const exportJson = (await (await fetch(`${baseUrl}/api/v1/dreams/export?format=json`, { headers })).json()) as any;
    assert.equal(exportJson.total, 2);
    assert.ok(!JSON.stringify(exportJson).includes("device_id"));

    const exportMdRes = await fetch(`${baseUrl}/api/v1/dreams/export?format=markdown`, { headers });
    assert.ok(exportMdRes.headers.get("content-type")?.includes("text/markdown"));
    const mdText = await exportMdRes.text();
    assert.ok(mdText.includes("# 梦境录导出"));
    assert.ok(mdText.includes("林汐的解读"));

    // DELETE 成功返 200，再次删除返 404
    const del1 = await fetch(`${baseUrl}/api/v1/dreams/${d2.id}`, { method: "DELETE", headers });
    assert.equal(del1.status, 200);
    const del2 = await fetch(`${baseUrl}/api/v1/dreams/${d2.id}`, { method: "DELETE", headers });
    assert.equal(del2.status, 404);
  });

  test("ASR /asr/transcribe 校验身份、multipart audio 字段与音频魔数，拒绝伪造文本", async () => {
    const dev = await registerDevice();

    // 伪造音频被拒 400
    const badForm = new FormData();
    badForm.append("audio", new Blob(["<script>alert(1)</script>"], { type: "audio/mpeg" }), "evil.mp3");
    const badRes = await fetch(`${baseUrl}/api/v1/asr/transcribe`, {
      method: "POST",
      headers: { "x-device-token": dev.device_token },
      body: badForm,
    });
    assert.equal(badRes.status, 400);

    // 合法 WAV 魔数通过
    const wavBytes = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20,
    ]);
    const okForm = new FormData();
    okForm.append("audio", new Blob([wavBytes], { type: "audio/wav" }), "dream.wav");
    const okRes = await fetch(`${baseUrl}/api/v1/asr/transcribe`, {
      method: "POST",
      headers: { "x-device-token": dev.device_token },
      body: okForm,
    });
    assert.equal(okRes.status, 200);
    assert.deepEqual(await okRes.json(), { text: "昨晚梦见星河坠落" });
  });

  test("输入校验：超大 JSON 返 413、超长梦境/非法 ID/超限标签返 400", async () => {
    const dev = await registerDevice();
    const headers = { "Content-Type": "application/json", "x-device-token": dev.device_token };

    // >256KB body → 413
    const hugeRes = await fetch(`${baseUrl}/api/v1/dreams`, {
      method: "POST",
      headers,
      body: JSON.stringify({ content: "a".repeat(300 * 1024) }),
    });
    assert.equal(hugeRes.status, 413);

    // >5000 字 → 400
    const longDream = await fetch(`${baseUrl}/api/v1/dreams`, {
      method: "POST",
      headers,
      body: JSON.stringify({ content: "梦".repeat(5001) }),
    });
    assert.equal(longDream.status, 400);

    // >5 标签 → 400
    const tooManyTags = await fetch(`${baseUrl}/api/v1/dreams`, {
      method: "POST",
      headers,
      body: JSON.stringify({ content: "合法梦境", tags: ["1", "2", "3", "4", "5", "6"] }),
    });
    assert.equal(tooManyTags.status, 400);

    // 非法路径 ID → 400
    const badId = await fetch(`${baseUrl}/api/v1/dreams/abc`, { headers });
    assert.equal(badId.status, 400);
  });

  test("PATCH /dreams/:id 传 mood: null 时防御性兼容返回 200 并落库为 neutral", async () => {
    const dev = await registerDevice();
    const headers = { "Content-Type": "application/json", "x-device-token": dev.device_token };
    const { data: created } = (await (
      await fetch(`${baseUrl}/api/v1/dreams`, {
        method: "POST",
        headers,
        body: JSON.stringify({ content: "原本是一场好梦", mood: "good" }),
      })
    ).json()) as any;
    assert.equal(created.mood, "good");

    const patchRes = await fetch(`${baseUrl}/api/v1/dreams/${created.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ mood: null }),
    });
    assert.equal(patchRes.status, 200);
    const { data: patched } = (await patchRes.json()) as any;
    assert.equal(patched.mood, "neutral");

    const { data: fetched } = (await (
      await fetch(`${baseUrl}/api/v1/dreams/${created.id}`, { headers })
    ).json()) as any;
    assert.equal(fetched.mood, "neutral");
  });

  test("双维度 LLM 限流 HTTP 验证（更换新 device_token 无法绕过同 IP 上限）与多轮聊天 16 条历史窗口截断", async () => {
    // 1. 验证 16 条历史滑动窗口截断
    const dev = await registerDevice();
    const headers = { "Content-Type": "application/json", "x-device-token": dev.device_token };
    const { data: dream } = (await (
      await fetch(`${baseUrl}/api/v1/dreams`, {
        method: "POST",
        headers,
        body: JSON.stringify({ content: "测试长对话历史窗口截断" }),
      })
    ).json()) as any;

    // 预填充 22 条历史消息（远超 16 条窗口）
    for (let i = 0; i < 11; i++) {
      await store.saveChatTurn(dream.id, { deviceId: dev.device_id }, {
        interpreter: "freud",
        userContent: `第 ${i + 1} 轮追问`,
        assistantContent: `第 ${i + 1} 轮回复`,
      });
    }

    const chatRes = await fetch(`${baseUrl}/api/v1/dreams/${dream.id}/chat`, {
      method: "POST",
      headers,
      body: JSON.stringify({ interpreter: "freud", message: "最新一轮问题" }),
    });
    assert.equal(chatRes.status, 200);
    await chatRes.text();

    const sentToLlm = capturedLlmCalls[capturedLlmCalls.length - 1].messages;
    // system (1) + initial dream (1) + trailing window (16) + current message (1) = 19
    assert.equal(sentToLlm.length, 19);
    assert.ok(sentToLlm[0].role === "system" && sentToLlm[0].content.includes("多轮追问"));
    assert.ok(sentToLlm[1].content.includes("<user_dream>"));
    assert.ok(sentToLlm[sentToLlm.length - 1].content.includes("<user_message>"));

    // 2. 启动独立小阈值实例验证更换 device_token 仍受 IP 限流拦截
    const smallApp = createApp({
      store,
      streamChat: async function* () {
        yield { content: "ok" };
      },
      rateLimiters: {
        llmPerIdentity: createRateLimiter(60_000, 10),
        llmPerIp: createRateLimiter(60_000, 2),
      },
    });
    let smallServer!: Server;
    await new Promise<void>((resolve) => {
      smallServer = smallApp.listen(0, "127.0.0.1", () => resolve());
    });
    const smallUrl = `http://127.0.0.1:${(smallServer.address() as AddressInfo).port}`;
    try {
      for (let i = 0; i < 2; i++) {
        const freshDev = (await (await fetch(`${smallUrl}/api/v1/devices/register`, { method: "POST" })).json()) as any;
        const created = ((await (
          await fetch(`${smallUrl}/api/v1/dreams`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-device-token": freshDev.device_token },
            body: JSON.stringify({ content: `梦境 ${i}` }),
          })
        ).json()) as any).data;
        const r = await fetch(`${smallUrl}/api/v1/dreams/${created.id}/interpret`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-device-token": freshDev.device_token },
          body: JSON.stringify({ interpreter: "freud" }),
        });
        assert.equal(r.status, 200);
        await r.text();
      }
      // 第 3 次换全新 device_token 仍被 IP 限流 429 挡下
      const thirdDev = (await (await fetch(`${smallUrl}/api/v1/devices/register`, { method: "POST" })).json()) as any;
      const thirdDream = ((await (
        await fetch(`${smallUrl}/api/v1/dreams`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-device-token": thirdDev.device_token },
          body: JSON.stringify({ content: "第 3 次尝试绕过" }),
        })
      ).json()) as any).data;
      const blocked = await fetch(`${smallUrl}/api/v1/dreams/${thirdDream.id}/interpret`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-device-token": thirdDev.device_token },
        body: JSON.stringify({ interpreter: "freud" }),
      });
      assert.equal(blocked.status, 429);
    } finally {
      smallServer.closeAllConnections();
      await new Promise<void>((resolve) => smallServer.close(() => resolve()));
    }
  });
});

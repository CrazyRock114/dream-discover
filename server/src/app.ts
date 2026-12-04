import crypto from "crypto";
import express, { type Request, type Response, type NextFunction, type Express } from "express";
import cors from "cors";
import helmet from "helmet";
import multer from "multer";
import { z } from "zod";
import {
  INTERPRETERS,
  INTERPRETER_IDS,
  getInterpreterMeta,
  buildSystemPrompt,
  buildInitialUserMessage,
  buildFollowUpUserMessage,
  type InterpreterId,
} from "./interpreters.js";
import {
  postgresStore,
  parseCursor,
  type DbStore,
  type DreamDto,
  type DreamOwner,
  type UserRecord,
} from "./db.js";
import { createAuthMiddlewares, extractDeviceTokenHeader } from "./auth-middleware.js";
import {
  createRateLimiter,
  clientIp,
  checkAndHitDualRateLimit,
  type RateLimiter,
} from "./rate-limit.js";
import { streamChat as defaultStreamChat, type StreamChatFn } from "./llm.js";
import { sendLoginCode as defaultSendLoginCode, type SendLoginCodeFn } from "./email.js";
import { transcribeBuffer as defaultTranscribeBuffer, type TranscribeBufferFn } from "./asr.js";
import { getSupabaseAdmin, isSupabaseConfigured } from "./supabase.js";
import { AppError, asyncHandler } from "./errors.js";
import {
  generateOtpCode,
  generateRandomToken,
  hashAuthCode,
  normalizeEmail,
  sha256Hex,
} from "./crypto-utils.js";
import type { LLMMessage } from "./llm-types.js";

// ─── Constants ───

const OTP_TTL_SECONDS = 600;
const OTP_COOLDOWN_SECONDS = 60;
const OTP_MAX_ATTEMPTS = 5;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_AUDIO_FILE_BYTES = 15 * 1024 * 1024;
const MAX_CHAT_HISTORY_MESSAGES = 16;

// ─── Validation Schemas ───

const interpreterIdSchema = z.enum(INTERPRETER_IDS, {
  error: "请选择有效的解梦师：freud、zhougong、jung 或 linxi",
});

const moodInputSchema = z
  .enum(["good", "nightmare", "neutral", "bad"], {
    error: "mood 只能是 good、nightmare 或 neutral",
  })
  .transform((v) => (v === "bad" ? "nightmare" : v));

const modeInputSchema = z
  .enum(["detailed", "concise", "verbose"], {
    error: "mode 只能是 detailed 或 concise",
  })
  .transform((v) => (v === "verbose" ? "detailed" : v));

const tagsArraySchema = z
  .array(
    z
      .string({ error: "标签必须是字符串" })
      .trim()
      .min(1, "标签不能为空")
      .max(30, "单个标签最多 30 字")
  )
  .max(5, "最多添加 5 个标签")
  .transform((arr) => Array.from(new Set(arr)));

const emailSchema = z
  .string({ error: "请输入有效的邮箱地址" })
  .trim()
  .toLowerCase()
  .max(255, "邮箱地址过长")
  .email("请输入有效的邮箱地址");

const sendCodeBodySchema = z.object({
  email: emailSchema,
});

const verifyCodeBodySchema = z.object({
  email: emailSchema,
  code: z
    .string({ error: "请输入 6 位数字验证码" })
    .trim()
    .regex(/^\d{6}$/, "验证码必须是 6 位数字"),
});

const createDreamBodySchema = z.object({
  content: z
    .string({ error: "梦境内容不能为空" })
    .trim()
    .min(1, "梦境内容不能为空")
    .max(5000, "梦境内容最多 5000 字"),
  mood: moodInputSchema
    .nullable()
    .optional()
    .transform((v) => v ?? ("neutral" as const)),
  tags: tagsArraySchema.optional().default([]),
  interpreter: interpreterIdSchema.nullable().optional(),
});

const findDreamBodySchema = z.object({
  content: z
    .string({ error: "梦境内容不能为空" })
    .trim()
    .min(1, "梦境内容不能为空")
    .max(5000, "梦境内容最多 5000 字"),
  interpreter: interpreterIdSchema.optional(),
});

const patchDreamBodySchema = z
  .object({
    content: z
      .string()
      .trim()
      .min(1, "梦境内容不能为空")
      .max(5000, "梦境内容最多 5000 字")
      .optional(),
    mood: moodInputSchema
      .nullable()
      .optional()
      .transform((v) => (v === null ? ("neutral" as const) : v)),
    tags: tagsArraySchema.optional(),
    interpreter: interpreterIdSchema.nullable().optional(),
  })
  .refine(
    (obj) =>
      obj.content !== undefined ||
      obj.mood !== undefined ||
      obj.tags !== undefined ||
      obj.interpreter !== undefined,
    { message: "请至少提供一个可更新字段" }
  );

const interpretBodySchema = z.object({
  interpreter: interpreterIdSchema,
  mode: modeInputSchema.optional().default("detailed"),
  regenerate: z.boolean().optional().default(false),
});

const chatBodySchema = z.object({
  interpreter: interpreterIdSchema,
  message: z
    .string({ error: "消息不能为空" })
    .trim()
    .min(1, "消息不能为空")
    .max(2000, "单条追问最多 2000 字"),
  mode: modeInputSchema.optional().default("detailed"),
});

const listDreamsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  cursor: z.string().trim().min(1).max(100).optional(),
  mood: moodInputSchema.optional(),
  tag: z.string().trim().min(1).max(30).optional(),
  q: z.string().trim().min(1).max(200).optional(),
  interpreter: interpreterIdSchema.optional(),
});

const listMessagesQuerySchema = z.object({
  interpreter: interpreterIdSchema.optional(),
});

const exportQuerySchema = z.object({
  format: z.enum(["json", "markdown"]).optional().default("json"),
});

// ─── CORS Policy Helper ───

export function isOriginAllowed(
  origin: string | undefined,
  env: { nodeEnv?: string; corsOrigins?: string } = {}
): boolean {
  // Native mobile apps, curl, health checks send no Origin header
  if (!origin) return true;

  const nodeEnv = env.nodeEnv ?? process.env.NODE_ENV ?? "development";
  const configuredRaw = env.corsOrigins ?? process.env.CORS_ORIGINS ?? "";
  const explicitList = configuredRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (explicitList.includes(origin)) {
    return true;
  }

  if (nodeEnv !== "production") {
    if (
      /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(origin) ||
      /^https?:\/\/(192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)(:\d+)?$/i.test(origin)
    ) {
      return true;
    }
  }

  if (explicitList.length === 0) {
    // Production safe default when CORS_ORIGINS is not explicitly configured
    if (
      /^https:\/\/([a-z0-9-]+\.)*dreamdiscover\.top$/i.test(origin) ||
      /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin)
    ) {
      return true;
    }
  }

  return false;
}

// ─── Helpers ───

function parseDreamIdParam(raw: unknown): number {
  const str = typeof raw === "string" ? raw : "";
  if (!/^\d+$/.test(str)) {
    throw new AppError(400, "无效的梦境 ID");
  }
  const id = Number(str);
  if (!Number.isSafeInteger(id) || id <= 0 || id > 2_147_483_647) {
    throw new AppError(400, "无效的梦境 ID");
  }
  return id;
}

function getOwner(req: Request): DreamOwner {
  return {
    userId: req.userId ?? null,
    deviceId: req.deviceId ?? null,
  };
}

function getIdentityKey(req: Request): string {
  if (req.userId) return `u:${req.userId}`;
  if (req.deviceId) return `d:${req.deviceId}`;
  return `ip:${clientIp(req)}`;
}

async function resolveOrCreateUser(store: DbStore, email: string): Promise<UserRecord> {
  const normalized = normalizeEmail(email);

  // 1. 优先查本地映射表 dreamdis_users（O(1) 索引查询，无 50 人分页悬崖）
  const local = await store.findUserByEmail(normalized);
  if (local) return local;

  // 2. 若配置了 Supabase Auth，尝试复用已有 auth.users 或创建新用户
  if (isSupabaseConfigured()) {
    const existingSupabaseId = await store.findSupabaseAuthUserIdByEmail(normalized);
    if (existingSupabaseId) {
      return store.upsertUser(existingSupabaseId, normalized);
    }

    const admin = getSupabaseAdmin();
    if (admin) {
      const { data, error } = await admin.auth.admin.createUser({
        email: normalized,
        email_confirm: true,
      });
      if (!error && data.user?.id) {
        return store.upsertUser(data.user.id, normalized);
      }

      // 极端兼容：仅当 auth.users 表不可直查且账号已存在于 Supabase 时分页定位一次并回填本地表
      const msg = (error?.message || "").toLowerCase();
      if (msg.includes("already") || msg.includes("exists") || msg.includes("registered")) {
        for (let page = 1; page <= 50; page++) {
          const { data: listData, error: listErr } = await admin.auth.admin.listUsers({
            page,
            perPage: 200,
          });
          if (listErr) break;
          const found = listData.users.find(
            (u) => (u.email || "").trim().toLowerCase() === normalized
          );
          if (found?.id) {
            return store.upsertUser(found.id, normalized);
          }
          if (listData.users.length < 200) break;
        }
      }

      console.error("[auth] Supabase createUser failed:", error?.message);
      throw new AppError(502, "账号服务暂时不可用，请稍后重试");
    }
  }

  // 3. 纯 Postgres 无 Supabase 配置时直接本地签发 UUID 用户
  const newUserId = crypto.randomUUID();
  return store.upsertUser(newUserId, normalized);
}

export function formatDreamsAsMarkdown(dreams: DreamDto[], exportedAt: string): string {
  const moodMap: Record<string, string> = {
    good: "好梦",
    nightmare: "噩梦",
    neutral: "中性",
  };
  const lines: string[] = [
    "# 梦境录导出",
    "",
    `- 导出时间：${exportedAt}`,
    `- 共计梦境：${dreams.length} 篇`,
    "",
    "---",
    "",
  ];

  for (const dream of dreams) {
    const dateLabel = dream.created_at.slice(0, 10);
    const moodLabel = moodMap[dream.mood] || "中性";
    lines.push(`## ${dateLabel} · ${moodLabel} (#${dream.id})`);
    lines.push("");
    if (dream.tags.length > 0) {
      lines.push(`**标签**：${dream.tags.map((t) => `\`${t}\``).join(" ")}`);
      lines.push("");
    }
    lines.push("### 梦境记录");
    lines.push("");
    lines.push(dream.content);
    lines.push("");

    const interps = dream.interpretations && dream.interpretations.length > 0
      ? dream.interpretations
      : dream.interpreter && dream.interpretation
        ? [
            {
              interpreter: dream.interpreter,
              interpretation: dream.interpretation,
              mode: "detailed" as const,
              updated_at: dream.updated_at,
            },
          ]
        : [];

    if (interps.length > 0) {
      for (const item of interps) {
        const meta = getInterpreterMeta(item.interpreter);
        lines.push(`### ${meta.name}的解读`);
        lines.push("");
        lines.push(item.interpretation);
        lines.push("");
      }
    }

    lines.push("---");
    lines.push("");
  }

  return lines.join("\n");
}

function writeSseEvent(res: Response, payload: Record<string, unknown>): void {
  if (res.writableEnded || res.destroyed) return;
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
  if (typeof (res as any).flush === "function") {
    (res as any).flush();
  }
}

// ─── Dependency Injection Contract ───

export interface AppRateLimiters {
  deviceRegisterPerIp: RateLimiter;
  sendCodeCooldown: RateLimiter;
  sendCodePerEmail: RateLimiter;
  sendCodePerIp: RateLimiter;
  verifyCodeFailures: RateLimiter;
  verifyCodePerIp: RateLimiter;
  llmPerIdentity: RateLimiter;
  llmPerIp: RateLimiter;
  asrPerIdentity: RateLimiter;
  asrPerIp: RateLimiter;
}

export interface AppDeps {
  store?: DbStore;
  streamChat?: StreamChatFn;
  sendLoginCode?: SendLoginCodeFn;
  transcribeBuffer?: TranscribeBufferFn;
  resolveUser?: (email: string) => Promise<UserRecord>;
  rateLimiters?: Partial<AppRateLimiters>;
  corsEnv?: { nodeEnv?: string; corsOrigins?: string };
}

export function createApp(deps: AppDeps = {}): Express {
  const store = deps.store ?? postgresStore;
  const streamChatFn = deps.streamChat ?? defaultStreamChat;
  const sendLoginCodeFn = deps.sendLoginCode ?? defaultSendLoginCode;
  const transcribeBufferFn = deps.transcribeBuffer ?? defaultTranscribeBuffer;
  const resolveUserFn = deps.resolveUser ?? ((email: string) => resolveOrCreateUser(store, email));

  const limiters: AppRateLimiters = {
    deviceRegisterPerIp: deps.rateLimiters?.deviceRegisterPerIp ?? createRateLimiter(10 * 60_000, 30),
    sendCodeCooldown: deps.rateLimiters?.sendCodeCooldown ?? createRateLimiter(OTP_COOLDOWN_SECONDS * 1000, 1),
    sendCodePerEmail: deps.rateLimiters?.sendCodePerEmail ?? createRateLimiter(10 * 60_000, 3),
    sendCodePerIp: deps.rateLimiters?.sendCodePerIp ?? createRateLimiter(10 * 60_000, 20),
    verifyCodeFailures: deps.rateLimiters?.verifyCodeFailures ?? createRateLimiter(15 * 60_000, OTP_MAX_ATTEMPTS),
    verifyCodePerIp: deps.rateLimiters?.verifyCodePerIp ?? createRateLimiter(15 * 60_000, 30),
    llmPerIdentity: deps.rateLimiters?.llmPerIdentity ?? createRateLimiter(60 * 60_000, 40),
    llmPerIp: deps.rateLimiters?.llmPerIp ?? createRateLimiter(60 * 60_000, 60),
    asrPerIdentity: deps.rateLimiters?.asrPerIdentity ?? createRateLimiter(60 * 60_000, 60),
    asrPerIp: deps.rateLimiters?.asrPerIp ?? createRateLimiter(60 * 60_000, 90),
  };

  const { optionalAuth, requireAuth, requireIdentity } = createAuthMiddlewares(store);

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: MAX_AUDIO_FILE_BYTES,
      files: 1,
    },
  });

  const app = express();

  // ─── Core Security Middleware ───
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: "cross-origin" },
    })
  );

  // Request ID 追踪
  app.use((req, res, next) => {
    const incoming = req.headers["x-request-id"];
    const reqId =
      typeof incoming === "string" && /^[a-zA-Z0-9._-]{4,64}$/.test(incoming)
        ? incoming
        : crypto.randomUUID();
    req.requestId = reqId;
    res.setHeader("x-request-id", reqId);
    next();
  });

  app.use(
    cors({
      origin(origin, callback) {
        callback(null, isOriginAllowed(origin, deps.corsEnv));
      },
      methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", "x-device-token", "x-request-id"],
      exposedHeaders: ["x-request-id", "Content-Disposition"],
      maxAge: 86_400,
    })
  );

  app.use(express.json({ limit: "256kb" }));
  app.use(express.urlencoded({ limit: "256kb", extended: true }));

  // ─── 1. Public Health & Metadata Routes (No Auth Required) ───

  app.get("/api/v1/health/live", (_req, res) => {
    res.status(200).json({ status: "ok" });
  });

  app.get(
    "/api/v1/health",
    asyncHandler(async (_req, res) => {
      try {
        await store.ping(3000);
        res.status(200).json({ status: "ok", db: "connected" });
      } catch (err: any) {
        console.error("[health] DB connection failed:", err?.message);
        res.status(503).json({ status: "degraded", db: "disconnected" });
      }
    })
  );

  app.get("/api/v1/interpreters", (_req, res) => {
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.status(200).json({ data: INTERPRETERS });
  });

  // ─── 2. Deprecated Endpoints → 410 Gone ───

  const handleDeprecatedAudio = (_req: Request, res: Response) => {
    res.status(410).json({ error: "旧接口已下线，请使用 /api/v1/asr/transcribe" });
  };
  app.post("/api/v1/upload/audio", handleDeprecatedAudio);
  app.post("/api/v1/asr", handleDeprecatedAudio);

  // ─── 3. Anonymous Device Registration ───

  app.post(
    "/api/v1/devices/register",
    asyncHandler(async (req, res) => {
      const ipKey = `devreg:${clientIp(req)}`;
      const limit = limiters.deviceRegisterPerIp.peek(ipKey);
      if (!limit.allowed) {
        res.status(429).json({
          error: `设备注册过于频繁，请 ${limit.retryAfterSeconds} 秒后再试`,
        });
        return;
      }
      limiters.deviceRegisterPerIp.hit(ipKey);

      const deviceId = crypto.randomUUID();
      const deviceToken = generateRandomToken(32);
      const tokenHash = sha256Hex(deviceToken);

      await store.registerDevice(deviceId, tokenHash);

      res.status(201).json({
        device_id: deviceId,
        device_token: deviceToken,
      });
    })
  );

  // ─── 4. Public Email OTP Auth Endpoints ───

  app.post(
    "/api/v1/auth/send-code",
    asyncHandler(async (req, res) => {
      const { email } = sendCodeBodySchema.parse(req.body);
      const emailKey = `send:${email}`;
      const ipKey = `send-ip:${clientIp(req)}`;

      // 先限流检查（不提前扣冷却，发信成功再落库与记冷却）
      const cooldown = limiters.sendCodeCooldown.peek(emailKey);
      if (!cooldown.allowed) {
        res.status(429).json({
          error: `操作过于频繁，请 ${cooldown.retryAfterSeconds} 秒后再试`,
        });
        return;
      }
      const perEmail = limiters.sendCodePerEmail.peek(emailKey);
      if (!perEmail.allowed) {
        res.status(429).json({
          error: `该邮箱请求过于频繁，请 ${perEmail.retryAfterSeconds} 秒后再试`,
        });
        return;
      }
      const perIp = limiters.sendCodePerIp.peek(ipKey);
      if (!perIp.allowed) {
        res.status(429).json({
          error: `请求过于频繁，请 ${perIp.retryAfterSeconds} 秒后再试`,
        });
        return;
      }

      const code = generateOtpCode();
      const codeHash = hashAuthCode(email, code);
      const expiresAt = new Date(Date.now() + OTP_TTL_SECONDS * 1000);

      // 先发信，成功后再落库并记录限流冷却，避免上游邮件故障误锁用户 60s
      await sendLoginCodeFn(email, code);
      await store.replaceAuthCode(email, codeHash, expiresAt);

      limiters.sendCodeCooldown.hit(emailKey);
      limiters.sendCodePerEmail.hit(emailKey);
      limiters.sendCodePerIp.hit(ipKey);

      res.status(200).json({
        success: true,
        expires_in: OTP_TTL_SECONDS,
        cooldown: OTP_COOLDOWN_SECONDS,
      });
    })
  );

  app.post(
    "/api/v1/auth/verify-code",
    asyncHandler(async (req, res) => {
      const { email, code } = verifyCodeBodySchema.parse(req.body);
      const verifyKey = `verify:${email}`;
      const ipKey = `verify-ip:${clientIp(req)}`;

      const lockedByEmail = limiters.verifyCodeFailures.peek(verifyKey);
      if (!lockedByEmail.allowed) {
        res.status(429).json({
          error: `尝试次数过多，请 ${lockedByEmail.retryAfterSeconds} 秒后再试`,
        });
        return;
      }
      const lockedByIp = limiters.verifyCodePerIp.peek(ipKey);
      if (!lockedByIp.allowed) {
        res.status(429).json({
          error: `请求过于频繁，请 ${lockedByIp.retryAfterSeconds} 秒后再试`,
        });
        return;
      }

      const codeHash = hashAuthCode(email, code);
      const verifyResult = await store.verifyAndConsumeAuthCode(
        email,
        codeHash,
        OTP_MAX_ATTEMPTS
      );

      if (!verifyResult.ok) {
        limiters.verifyCodeFailures.hit(verifyKey);
        limiters.verifyCodePerIp.hit(ipKey);
        if (verifyResult.reason === "locked") {
          res.status(429).json({ error: "验证码错误次数过多，请重新获取验证码" });
          return;
        }
        res.status(400).json({ error: "验证码错误或已过期" });
        return;
      }

      limiters.verifyCodeFailures.reset(verifyKey);

      const user = await resolveUserFn(email);

      const sessionToken = generateRandomToken(32);
      const sessionTokenHash = sha256Hex(sessionToken);
      const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

      await store.createSession(sessionTokenHash, user.id, user.email, expiresAt);

      // 可选：同请求原子迁移经过服务端校验的 x-device-token 匿名梦境
      let migratedCount = 0;
      const deviceToken = extractDeviceTokenHeader(req);
      if (deviceToken) {
        const device = await store.findDeviceByTokenHash(sha256Hex(deviceToken));
        if (device) {
          migratedCount = await store.migrateDeviceDreams(device.device_id, user.id);
        }
      }

      res.status(200).json({
        token: sessionToken,
        user: { id: user.id, email: user.email },
        migrated_count: migratedCount,
      });
    })
  );

  // ─── 5. Authenticated / Identity-Scoped Routes ───

  const api = express.Router();
  api.use(optionalAuth);

  // Auth session management
  api.get(
    "/auth/me",
    requireAuth,
    asyncHandler(async (req, res) => {
      res.status(200).json({
        user: { id: req.userId!, email: req.userEmail! },
      });
    })
  );

  api.post(
    "/auth/logout",
    requireAuth,
    asyncHandler(async (req, res) => {
      if (req.sessionTokenHash) {
        await store.deleteSessionByTokenHash(req.sessionTokenHash);
      }
      res.status(200).json({ success: true });
    })
  );

  api.post(
    "/migrate-device-data",
    requireAuth,
    asyncHandler(async (req, res) => {
      if (!req.deviceId) {
        res.status(401).json({
          code: "INVALID_DEVICE_TOKEN",
          error: "设备会话已失效，请重新注册",
        });
        return;
      }
      const migratedCount = await store.migrateDeviceDreams(req.deviceId, req.userId!);
      res.status(200).json({ success: true, migrated_count: migratedCount });
    })
  );

  // ASR direct transcription (identity + dual IP/identity rate limit BEFORE multer)
  api.post(
    "/asr/transcribe",
    requireIdentity,
    (req, res, next) => {
      const rateResult = checkAndHitDualRateLimit(
        limiters.asrPerIdentity,
        `asr:id:${getIdentityKey(req)}`,
        limiters.asrPerIp,
        `asr:ip:${clientIp(req)}`
      );
      if (!rateResult.allowed) {
        res.status(429).json({
          error: `语音识别请求过于频繁，请 ${rateResult.retryAfterSeconds} 秒后再试`,
        });
        return;
      }
      next();
    },
    upload.fields([
      { name: "audio", maxCount: 1 },
      { name: "file", maxCount: 1 },
    ]),
    asyncHandler(async (req, res) => {
      const files = req.files as Record<string, Express.Multer.File[]> | undefined;
      const file = files?.audio?.[0] ?? files?.file?.[0];
      if (!file || !file.buffer || file.buffer.length === 0) {
        res.status(400).json({ error: "请上传音频文件" });
        return;
      }

      const abortController = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) abortController.abort();
      };
      res.on("close", onClose);

      try {
        const result = await transcribeBufferFn(
          file.buffer,
          file.originalname || "audio.m4a",
          file.mimetype || "audio/m4a",
          abortController.signal
        );
        res.status(200).json({ text: result.text });
      } finally {
        res.off("close", onClose);
      }
    })
  );

  // ─── Dreams: static routes BEFORE :id ───

  api.get(
    "/dreams",
    requireIdentity,
    asyncHandler(async (req, res) => {
      const parsed = listDreamsQuerySchema.parse(req.query);
      let cursorObj = undefined;
      if (parsed.cursor) {
        const parsedCursor = parseCursor(parsed.cursor);
        if (!parsedCursor) {
          throw new AppError(400, "无效的分页游标");
        }
        cursorObj = parsedCursor;
      }

      const { items, hasMore, nextCursor } = await store.listDreams(getOwner(req), {
        limit: parsed.limit,
        cursor: cursorObj,
        mood: parsed.mood,
        tag: parsed.tag,
        q: parsed.q,
        interpreter: parsed.interpreter,
      });

      res.status(200).json({
        data: items,
        next_cursor: nextCursor,
        has_more: hasMore,
      });
    })
  );

  api.get(
    "/dreams/tags",
    requireIdentity,
    asyncHandler(async (req, res) => {
      const tags = await store.listTagsWithCounts(getOwner(req));
      res.status(200).json({ data: tags });
    })
  );

  api.get(
    "/dreams/stats",
    requireIdentity,
    asyncHandler(async (req, res) => {
      const stats = await store.getDreamStats(getOwner(req));
      res.status(200).json({ data: stats });
    })
  );

  api.get(
    "/dreams/export",
    requireIdentity,
    asyncHandler(async (req, res) => {
      const { format } = exportQuerySchema.parse(req.query);
      const dreams = await store.listAllDreamsForExport(getOwner(req));
      const exportedAt = new Date().toISOString();

      if (format === "markdown") {
        const md = formatDreamsAsMarkdown(dreams, exportedAt);
        res.setHeader("Content-Type", "text/markdown; charset=utf-8");
        res.setHeader("Content-Disposition", 'attachment; filename="dreamdiscover-export.md"');
        res.status(200).send(md);
        return;
      }

      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Content-Disposition", 'attachment; filename="dreamdiscover-export.json"');
      res.status(200).json({
        exported_at: exportedAt,
        total: dreams.length,
        dreams,
      });
    })
  );

  api.post(
    "/dreams",
    requireIdentity,
    asyncHandler(async (req, res) => {
      const body = createDreamBodySchema.parse(req.body);
      const created = await store.createDream(getOwner(req), {
        content: body.content,
        mood: body.mood,
        tags: body.tags,
        interpreter: body.interpreter ?? null,
      });
      res.status(201).json({ data: created });
    })
  );

  api.post(
    "/dreams/find",
    requireIdentity,
    asyncHandler(async (req, res) => {
      const body = findDreamBodySchema.parse(req.body);
      const found = await store.findDreamByContent(getOwner(req), {
        content: body.content,
        interpreter: body.interpreter,
      });
      res.status(200).json({ data: found });
    })
  );

  // ─── Dreams: :id routes ───

  api.get(
    "/dreams/:id",
    requireIdentity,
    asyncHandler(async (req, res) => {
      const dreamId = parseDreamIdParam(req.params.id);
      const dream = await store.getDreamById(dreamId, getOwner(req));
      if (!dream) {
        res.status(404).json({ error: "梦境不存在" });
        return;
      }
      res.status(200).json({ data: dream });
    })
  );

  api.patch(
    "/dreams/:id",
    requireIdentity,
    asyncHandler(async (req, res) => {
      const dreamId = parseDreamIdParam(req.params.id);
      const patch = patchDreamBodySchema.parse(req.body);
      const updated = await store.updateDream(dreamId, getOwner(req), patch);
      if (!updated) {
        res.status(404).json({ error: "梦境不存在" });
        return;
      }
      res.status(200).json({ data: updated });
    })
  );

  api.delete(
    "/dreams/:id",
    requireIdentity,
    asyncHandler(async (req, res) => {
      const dreamId = parseDreamIdParam(req.params.id);
      const deleted = await store.deleteDream(dreamId, getOwner(req));
      if (!deleted) {
        res.status(404).json({ error: "梦境不存在" });
        return;
      }
      res.status(200).json({ success: true });
    })
  );

  // ─── Messages (1 Dream -> Multi-Interpreter Isolated) ───

  api.get(
    "/dreams/:id/messages",
    requireIdentity,
    asyncHandler(async (req, res) => {
      const dreamId = parseDreamIdParam(req.params.id);
      const { interpreter } = listMessagesQuerySchema.parse(req.query);
      const messages = await store.listMessages(dreamId, getOwner(req), interpreter);
      if (messages === null) {
        res.status(404).json({ error: "梦境不存在" });
        return;
      }
      res.status(200).json({ data: messages });
    })
  );

  // ─── SSE Interpretation ───

  api.post(
    "/dreams/:id/interpret",
    requireIdentity,
    asyncHandler(async (req, res) => {
      const dreamId = parseDreamIdParam(req.params.id);
      const { interpreter, mode, regenerate } = interpretBodySchema.parse(req.body);
      const owner = getOwner(req);

      const rateResult = checkAndHitDualRateLimit(
        limiters.llmPerIdentity,
        `llm:id:${getIdentityKey(req)}`,
        limiters.llmPerIp,
        `llm:ip:${clientIp(req)}`
      );
      if (!rateResult.allowed) {
        res.status(429).json({
          error: `解读请求过于频繁，请 ${rateResult.retryAfterSeconds} 秒后再试`,
        });
        return;
      }

      const dream = await store.getDreamById(dreamId, owner);
      if (!dream) {
        res.status(404).json({ error: "梦境不存在" });
        return;
      }

      const systemPrompt = buildSystemPrompt(interpreter, mode, false);
      const initialUserMsg = buildInitialUserMessage(dream.content, dream.mood);
      const llmMessages: LLMMessage[] = [
        { role: "system", content: systemPrompt },
        { role: "user", content: initialUserMsg },
      ];

      const abortController = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) {
          abortController.abort();
        }
      };
      res.on("close", onClose);

      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-store, no-transform, must-revalidate");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders();

      let fullContent = "";
      try {
        const stream = streamChatFn(llmMessages, {
          temperature: 0.55,
          maxTokens: mode === "concise" ? 900 : 2200,
          signal: abortController.signal,
        });

        for await (const chunk of stream) {
          if (abortController.signal.aborted) break;
          if (chunk.content) {
            fullContent += chunk.content;
            writeSseEvent(res, { type: "chunk", content: chunk.content });
          }
        }

        if (abortController.signal.aborted) {
          return;
        }

        if (fullContent.trim().length === 0) {
          writeSseEvent(res, { type: "error", error: "解梦师未能生成回复，请重试" });
          res.end();
          return;
        }

        await store.saveInterpretationResult(dream.id, owner, {
          interpreter,
          mode,
          dreamContent: dream.content,
          assistantContent: fullContent,
          regenerate,
        });

        const meta = getInterpreterMeta(interpreter);
        writeSseEvent(res, {
          type: "done",
          interpreter,
          suggested_questions: meta.suggested_questions,
        });
        res.end();
      } catch (err: any) {
        if (abortController.signal.aborted || err?.name === "AbortError") {
          return;
        }
        console.error(`[${req.requestId}] POST /dreams/${dreamId}/interpret stream error:`, err?.message);
        const safeMsg =
          err instanceof AppError && err.expose ? err.message : "解梦服务暂时中断，请稍后重试";
        writeSseEvent(res, { type: "error", error: safeMsg });
        res.end();
      } finally {
        res.off("close", onClose);
      }
    })
  );

  // ─── SSE Multi-Turn Chat ───

  api.post(
    "/dreams/:id/chat",
    requireIdentity,
    asyncHandler(async (req, res) => {
      const dreamId = parseDreamIdParam(req.params.id);
      const { interpreter, message, mode } = chatBodySchema.parse(req.body);
      const owner = getOwner(req);

      const rateResult = checkAndHitDualRateLimit(
        limiters.llmPerIdentity,
        `llm:id:${getIdentityKey(req)}`,
        limiters.llmPerIp,
        `llm:ip:${clientIp(req)}`
      );
      if (!rateResult.allowed) {
        res.status(429).json({
          error: `解读请求过于频繁，请 ${rateResult.retryAfterSeconds} 秒后再试`,
        });
        return;
      }

      const dream = await store.getDreamById(dreamId, owner);
      if (!dream) {
        res.status(404).json({ error: "梦境不存在" });
        return;
      }

      const history = (await store.listMessages(dream.id, owner, interpreter)) ?? [];
      const systemPrompt = buildSystemPrompt(interpreter, mode, true);
      const initialUserMsg = buildInitialUserMessage(dream.content, dream.mood);

      // 去除与初始梦境原文重复的首条 user 消息，并截取最近 16 条历史避免上下文无限膨胀
      const trimmedDream = dream.content.trim();
      const nonInitialHistory =
        history.length > 0 &&
        history[0].role === "user" &&
        history[0].content.trim() === trimmedDream
          ? history.slice(1)
          : history;

      const windowedHistory = nonInitialHistory.slice(-MAX_CHAT_HISTORY_MESSAGES);

      const llmMessages: LLMMessage[] = [
        { role: "system", content: systemPrompt },
        { role: "user", content: initialUserMsg },
        ...windowedHistory.map((m) => ({
          role: m.role,
          content: m.role === "user" ? buildFollowUpUserMessage(m.content) : m.content,
        })),
        { role: "user", content: buildFollowUpUserMessage(message) },
      ];

      const abortController = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) {
          abortController.abort();
        }
      };
      res.on("close", onClose);

      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-store, no-transform, must-revalidate");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders();

      let fullContent = "";
      try {
        const stream = streamChatFn(llmMessages, {
          temperature: 0.55,
          maxTokens: mode === "concise" ? 900 : 2200,
          signal: abortController.signal,
        });

        for await (const chunk of stream) {
          if (abortController.signal.aborted) break;
          if (chunk.content) {
            fullContent += chunk.content;
            writeSseEvent(res, { type: "chunk", content: chunk.content });
          }
        }

        if (abortController.signal.aborted) {
          return;
        }

        if (fullContent.trim().length === 0) {
          writeSseEvent(res, { type: "error", error: "解梦师未能生成回复，请重试" });
          res.end();
          return;
        }

        await store.saveChatTurn(dream.id, owner, {
          interpreter,
          userContent: message,
          assistantContent: fullContent,
        });

        const meta = getInterpreterMeta(interpreter);
        writeSseEvent(res, {
          type: "done",
          interpreter,
          suggested_questions: meta.suggested_questions,
        });
        res.end();
      } catch (err: any) {
        if (abortController.signal.aborted || err?.name === "AbortError") {
          return;
        }
        console.error(`[${req.requestId}] POST /dreams/${dreamId}/chat stream error:`, err?.message);
        const safeMsg =
          err instanceof AppError && err.expose ? err.message : "解梦服务暂时中断，请稍后重试";
        writeSseEvent(res, { type: "error", error: safeMsg });
        res.end();
      } finally {
        res.off("close", onClose);
      }
    })
  );

  app.use("/api/v1", api);

  // ─── 404 Fallback for API Routes ───
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "接口不存在" });
  });

  // ─── Global Error Handler (Zero Raw Internal Error Leaks) ───
  app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) {
      if (!res.writableEnded) res.end();
      return;
    }

    if (err instanceof AppError) {
      const payload: Record<string, unknown> = {
        error: err.expose ? err.message : "服务器内部错误，请稍后重试",
      };
      if (err.code) payload.code = err.code;
      if (!err.expose && req.requestId) payload.request_id = req.requestId;
      if (!err.expose) {
        console.error(`[${req.requestId}] AppError(${err.status}):`, err.message);
      }
      res.status(err.status).json(payload);
      return;
    }

    if (err instanceof z.ZodError) {
      const firstMsg = err.issues[0]?.message || "请求参数无效";
      res.status(400).json({ error: firstMsg });
      return;
    }

    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        res.status(413).json({ error: "音频文件过大，请控制在 15MB 以内" });
        return;
      }
      res.status(400).json({ error: "文件上传参数错误" });
      return;
    }

    if (err?.type === "entity.too.large") {
      res.status(413).json({ error: "请求体过大" });
      return;
    }

    if (err?.type === "entity.parse.failed" || err instanceof SyntaxError) {
      res.status(400).json({ error: "请求体 JSON 格式错误" });
      return;
    }

    console.error(`[${req.requestId}] Unhandled error:`, err);
    res.status(500).json({
      error: "服务器内部错误，请稍后重试",
      request_id: req.requestId,
    });
  });

  return app;
}

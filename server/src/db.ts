import postgres from "postgres";
import type { InterpreterId } from "./interpreters.js";
import { isInterpreterId } from "./interpreters.js";
import { timingSafeHexEqual } from "./crypto-utils.js";

// ─── Connection Pool (Single-flight Singleton) ───

let sqlInstance: ReturnType<typeof postgres> | null = null;
let initPromise: Promise<ReturnType<typeof postgres>> | null = null;

export async function getDb(): Promise<ReturnType<typeof postgres>> {
  if (sqlInstance) return sqlInstance;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const dbUrl = process.env.DATABASE_URL || process.env.PGDATABASE_URL;
    if (!dbUrl) {
      throw new Error("DATABASE_URL is not set");
    }

    const needSsl =
      dbUrl.includes("sslmode=require") ||
      dbUrl.includes("supabase.com") ||
      dbUrl.includes("pooler.supabase.com");

    const options: Record<string, unknown> = {
      // Supabase PgBouncer (port 6543) 不支持 prepared statements
      prepare: false,
      max: Number(process.env.DB_POOL_MAX) || 10,
      idle_timeout: 20,
      connect_timeout: 10,
      max_lifetime: 60 * 30,
    };

    if (needSsl) {
      options.ssl = "require";
    }

    const client = postgres(dbUrl, options);
    sqlInstance = client;
    return client;
  })();

  try {
    return await initPromise;
  } catch (err) {
    initPromise = null;
    throw err;
  }
}

export async function closeDb(): Promise<void> {
  const current = sqlInstance;
  sqlInstance = null;
  initPromise = null;
  if (current) {
    await current.end({ timeout: 5 });
  }
}

// ─── Domain Types ───

export type Mood = "good" | "nightmare" | "neutral";
export type InterpretationMode = "detailed" | "concise";

export interface DreamOwner {
  userId?: string | null;
  deviceId?: string | null;
}

export interface DreamInterpretationDto {
  interpreter: InterpreterId;
  interpretation: string;
  mode: InterpretationMode;
  updated_at: string;
}

export interface DreamDto {
  id: number;
  content: string;
  mood: Mood;
  interpreter: InterpreterId | null;
  interpreters: InterpreterId[];
  interpretation: string | null;
  tags: string[];
  created_at: string;
  updated_at: string;
  interpretations?: DreamInterpretationDto[];
}

export interface MessageDto {
  id: number;
  dream_id: number;
  interpreter: InterpreterId;
  role: "user" | "assistant";
  content: string;
  created_at: string;
}

export interface TagCountDto {
  tag: string;
  count: number;
}

export interface DreamStatsDto {
  total_dreams: number;
  this_month_dreams: number;
  streak_days: number;
  mood_distribution: {
    good: number;
    nightmare: number;
    neutral: number;
  };
  top_tags: TagCountDto[];
  interpreter_usage: Record<string, number>;
}

export interface DeviceRecord {
  device_id: string;
  created_at: string;
}

export interface UserRecord {
  id: string;
  email: string;
}

export interface SessionRecord {
  id: number;
  user_id: string;
  email: string;
  expires_at: string;
  created_at: string;
}

export type AuthCodeVerifyResult =
  | { ok: true }
  | { ok: false; reason: "invalid" | "locked" };

export interface ParsedCursor {
  createdAt: string;
  id: number;
}

export interface SqlQuery {
  text: string;
  params: unknown[];
}

// ─── Pure Helpers & SQL Builders (Directly Unit-Testable) ───

export function normalizeMood(raw: unknown): Mood {
  if (raw === "good") return "good";
  if (raw === "nightmare" || raw === "bad") return "nightmare";
  return "neutral";
}

export function normalizeMode(raw: unknown): InterpretationMode {
  return raw === "concise" ? "concise" : "detailed";
}

export function toIsoString(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? value : new Date(parsed).toISOString();
  }
  return new Date().toISOString();
}

export function parseCursor(raw: string): ParsedCursor | null {
  const sep = raw.lastIndexOf("_");
  if (sep <= 0 || sep >= raw.length - 1) return null;
  const iso = raw.slice(0, sep);
  const idPart = raw.slice(sep + 1);
  if (!/^\d+$/.test(idPart)) return null;
  const id = Number(idPart);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  return { createdAt: new Date(ts).toISOString(), id };
}

export function formatCursor(createdAt: string, id: number): string {
  return `${toIsoString(createdAt)}_${id}`;
}

export function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * 计算连续记录天数（按 UTC 日历日去重，若今天或昨天有记录则从最近记录日向前连续计数）。
 */
export function computeStreakDays(isoTimestamps: string[], now = new Date()): number {
  if (isoTimestamps.length === 0) return 0;

  const dayNumbers = new Set<number>();
  for (const ts of isoTimestamps) {
    const ms = Date.parse(ts);
    if (Number.isNaN(ms)) continue;
    dayNumbers.add(Math.floor(ms / 86_400_000));
  }
  if (dayNumbers.size === 0) return 0;

  const today = Math.floor(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / 86_400_000
  );

  let cursorDay: number;
  if (dayNumbers.has(today)) {
    cursorDay = today;
  } else if (dayNumbers.has(today - 1)) {
    cursorDay = today - 1;
  } else {
    return 0;
  }

  let streak = 0;
  while (dayNumbers.has(cursorDay)) {
    streak++;
    cursorDay--;
  }
  return streak;
}

/**
 * 严格的归属判定 SQL 片段（彻底堵死已登录记录被旧 device_id 匿名越权的漏洞）：
 * - 已登录分支：user_id = $userId
 * - 匿名分支：必须满足 user_id IS NULL 且 device_id = $deviceId
 * 两个标识都为 NULL 时条件恒为假。
 */
export function ownershipSql(userParam: number, deviceParam: number, tableAlias = ""): string {
  const prefix = tableAlias ? `${tableAlias}.` : "";
  return `(
    ($${userParam}::uuid IS NOT NULL AND ${prefix}user_id = $${userParam}::uuid)
    OR (${prefix}user_id IS NULL AND $${deviceParam}::text IS NOT NULL AND ${prefix}device_id = $${deviceParam}::text)
  )`;
}

const DREAM_PUBLIC_COLUMNS =
  "id, content, mood, interpreter, interpretation, created_at, updated_at";

export function buildFindDreamByIdForUser(
  id: number,
  userId?: string | null,
  deviceId?: string | null
): SqlQuery {
  return {
    text: `SELECT ${DREAM_PUBLIC_COLUMNS}
           FROM dreamdis_dreams
           WHERE id = $1
             AND ${ownershipSql(2, 3)}
           LIMIT 1`,
    params: [id, userId || null, deviceId || null],
  };
}

export function buildFindDreamByContent(opts: {
  owner: DreamOwner;
  content: string;
  interpreter?: InterpreterId;
}): SqlQuery {
  const params: unknown[] = [opts.owner.userId || null, opts.owner.deviceId || null, opts.content];
  let interpreterClause = "";
  if (opts.interpreter) {
    params.push(opts.interpreter);
    interpreterClause = `AND (d.interpreter = $4 OR EXISTS (SELECT 1 FROM dreamdis_interpretations di WHERE di.dream_id = d.id AND di.interpreter = $4))`;
  }
  return {
    text: `SELECT d.id, d.content, d.mood, d.interpreter, d.interpretation, d.created_at, d.updated_at
           FROM dreamdis_dreams d
           WHERE ${ownershipSql(1, 2, "d")}
             AND d.content = $3
             ${interpreterClause}
           ORDER BY d.updated_at DESC, d.id DESC
           LIMIT 1`,
    params,
  };
}

const UPDATABLE_DREAM_COLUMNS = [
  "content",
  "mood",
  "interpreter",
  "interpretation",
] as const;

export function buildUpdateDream(
  id: number,
  updates: Record<string, unknown>,
  owner: DreamOwner
): SqlQuery | null {
  const setClauses: string[] = [];
  const values: unknown[] = [];
  let paramIdx = 1;

  for (const [key, value] of Object.entries(updates)) {
    if (!UPDATABLE_DREAM_COLUMNS.includes(key as (typeof UPDATABLE_DREAM_COLUMNS)[number])) {
      console.warn(`[db] updateDream ignored non-whitelisted column: ${key}`);
      continue;
    }
    setClauses.push(`${key} = $${paramIdx}`);
    values.push(value);
    paramIdx++;
  }

  if (setClauses.length === 0) return null;

  setClauses.push("updated_at = NOW()");

  values.push(id, owner.userId || null, owner.deviceId || null);
  const idParam = paramIdx;
  const userParam = paramIdx + 1;
  const deviceParam = paramIdx + 2;

  return {
    text: `UPDATE dreamdis_dreams
           SET ${setClauses.join(", ")}
           WHERE id = $${idParam}
             AND ${ownershipSql(userParam, deviceParam)}
           RETURNING ${DREAM_PUBLIC_COLUMNS}`,
    params: values,
  };
}

export function buildDeleteDream(id: number, owner: DreamOwner): SqlQuery {
  return {
    text: `DELETE FROM dreamdis_dreams
           WHERE id = $1
             AND ${ownershipSql(2, 3)}`,
    params: [id, owner.userId || null, owner.deviceId || null],
  };
}

// ─── Store Interface (DI-friendly for unit & HTTP integration tests) ───

export interface ListDreamsOptions {
  limit: number;
  cursor?: ParsedCursor;
  mood?: Mood;
  tag?: string;
  q?: string;
  interpreter?: InterpreterId;
}

export interface DbStore {
  ping(timeoutMs?: number): Promise<void>;

  registerDevice(deviceId: string, tokenHash: string): Promise<DeviceRecord>;
  findDeviceByTokenHash(tokenHash: string): Promise<DeviceRecord | null>;

  findUserByEmail(email: string): Promise<UserRecord | null>;
  upsertUser(id: string, email: string): Promise<UserRecord>;
  findSupabaseAuthUserIdByEmail(email: string): Promise<string | null>;

  replaceAuthCode(email: string, codeHash: string, expiresAt: Date): Promise<void>;
  verifyAndConsumeAuthCode(
    email: string,
    codeHash: string,
    maxAttempts?: number
  ): Promise<AuthCodeVerifyResult>;

  createSession(tokenHash: string, userId: string, email: string, expiresAt: Date): Promise<void>;
  findSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null>;
  deleteSessionByTokenHash(tokenHash: string): Promise<void>;

  migrateDeviceDreams(deviceId: string, userId: string): Promise<number>;

  listDreams(
    owner: DreamOwner,
    opts: ListDreamsOptions
  ): Promise<{ items: DreamDto[]; hasMore: boolean; nextCursor: string | null }>;
  listAllDreamsForExport(owner: DreamOwner, maxRows?: number): Promise<DreamDto[]>;
  listTagsWithCounts(owner: DreamOwner): Promise<TagCountDto[]>;
  getDreamStats(owner: DreamOwner): Promise<DreamStatsDto>;

  createDream(
    owner: DreamOwner,
    input: {
      content: string;
      mood: Mood;
      tags: string[];
      interpreter?: InterpreterId | null;
    }
  ): Promise<DreamDto>;

  findDreamByContent(
    owner: DreamOwner,
    input: { content: string; interpreter?: InterpreterId }
  ): Promise<DreamDto | null>;

  getDreamById(id: number, owner: DreamOwner): Promise<DreamDto | null>;

  updateDream(
    id: number,
    owner: DreamOwner,
    patch: {
      content?: string;
      mood?: Mood;
      tags?: string[];
      interpreter?: InterpreterId | null;
    }
  ): Promise<DreamDto | null>;

  deleteDream(id: number, owner: DreamOwner): Promise<boolean>;

  listMessages(
    dreamId: number,
    owner: DreamOwner,
    interpreter?: InterpreterId
  ): Promise<MessageDto[] | null>;

  saveInterpretationResult(
    dreamId: number,
    owner: DreamOwner,
    input: {
      interpreter: InterpreterId;
      mode: InterpretationMode;
      dreamContent: string;
      assistantContent: string;
      regenerate: boolean;
    }
  ): Promise<void>;

  saveChatTurn(
    dreamId: number,
    owner: DreamOwner,
    input: {
      interpreter: InterpreterId;
      userContent: string;
      assistantContent: string;
    }
  ): Promise<void>;
}

// ─── Row Mapping Helpers ───

const PRESET_TAGS = new Set(["灵感来源", "印象深刻", "有待深度解读"]);

function parseJsonArray<T>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function mapDreamRow(row: any, includeInterpretations = false): DreamDto {
  const tags = parseJsonArray<string>(row.tags).filter((t) => typeof t === "string" && t.length > 0);
  const rawInterps = parseJsonArray<any>(row.interpretations);
  const interpretations: DreamInterpretationDto[] = rawInterps
    .filter((i) => i && isInterpreterId(i.interpreter))
    .map((i) => ({
      interpreter: i.interpreter as InterpreterId,
      interpretation: String(i.interpretation ?? ""),
      mode: normalizeMode(i.mode),
      updated_at: toIsoString(i.updated_at),
    }));

  const primaryInterpreter = isInterpreterId(row.interpreter) ? row.interpreter : null;

  const interpreterSet: InterpreterId[] = [];
  for (const item of interpretations) {
    if (!interpreterSet.includes(item.interpreter)) {
      interpreterSet.push(item.interpreter);
    }
  }
  if (primaryInterpreter && row.interpretation && !interpreterSet.includes(primaryInterpreter)) {
    interpreterSet.unshift(primaryInterpreter);
  }

  const dto: DreamDto = {
    id: Number(row.id),
    content: String(row.content),
    mood: normalizeMood(row.mood),
    interpreter: primaryInterpreter,
    interpreters: interpreterSet,
    interpretation: row.interpretation != null ? String(row.interpretation) : null,
    tags,
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at ?? row.created_at),
  };

  if (includeInterpretations) {
    dto.interpretations = interpretations;
  }

  return dto;
}

// ─── Postgres Implementation ───

export const postgresStore: DbStore = {
  async ping(timeoutMs = 3000): Promise<void> {
    const db = await getDb();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        db`SELECT 1 AS ok`,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("DB ping timed out")), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  },

  async registerDevice(deviceId: string, tokenHash: string): Promise<DeviceRecord> {
    const db = await getDb();
    const rows = await db`
      INSERT INTO dreamdis_devices (device_id, token_hash)
      VALUES (${deviceId}, ${tokenHash})
      RETURNING device_id, created_at
    `;
    return {
      device_id: String(rows[0].device_id),
      created_at: toIsoString(rows[0].created_at),
    };
  },

  async findDeviceByTokenHash(tokenHash: string): Promise<DeviceRecord | null> {
    const db = await getDb();
    const rows = await db`
      SELECT device_id, created_at
      FROM dreamdis_devices
      WHERE token_hash = ${tokenHash}
      LIMIT 1
    `;
    if (!rows[0]) return null;
    return {
      device_id: String(rows[0].device_id),
      created_at: toIsoString(rows[0].created_at),
    };
  },

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const db = await getDb();
    const rows = await db`
      SELECT id, email
      FROM dreamdis_users
      WHERE email = ${email}
      LIMIT 1
    `;
    if (!rows[0]) return null;
    return { id: String(rows[0].id), email: String(rows[0].email) };
  },

  async upsertUser(id: string, email: string): Promise<UserRecord> {
    const db = await getDb();
    const rows = await db`
      INSERT INTO dreamdis_users (id, email)
      VALUES (${id}, ${email})
      ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
      RETURNING id, email
    `;
    return { id: String(rows[0].id), email: String(rows[0].email) };
  },

  async findSupabaseAuthUserIdByEmail(email: string): Promise<string | null> {
    try {
      const db = await getDb();
      const rows = await db`
        SELECT id
        FROM auth.users
        WHERE LOWER(email) = ${email}
        LIMIT 1
      `;
      return rows[0]?.id ? String(rows[0].id) : null;
    } catch {
      return null;
    }
  },

  async replaceAuthCode(email: string, codeHash: string, expiresAt: Date): Promise<void> {
    const db = await getDb();
    await db.begin(async (tx: any) => {
      await tx`DELETE FROM dreamdis_auth_codes WHERE email = ${email} OR expires_at <= NOW()`;
      await tx`
        INSERT INTO dreamdis_auth_codes (email, code_hash, attempts, expires_at)
        VALUES (${email}, ${codeHash}, 0, ${expiresAt})
      `;
    });
  },

  async verifyAndConsumeAuthCode(
    email: string,
    codeHash: string,
    maxAttempts = 5
  ): Promise<AuthCodeVerifyResult> {
    const db = await getDb();
    return db.begin(async (tx: any) => {
      const rows = await tx`
        SELECT id, code_hash, attempts
        FROM dreamdis_auth_codes
        WHERE email = ${email} AND expires_at > NOW() AND code_hash IS NOT NULL
        ORDER BY created_at DESC, id DESC
        LIMIT 1
        FOR UPDATE
      `;
      const row = rows[0];
      if (!row) {
        return { ok: false as const, reason: "invalid" as const };
      }

      const attempts = Number(row.attempts ?? 0);
      if (attempts >= maxAttempts) {
        await tx`DELETE FROM dreamdis_auth_codes WHERE email = ${email}`;
        return { ok: false as const, reason: "locked" as const };
      }

      const storedHash = String(row.code_hash);
      if (!timingSafeHexEqual(storedHash, codeHash)) {
        const nextAttempts = attempts + 1;
        if (nextAttempts >= maxAttempts) {
          await tx`DELETE FROM dreamdis_auth_codes WHERE id = ${row.id}`;
          return { ok: false as const, reason: "locked" as const };
        }
        await tx`UPDATE dreamdis_auth_codes SET attempts = ${nextAttempts} WHERE id = ${row.id}`;
        return { ok: false as const, reason: "invalid" as const };
      }

      // 原子单次消费，彻底杜绝并发 TOCTOU 重放
      await tx`DELETE FROM dreamdis_auth_codes WHERE email = ${email}`;
      return { ok: true as const };
    });
  },

  async createSession(
    tokenHash: string,
    userId: string,
    email: string,
    expiresAt: Date
  ): Promise<void> {
    const db = await getDb();
    await db`
      INSERT INTO dreamdis_sessions (token_hash, user_id, email, expires_at)
      VALUES (${tokenHash}, ${userId}, ${email}, ${expiresAt})
    `;
  },

  async findSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
    const db = await getDb();
    const rows = await db`
      SELECT id, user_id, email, expires_at, created_at
      FROM dreamdis_sessions
      WHERE token_hash = ${tokenHash}
      LIMIT 1
    `;
    if (!rows[0]) return null;
    return {
      id: Number(rows[0].id),
      user_id: String(rows[0].user_id),
      email: String(rows[0].email),
      expires_at: toIsoString(rows[0].expires_at),
      created_at: toIsoString(rows[0].created_at),
    };
  },

  async deleteSessionByTokenHash(tokenHash: string): Promise<void> {
    const db = await getDb();
    await db`DELETE FROM dreamdis_sessions WHERE token_hash = ${tokenHash}`;
  },

  async migrateDeviceDreams(deviceId: string, userId: string): Promise<number> {
    const db = await getDb();
    const result = await db`
      UPDATE dreamdis_dreams
      SET user_id = ${userId}, updated_at = NOW()
      WHERE device_id = ${deviceId} AND user_id IS NULL
    `;
    return result.count;
  },

  async listDreams(
    owner: DreamOwner,
    opts: ListDreamsOptions
  ): Promise<{ items: DreamDto[]; hasMore: boolean; nextCursor: string | null }> {
    const db = await getDb();
    const params: unknown[] = [owner.userId || null, owner.deviceId || null, opts.limit + 1];
    let idx = 4;

    const conditions: string[] = [ownershipSql(1, 2, "d")];

    if (opts.cursor) {
      conditions.push(`(d.created_at, d.id) < ($${idx}::timestamptz, $${idx + 1}::integer)`);
      params.push(opts.cursor.createdAt, opts.cursor.id);
      idx += 2;
    }

    if (opts.mood) {
      conditions.push(`d.mood = $${idx++}`);
      params.push(opts.mood);
    }

    if (opts.tag) {
      conditions.push(
        `EXISTS (SELECT 1 FROM dreamdis_dream_tags tt WHERE tt.dream_id = d.id AND tt.tag = $${idx++})`
      );
      params.push(opts.tag);
    }

    if (opts.interpreter) {
      const p = idx++;
      conditions.push(
        `(d.interpreter = $${p} OR EXISTS (SELECT 1 FROM dreamdis_interpretations di WHERE di.dream_id = d.id AND di.interpreter = $${p}))`
      );
      params.push(opts.interpreter);
    }

    if (opts.q) {
      const pattern = `%${escapeLikePattern(opts.q)}%`;
      const p = idx++;
      conditions.push(
        `(d.content ILIKE $${p} ESCAPE '\\' OR d.interpretation ILIKE $${p} ESCAPE '\\' OR EXISTS (SELECT 1 FROM dreamdis_interpretations di WHERE di.dream_id = d.id AND di.interpretation ILIKE $${p} ESCAPE '\\'))`
      );
      params.push(pattern);
    }

    const query = `
      SELECT
        d.id, d.content, d.mood, d.interpreter, d.interpretation, d.created_at, d.updated_at,
        COALESCE(
          (SELECT jsonb_agg(t.tag ORDER BY t.id)
           FROM dreamdis_dream_tags t
           WHERE t.dream_id = d.id),
          '[]'::jsonb
        ) AS tags,
        COALESCE(
          (SELECT jsonb_agg(
            jsonb_build_object(
              'interpreter', di.interpreter,
              'interpretation', di.interpretation,
              'mode', di.mode,
              'updated_at', di.updated_at
            )
            ORDER BY di.updated_at DESC
          )
          FROM dreamdis_interpretations di
          WHERE di.dream_id = d.id),
          '[]'::jsonb
        ) AS interpretations
      FROM dreamdis_dreams d
      WHERE ${conditions.join(" AND ")}
      ORDER BY d.created_at DESC, d.id DESC
      LIMIT $3
    `;

    const rows = await db.unsafe(query, params as any[]);
    const hasMore = rows.length > opts.limit;
    const sliced = hasMore ? rows.slice(0, opts.limit) : rows;
    const items = sliced.map((r: any) => mapDreamRow(r, false));
    const last = items[items.length - 1];
    const nextCursor = hasMore && last ? formatCursor(last.created_at, last.id) : null;

    return { items, hasMore, nextCursor };
  },

  async listAllDreamsForExport(owner: DreamOwner, maxRows = 5000): Promise<DreamDto[]> {
    const db = await getDb();
    const query = `
      SELECT
        d.id, d.content, d.mood, d.interpreter, d.interpretation, d.created_at, d.updated_at,
        COALESCE(
          (SELECT jsonb_agg(t.tag ORDER BY t.id)
           FROM dreamdis_dream_tags t
           WHERE t.dream_id = d.id),
          '[]'::jsonb
        ) AS tags,
        COALESCE(
          (SELECT jsonb_agg(
            jsonb_build_object(
              'interpreter', di.interpreter,
              'interpretation', di.interpretation,
              'mode', di.mode,
              'updated_at', di.updated_at
            )
            ORDER BY di.updated_at DESC
          )
          FROM dreamdis_interpretations di
          WHERE di.dream_id = d.id),
          '[]'::jsonb
        ) AS interpretations
      FROM dreamdis_dreams d
      WHERE ${ownershipSql(1, 2, "d")}
      ORDER BY d.created_at DESC, d.id DESC
      LIMIT $3
    `;
    const rows = await db.unsafe(query, [owner.userId || null, owner.deviceId || null, maxRows] as any[]);
    return rows.map((r: any) => mapDreamRow(r, true));
  },

  async listTagsWithCounts(owner: DreamOwner): Promise<TagCountDto[]> {
    const db = await getDb();
    const query = `
      SELECT t.tag, COUNT(*)::int AS count
      FROM dreamdis_dream_tags t
      JOIN dreamdis_dreams d ON d.id = t.dream_id
      WHERE ${ownershipSql(1, 2, "d")}
      GROUP BY t.tag
      ORDER BY count DESC, t.tag ASC
    `;
    const rows = await db.unsafe(query, [owner.userId || null, owner.deviceId || null] as any[]);
    return rows.map((r: any) => ({ tag: String(r.tag), count: Number(r.count) }));
  },

  async getDreamStats(owner: DreamOwner): Promise<DreamStatsDto> {
    const db = await getDb();
    const ownerParams = [owner.userId || null, owner.deviceId || null] as any[];

    const dreamRows = await db.unsafe(
      `SELECT d.id, d.mood, d.interpreter, d.created_at
       FROM dreamdis_dreams d
       WHERE ${ownershipSql(1, 2, "d")}`,
      ownerParams
    );

    const tagRows = await db.unsafe(
      `SELECT t.tag, COUNT(*)::int AS count
       FROM dreamdis_dream_tags t
       JOIN dreamdis_dreams d ON d.id = t.dream_id
       WHERE ${ownershipSql(1, 2, "d")}
       GROUP BY t.tag
       ORDER BY count DESC, t.tag ASC
       LIMIT 5`,
      ownerParams
    );

    const interpRows = await db.unsafe(
      `SELECT di.interpreter, COUNT(*)::int AS count
       FROM dreamdis_interpretations di
       JOIN dreamdis_dreams d ON d.id = di.dream_id
       WHERE ${ownershipSql(1, 2, "d")}
       GROUP BY di.interpreter`,
      ownerParams
    );

    const now = new Date();
    const currentYear = now.getUTCFullYear();
    const currentMonth = now.getUTCMonth();

    let thisMonth = 0;
    const moodDist = { good: 0, nightmare: 0, neutral: 0 };
    const timestamps: string[] = [];

    for (const r of dreamRows) {
      const iso = toIsoString(r.created_at);
      timestamps.push(iso);
      const dt = new Date(iso);
      if (dt.getUTCFullYear() === currentYear && dt.getUTCMonth() === currentMonth) {
        thisMonth++;
      }
      const mood = normalizeMood(r.mood);
      moodDist[mood]++;
    }

    const interpreterUsage: Record<string, number> = {};
    for (const r of interpRows) {
      if (isInterpreterId(r.interpreter)) {
        interpreterUsage[r.interpreter] = Number(r.count);
      }
    }

    return {
      total_dreams: dreamRows.length,
      this_month_dreams: thisMonth,
      streak_days: computeStreakDays(timestamps, now),
      mood_distribution: moodDist,
      top_tags: tagRows.map((r: any) => ({ tag: String(r.tag), count: Number(r.count) })),
      interpreter_usage: interpreterUsage,
    };
  },

  async createDream(
    owner: DreamOwner,
    input: {
      content: string;
      mood: Mood;
      tags: string[];
      interpreter?: InterpreterId | null;
    }
  ): Promise<DreamDto> {
    const db = await getDb();
    const effectiveDeviceId = owner.deviceId || (owner.userId ? `user:${owner.userId}` : "");
    if (!effectiveDeviceId) {
      throw new Error("Missing owner identity for createDream");
    }

    const uniqueTags = Array.from(new Set(input.tags));

    return db.begin(async (tx: any) => {
      const rows = await tx`
        INSERT INTO dreamdis_dreams (device_id, user_id, content, interpreter, mood)
        VALUES (${effectiveDeviceId}, ${owner.userId || null}, ${input.content}, ${input.interpreter || null}, ${input.mood})
        RETURNING id, content, mood, interpreter, interpretation, created_at, updated_at
      `;
      const created = rows[0];

      if (uniqueTags.length > 0) {
        const tagRows = uniqueTags.map((tag) => ({
          dream_id: Number(created.id),
          tag,
          is_custom: !PRESET_TAGS.has(tag),
        }));
        await tx`
          INSERT INTO dreamdis_dream_tags ${tx(tagRows, "dream_id", "tag", "is_custom")}
          ON CONFLICT (dream_id, tag) DO NOTHING
        `;
      }

      return mapDreamRow(
        { ...created, tags: uniqueTags, interpretations: [] },
        true
      );
    });
  },

  async findDreamByContent(
    owner: DreamOwner,
    input: { content: string; interpreter?: InterpreterId }
  ): Promise<DreamDto | null> {
    const db = await getDb();
    const q = buildFindDreamByContent({
      owner,
      content: input.content,
      interpreter: input.interpreter,
    });
    const rows = await db.unsafe(q.text, q.params as any[]);
    if (!rows[0]) return null;
    return this.getDreamById(Number(rows[0].id), owner);
  },

  async getDreamById(id: number, owner: DreamOwner): Promise<DreamDto | null> {
    const db = await getDb();
    const query = `
      SELECT
        d.id, d.content, d.mood, d.interpreter, d.interpretation, d.created_at, d.updated_at,
        COALESCE(
          (SELECT jsonb_agg(t.tag ORDER BY t.id)
           FROM dreamdis_dream_tags t
           WHERE t.dream_id = d.id),
          '[]'::jsonb
        ) AS tags,
        COALESCE(
          (SELECT jsonb_agg(
            jsonb_build_object(
              'interpreter', di.interpreter,
              'interpretation', di.interpretation,
              'mode', di.mode,
              'updated_at', di.updated_at
            )
            ORDER BY di.updated_at DESC
          )
          FROM dreamdis_interpretations di
          WHERE di.dream_id = d.id),
          '[]'::jsonb
        ) AS interpretations
      FROM dreamdis_dreams d
      WHERE d.id = $1
        AND ${ownershipSql(2, 3, "d")}
      LIMIT 1
    `;
    const rows = await db.unsafe(query, [id, owner.userId || null, owner.deviceId || null] as any[]);
    if (!rows[0]) return null;
    return mapDreamRow(rows[0], true);
  },

  async updateDream(
    id: number,
    owner: DreamOwner,
    patch: {
      content?: string;
      mood?: Mood;
      tags?: string[];
      interpreter?: InterpreterId | null;
    }
  ): Promise<DreamDto | null> {
    const db = await getDb();
    const updates: Record<string, unknown> = {};
    if (patch.content !== undefined) updates.content = patch.content;
    if (patch.mood !== undefined) updates.mood = patch.mood;
    if (patch.interpreter !== undefined) updates.interpreter = patch.interpreter;

    const updatedId = await db.begin(async (tx: any) => {
      const check = buildFindDreamByIdForUser(id, owner.userId, owner.deviceId);
      const existing = await tx.unsafe(check.text, check.params as any[]);
      if (!existing[0]) return null;

      const updateQuery = buildUpdateDream(id, updates, owner);
      if (updateQuery) {
        const res = await tx.unsafe(updateQuery.text, updateQuery.params as any[]);
        if (!res[0]) return null;
      } else if (patch.tags !== undefined) {
        await tx`UPDATE dreamdis_dreams SET updated_at = NOW() WHERE id = ${id}`;
      }

      if (patch.tags !== undefined) {
        await tx`DELETE FROM dreamdis_dream_tags WHERE dream_id = ${id}`;
        const uniqueTags = Array.from(new Set(patch.tags));
        if (uniqueTags.length > 0) {
          const tagRows = uniqueTags.map((tag) => ({
            dream_id: id,
            tag,
            is_custom: !PRESET_TAGS.has(tag),
          }));
          await tx`
            INSERT INTO dreamdis_dream_tags ${tx(tagRows, "dream_id", "tag", "is_custom")}
            ON CONFLICT (dream_id, tag) DO NOTHING
          `;
        }
      }

      return id;
    });

    if (updatedId === null) return null;
    return this.getDreamById(updatedId, owner);
  },

  async deleteDream(id: number, owner: DreamOwner): Promise<boolean> {
    const db = await getDb();
    const q = buildDeleteDream(id, owner);
    const result = await db.unsafe(q.text, q.params as any[]);
    return result.count > 0;
  },

  async listMessages(
    dreamId: number,
    owner: DreamOwner,
    interpreter?: InterpreterId
  ): Promise<MessageDto[] | null> {
    const db = await getDb();
    const check = buildFindDreamByIdForUser(dreamId, owner.userId, owner.deviceId);
    const owned = await db.unsafe(check.text, check.params as any[]);
    if (!owned[0]) return null;

    const rows = interpreter
      ? await db`
          SELECT id, dream_id, interpreter, role, content, created_at
          FROM dreamdis_messages
          WHERE dream_id = ${dreamId} AND interpreter = ${interpreter}
          ORDER BY created_at ASC, id ASC
        `
      : await db`
          SELECT id, dream_id, interpreter, role, content, created_at
          FROM dreamdis_messages
          WHERE dream_id = ${dreamId}
          ORDER BY created_at ASC, id ASC
        `;

    return rows.map((r: any) => ({
      id: Number(r.id),
      dream_id: Number(r.dream_id),
      interpreter: isInterpreterId(r.interpreter) ? r.interpreter : "freud",
      role: r.role === "assistant" ? "assistant" : "user",
      content: String(r.content),
      created_at: toIsoString(r.created_at),
    }));
  },

  async saveInterpretationResult(
    dreamId: number,
    owner: DreamOwner,
    input: {
      interpreter: InterpreterId;
      mode: InterpretationMode;
      dreamContent: string;
      assistantContent: string;
      regenerate: boolean;
    }
  ): Promise<void> {
    const db = await getDb();
    await db.begin(async (tx: any) => {
      const check = buildFindDreamByIdForUser(dreamId, owner.userId, owner.deviceId);
      const owned = await tx.unsafe(check.text, check.params as any[]);
      if (!owned[0]) return;

      if (input.regenerate) {
        await tx`
          DELETE FROM dreamdis_messages
          WHERE dream_id = ${dreamId} AND interpreter = ${input.interpreter}
        `;
      }

      // 幂等保护：仅当该解梦师尚无首条消息时才写入初始梦境 user 消息
      const existingMsgs = await tx`
        SELECT id FROM dreamdis_messages
        WHERE dream_id = ${dreamId} AND interpreter = ${input.interpreter}
        LIMIT 1
      `;
      if (existingMsgs.length === 0) {
        await tx`
          INSERT INTO dreamdis_messages (dream_id, interpreter, role, content)
          VALUES (${dreamId}, ${input.interpreter}, 'user', ${input.dreamContent})
        `;
      }

      await tx`
        INSERT INTO dreamdis_messages (dream_id, interpreter, role, content)
        VALUES (${dreamId}, ${input.interpreter}, 'assistant', ${input.assistantContent})
      `;

      await tx`
        INSERT INTO dreamdis_interpretations (dream_id, interpreter, interpretation, mode, updated_at)
        VALUES (${dreamId}, ${input.interpreter}, ${input.assistantContent}, ${input.mode}, NOW())
        ON CONFLICT (dream_id, interpreter)
        DO UPDATE SET
          interpretation = EXCLUDED.interpretation,
          mode = EXCLUDED.mode,
          updated_at = NOW()
      `;

      await tx`
        UPDATE dreamdis_dreams
        SET interpreter = ${input.interpreter},
            interpretation = ${input.assistantContent},
            updated_at = NOW()
        WHERE id = ${dreamId}
      `;
    });
  },

  async saveChatTurn(
    dreamId: number,
    owner: DreamOwner,
    input: {
      interpreter: InterpreterId;
      userContent: string;
      assistantContent: string;
    }
  ): Promise<void> {
    const db = await getDb();
    await db.begin(async (tx: any) => {
      const check = buildFindDreamByIdForUser(dreamId, owner.userId, owner.deviceId);
      const owned = await tx.unsafe(check.text, check.params as any[]);
      if (!owned[0]) return;

      await tx`
        INSERT INTO dreamdis_messages (dream_id, interpreter, role, content)
        VALUES
          (${dreamId}, ${input.interpreter}, 'user', ${input.userContent}),
          (${dreamId}, ${input.interpreter}, 'assistant', ${input.assistantContent})
      `;

      await tx`
        UPDATE dreamdis_dreams
        SET updated_at = NOW()
        WHERE id = ${dreamId}
      `;
    });
  },
};

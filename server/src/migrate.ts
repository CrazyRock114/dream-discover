import postgres from "postgres";

/**
 * Dream Discover v2 数据库迁移脚本（幂等、兼容 Supabase 与纯 Postgres / PGlite）
 *
 * 分两批执行：
 * 1. MIGRATION_SQL —— 表结构、升级列、回填、复合索引与条件外键
 * 2. RLS_SQL       —— 全部 8 张表行级安全 + 回收 anon/authenticated 权限
 */

export const MIGRATION_SQL = `
-- 1. 本地用户映射表（替代 Supabase auth.admin.listUsers() 50 人分页限制）
CREATE TABLE IF NOT EXISTS dreamdis_users (
  id UUID PRIMARY KEY,
  email VARCHAR(255) UNIQUE NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- 2. 匿名设备凭据表（服务端签发高熵 device_token，仅存 SHA-256 哈希）
CREATE TABLE IF NOT EXISTS dreamdis_devices (
  device_id VARCHAR(64) PRIMARY KEY,
  token_hash VARCHAR(64) UNIQUE NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- 3. 梦境主表
CREATE TABLE IF NOT EXISTS dreamdis_dreams (
  id SERIAL PRIMARY KEY,
  device_id VARCHAR(64) NOT NULL,
  user_id UUID,
  content TEXT NOT NULL,
  audio_key VARCHAR(512),
  interpreter VARCHAR(20),
  interpretation TEXT,
  mood VARCHAR(20) NOT NULL DEFAULT 'neutral',
  created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

ALTER TABLE dreamdis_dreams ADD COLUMN IF NOT EXISTS user_id UUID;
ALTER TABLE dreamdis_dreams ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL;
UPDATE dreamdis_dreams SET mood = 'nightmare' WHERE mood = 'bad';
UPDATE dreamdis_dreams SET mood = 'neutral' WHERE mood IS NULL OR mood NOT IN ('good', 'nightmare', 'neutral');
ALTER TABLE dreamdis_dreams ALTER COLUMN mood SET DEFAULT 'neutral';

-- 仅当 Supabase auth.users 存在时条件挂载外键（纯 Postgres / PGlite 亦可顺畅建表）
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'auth' AND table_name = 'users'
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'dreamdis_dreams_user_id_fkey'
    ) THEN
      ALTER TABLE dreamdis_dreams
        ADD CONSTRAINT dreamdis_dreams_user_id_fkey
        FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;
    END IF;
  END IF;
END $$;

-- 4. 梦境标签表
CREATE TABLE IF NOT EXISTS dreamdis_dream_tags (
  id SERIAL PRIMARY KEY,
  dream_id INTEGER NOT NULL REFERENCES dreamdis_dreams(id) ON DELETE CASCADE,
  tag VARCHAR(50) NOT NULL,
  is_custom BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- 清理历史重复标签后再建唯一索引
DELETE FROM dreamdis_dream_tags a
USING dreamdis_dream_tags b
WHERE a.id > b.id AND a.dream_id = b.dream_id AND a.tag = b.tag;

-- 5. 1 梦多解梦师解读表
CREATE TABLE IF NOT EXISTS dreamdis_interpretations (
  id SERIAL PRIMARY KEY,
  dream_id INTEGER NOT NULL REFERENCES dreamdis_dreams(id) ON DELETE CASCADE,
  interpreter VARCHAR(20) NOT NULL,
  interpretation TEXT NOT NULL,
  mode VARCHAR(20) NOT NULL DEFAULT 'detailed',
  created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
  UNIQUE (dream_id, interpreter)
);

-- 幂等回填历史单解读数据
INSERT INTO dreamdis_interpretations (dream_id, interpreter, interpretation, mode, created_at, updated_at)
SELECT id, interpreter, interpretation, 'detailed', created_at, COALESCE(updated_at, created_at)
FROM dreamdis_dreams
WHERE interpreter IS NOT NULL
  AND interpretation IS NOT NULL
  AND interpretation <> ''
ON CONFLICT (dream_id, interpreter) DO NOTHING;

-- 6. 对话消息表（按 dream_id + interpreter 隔离多解梦师会话）
CREATE TABLE IF NOT EXISTS dreamdis_messages (
  id SERIAL PRIMARY KEY,
  dream_id INTEGER NOT NULL REFERENCES dreamdis_dreams(id) ON DELETE CASCADE,
  interpreter VARCHAR(20) NOT NULL DEFAULT 'freud',
  role VARCHAR(20) NOT NULL,
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

ALTER TABLE dreamdis_messages ADD COLUMN IF NOT EXISTS interpreter VARCHAR(20);
UPDATE dreamdis_messages m
SET interpreter = COALESCE(d.interpreter, 'freud')
FROM dreamdis_dreams d
WHERE m.dream_id = d.id AND m.interpreter IS NULL;
UPDATE dreamdis_messages SET interpreter = 'freud' WHERE interpreter IS NULL;
ALTER TABLE dreamdis_messages ALTER COLUMN interpreter SET DEFAULT 'freud';
ALTER TABLE dreamdis_messages ALTER COLUMN interpreter SET NOT NULL;

-- 7. 邮箱 OTP 验证码表（仅存 HMAC-SHA256 哈希与尝试次数）
CREATE TABLE IF NOT EXISTS dreamdis_auth_codes (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL,
  code_hash VARCHAR(64),
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

ALTER TABLE dreamdis_auth_codes ADD COLUMN IF NOT EXISTS code_hash VARCHAR(64);
ALTER TABLE dreamdis_auth_codes ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'dreamdis_auth_codes' AND column_name = 'code'
  ) THEN
    ALTER TABLE dreamdis_auth_codes ALTER COLUMN code DROP NOT NULL;
  END IF;
END $$;
DELETE FROM dreamdis_auth_codes WHERE code_hash IS NULL OR expires_at <= NOW();

-- 8. 会话表（仅存 SHA-256 token_hash，不存明文 token）
CREATE TABLE IF NOT EXISTS dreamdis_sessions (
  id SERIAL PRIMARY KEY,
  token_hash VARCHAR(64) UNIQUE,
  user_id UUID NOT NULL,
  email VARCHAR(255) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

ALTER TABLE dreamdis_sessions ADD COLUMN IF NOT EXISTS token_hash VARCHAR(64);
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'dreamdis_sessions' AND column_name = 'token'
  ) THEN
    ALTER TABLE dreamdis_sessions ALTER COLUMN token DROP NOT NULL;
  END IF;
END $$;
-- 清理历史明文会话与已过期会话，强制重新登录获取哈希会话
DELETE FROM dreamdis_sessions WHERE token_hash IS NULL OR expires_at <= NOW();

-- 9. 索引与唯一约束
CREATE INDEX IF NOT EXISTS dreamdis_dreams_created_at_idx ON dreamdis_dreams(created_at DESC);
CREATE INDEX IF NOT EXISTS dreamdis_dreams_interpreter_idx ON dreamdis_dreams(interpreter);
CREATE INDEX IF NOT EXISTS dreamdis_dreams_device_id_idx ON dreamdis_dreams(device_id);
CREATE INDEX IF NOT EXISTS dreamdis_dreams_user_id_idx ON dreamdis_dreams(user_id);
CREATE INDEX IF NOT EXISTS dreamdis_dreams_mood_idx ON dreamdis_dreams(mood);
CREATE INDEX IF NOT EXISTS dreamdis_dreams_device_created_id_idx ON dreamdis_dreams(device_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS dreamdis_dreams_user_created_id_idx ON dreamdis_dreams(user_id, created_at DESC, id DESC);

CREATE UNIQUE INDEX IF NOT EXISTS dreamdis_dream_tags_dream_tag_uidx ON dreamdis_dream_tags(dream_id, tag);
CREATE INDEX IF NOT EXISTS dreamdis_dream_tags_dream_id_idx ON dreamdis_dream_tags(dream_id);
CREATE INDEX IF NOT EXISTS dreamdis_dream_tags_tag_dream_idx ON dreamdis_dream_tags(tag, dream_id);

CREATE INDEX IF NOT EXISTS dreamdis_interpretations_dream_updated_idx ON dreamdis_interpretations(dream_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS dreamdis_interpretations_interpreter_idx ON dreamdis_interpretations(interpreter);

CREATE INDEX IF NOT EXISTS dreamdis_messages_dream_id_idx ON dreamdis_messages(dream_id);
CREATE INDEX IF NOT EXISTS dreamdis_messages_dream_interp_created_idx ON dreamdis_messages(dream_id, interpreter, created_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS dreamdis_auth_codes_email_created_idx ON dreamdis_auth_codes(email, created_at DESC);
CREATE INDEX IF NOT EXISTS dreamdis_auth_codes_expires_at_idx ON dreamdis_auth_codes(expires_at);

DROP INDEX IF EXISTS dreamdis_sessions_token_idx;
CREATE UNIQUE INDEX IF NOT EXISTS dreamdis_sessions_token_hash_uidx ON dreamdis_sessions(token_hash) WHERE token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS dreamdis_sessions_user_id_idx ON dreamdis_sessions(user_id);
CREATE INDEX IF NOT EXISTS dreamdis_sessions_expires_at_idx ON dreamdis_sessions(expires_at);
`;

/**
 * 行级安全与角色收口策略：
 * - 全部 8 张表开启 RLS 并默认 deny-all（仅服务端直连角色 postgres / service_role 可读写）
 * - 删除全部旧的 USING (true) 及客户端策略
 * - 条件执行 REVOKE ALL ... FROM anon, authenticated（兼容无 Supabase 角色的纯 Postgres/PGlite）
 */
export const RLS_SQL = `
ALTER TABLE dreamdis_dreams ENABLE ROW LEVEL SECURITY;
ALTER TABLE dreamdis_dream_tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE dreamdis_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE dreamdis_interpretations ENABLE ROW LEVEL SECURITY;
ALTER TABLE dreamdis_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE dreamdis_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE dreamdis_auth_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE dreamdis_sessions ENABLE ROW LEVEL SECURITY;

-- 删除所有旧版宽松/直连策略
DROP POLICY IF EXISTS dreams_select_all ON dreamdis_dreams;
DROP POLICY IF EXISTS dreams_insert_all ON dreamdis_dreams;
DROP POLICY IF EXISTS dreams_update_all ON dreamdis_dreams;
DROP POLICY IF EXISTS dreams_delete_all ON dreamdis_dreams;
DROP POLICY IF EXISTS dreams_own_select ON dreamdis_dreams;
DROP POLICY IF EXISTS dreams_own_insert ON dreamdis_dreams;
DROP POLICY IF EXISTS dreams_own_update ON dreamdis_dreams;
DROP POLICY IF EXISTS dreams_own_delete ON dreamdis_dreams;
DROP POLICY IF EXISTS messages_select_all ON dreamdis_messages;
DROP POLICY IF EXISTS messages_insert_all ON dreamdis_messages;
DROP POLICY IF EXISTS messages_own_all ON dreamdis_messages;
DROP POLICY IF EXISTS dream_tags_select_all ON dreamdis_dream_tags;
DROP POLICY IF EXISTS dream_tags_insert_all ON dreamdis_dream_tags;
DROP POLICY IF EXISTS dream_tags_delete_all ON dreamdis_dream_tags;
DROP POLICY IF EXISTS dream_tags_own_all ON dreamdis_dream_tags;

-- 8 张表统一仅允许后端服务角色访问，彻底封堵 PostgREST anon/authenticated 越权路径
DROP POLICY IF EXISTS dreams_service_all ON dreamdis_dreams;
CREATE POLICY dreams_service_all ON dreamdis_dreams FOR ALL
  USING (current_user IN ('postgres', 'service_role'))
  WITH CHECK (current_user IN ('postgres', 'service_role'));

DROP POLICY IF EXISTS dream_tags_service_only ON dreamdis_dream_tags;
CREATE POLICY dream_tags_service_only ON dreamdis_dream_tags FOR ALL
  USING (current_user IN ('postgres', 'service_role'))
  WITH CHECK (current_user IN ('postgres', 'service_role'));

DROP POLICY IF EXISTS messages_service_only ON dreamdis_messages;
CREATE POLICY messages_service_only ON dreamdis_messages FOR ALL
  USING (current_user IN ('postgres', 'service_role'))
  WITH CHECK (current_user IN ('postgres', 'service_role'));

DROP POLICY IF EXISTS interpretations_service_only ON dreamdis_interpretations;
CREATE POLICY interpretations_service_only ON dreamdis_interpretations FOR ALL
  USING (current_user IN ('postgres', 'service_role'))
  WITH CHECK (current_user IN ('postgres', 'service_role'));

DROP POLICY IF EXISTS devices_service_only ON dreamdis_devices;
CREATE POLICY devices_service_only ON dreamdis_devices FOR ALL
  USING (current_user IN ('postgres', 'service_role'))
  WITH CHECK (current_user IN ('postgres', 'service_role'));

DROP POLICY IF EXISTS users_service_only ON dreamdis_users;
CREATE POLICY users_service_only ON dreamdis_users FOR ALL
  USING (current_user IN ('postgres', 'service_role'))
  WITH CHECK (current_user IN ('postgres', 'service_role'));

DROP POLICY IF EXISTS auth_codes_service_only ON dreamdis_auth_codes;
CREATE POLICY auth_codes_service_only ON dreamdis_auth_codes FOR ALL
  USING (current_user IN ('postgres', 'service_role'))
  WITH CHECK (current_user IN ('postgres', 'service_role'));

DROP POLICY IF EXISTS sessions_service_only ON dreamdis_sessions;
CREATE POLICY sessions_service_only ON dreamdis_sessions FOR ALL
  USING (current_user IN ('postgres', 'service_role'))
  WITH CHECK (current_user IN ('postgres', 'service_role'));

-- 回收 PostgREST 客户端角色的表级权限（仅当角色存在时执行，兼容本地/PGlite）
DO $$
DECLARE
  role_name TEXT;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format(
        'REVOKE ALL ON TABLE dreamdis_dreams, dreamdis_dream_tags, dreamdis_messages, dreamdis_interpretations, dreamdis_devices, dreamdis_users, dreamdis_auth_codes, dreamdis_sessions FROM %I',
        role_name
      );
    END IF;
  END LOOP;
END $$;

-- 通知 PostgREST 刷新 schema cache
NOTIFY pgrst, 'reload schema';
`;

async function connect(dbUrl: string) {
  const options: Record<string, unknown> = {
    // Supabase PgBouncer (port 6543) 不支持 prepared statements
    prepare: false,
    max: 1,
    connect_timeout: 15,
    idle_timeout: 10,
  };
  if (dbUrl.includes("sslmode=require") || dbUrl.includes("supabase.com") || dbUrl.includes("pooler.supabase.com")) {
    options.ssl = "require";
  }
  return postgres(dbUrl, options);
}

/**
 * 执行数据库迁移：
 * - 无 DATABASE_URL 时跳过（允许本地无库启动探活）
 * - 有 DATABASE_URL 时任一阶段失败直接抛错（fail-fast，避免带病实例承接流量）
 */
export async function runMigration(): Promise<void> {
  const dbUrl = process.env.DATABASE_URL || process.env.PGDATABASE_URL;
  if (!dbUrl) {
    console.log("[migrate] No DATABASE_URL found, skipping migration");
    return;
  }

  console.log("[migrate] Running database migration...");
  let sql: ReturnType<typeof postgres> | null = null;

  try {
    sql = await connect(dbUrl);

    await sql.unsafe(MIGRATION_SQL);
    console.log("[migrate] Schema migration completed successfully");

    await sql.unsafe(RLS_SQL);
    console.log("[migrate] RLS policies & role revocations applied successfully");

    try {
      const [roleInfo] = await sql.unsafe(
        `SELECT current_user AS role,
                r.rolbypassrls AS bypass_rls,
                (SELECT count(*)::int FROM pg_class c
                   JOIN pg_roles o ON o.oid = c.relowner
                  WHERE c.relname = 'dreamdis_dreams' AND o.rolname = current_user) AS is_owner
           FROM pg_roles r WHERE r.rolname = current_user`
      );
      console.log(
        `[migrate] DB role=${roleInfo?.role} bypass_rls=${roleInfo?.bypass_rls} is_table_owner=${roleInfo?.is_owner}`
      );
    } catch (err: any) {
      console.warn("[migrate] Could not read DB role info:", err?.message);
    }
  } catch (err: any) {
    console.error("[migrate] Migration FAILED:", err?.message);
    throw err;
  } finally {
    if (sql) {
      await sql.end({ timeout: 5 });
    }
  }
}

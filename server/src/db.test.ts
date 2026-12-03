import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  ownershipSql,
  buildFindDreamByIdForUser,
  buildFindDreamByContent,
  buildUpdateDream,
  buildDeleteDream,
  parseCursor,
  formatCursor,
  computeStreakDays,
  normalizeMood,
  escapeLikePattern,
} from "./db.js";
import { MIGRATION_SQL, RLS_SQL } from "./migrate.js";
import { normalizeEndpoint } from "./r2-storage.js";
import {
  generateOtpCode,
  hashAuthCode,
  timingSafeHexEqual,
  sha256Hex,
} from "./crypto-utils.js";

describe("ownershipSql & SQL builders（防越权与防列注入）", () => {
  test("ownershipSql 对匿名分支强制限定 user_id IS NULL，阻止已绑定记录被旧 device_id 越权", () => {
    const clause = ownershipSql(2, 3);
    assert.match(clause, /\$2::uuid IS NOT NULL AND user_id = \$2::uuid/);
    assert.match(clause, /user_id IS NULL AND \$3::text IS NOT NULL AND device_id = \$3::text/);

    const aliased = ownershipSql(1, 2, "d");
    assert.match(aliased, /d\.user_id = \$1::uuid/);
    assert.match(aliased, /d\.user_id IS NULL AND \$2::text IS NOT NULL AND d\.device_id = \$2::text/);
  });

  test("buildFindDreamByIdForUser 不返回 device_id 列且带归属条件", () => {
    const q = buildFindDreamByIdForUser(42, null, "dev-123");
    assert.ok(!q.text.includes("device_id,"), "SELECT 列表不应暴露 device_id");
    assert.ok(q.text.includes("user_id IS NULL AND $3::text IS NOT NULL AND device_id = $3::text"));
    assert.deepEqual(q.params, [42, null, "dev-123"]);
  });

  test("buildFindDreamByContent 同时支持多解梦师表关联匹配", () => {
    const q = buildFindDreamByContent({
      owner: { userId: "11111111-1111-1111-1111-111111111111", deviceId: null },
      content: "梦见大海",
      interpreter: "jung",
    });
    assert.ok(q.text.includes("dreamdis_interpretations"));
    assert.deepEqual(q.params, ["11111111-1111-1111-1111-111111111111", null, "梦见大海", "jung"]);
  });

  test("buildUpdateDream 严格白名单过滤列名，忽略注入键与敏感列", () => {
    const q = buildUpdateDream(
      7,
      {
        mood: "good",
        user_id: "attacker-uuid",
        device_id: "hijacked",
        "content = 'x'; DROP TABLE dreamdis_dreams; --": "pwn",
      },
      { userId: "u-1", deviceId: "d-1" }
    );
    assert.ok(q !== null);
    assert.ok(q!.text.includes("mood = $1"));
    assert.ok(q!.text.includes("updated_at = NOW()"));
    assert.ok(!q!.text.includes("DROP TABLE"));
    assert.ok(!q!.text.includes("SET user_id"));
    assert.ok(!q!.text.includes("SET device_id"));
    assert.deepEqual(q!.params, ["good", 7, "u-1", "d-1"]);
  });

  test("buildUpdateDream 无有效白名单列时返回 null", () => {
    const q = buildUpdateDream(7, { user_id: "evil" }, { userId: "u-1" });
    assert.equal(q, null);
  });

  test("buildDeleteDream 绑定严格归属条件", () => {
    const q = buildDeleteDream(99, { userId: null, deviceId: "dev-abc" });
    assert.ok(q.text.includes("DELETE FROM dreamdis_dreams"));
    assert.ok(q.text.includes("user_id IS NULL"));
    assert.deepEqual(q.params, [99, null, "dev-abc"]);
  });
});

describe("Keyset 游标、Streak 计算与辅助工具", () => {
  test("formatCursor / parseCursor 往返一致并拒绝非法游标", () => {
    const cursor = formatCursor("2026-05-01T12:34:56.789Z", 42);
    assert.equal(cursor, "2026-05-01T12:34:56.789Z_42");
    assert.deepEqual(parseCursor(cursor), {
      createdAt: "2026-05-01T12:34:56.789Z",
      id: 42,
    });

    assert.equal(parseCursor("invalid"), null);
    assert.equal(parseCursor("not-a-date_10"), null);
    assert.equal(parseCursor("2026-05-01T00:00:00.000Z_-5"), null);
    assert.equal(parseCursor("2026-05-01T00:00:00.000Z_0"), null);
    assert.equal(parseCursor("2026-05-01T00:00:00.000Z_1;DROP"), null);
  });

  test("computeStreakDays 正确计算连续天（含今日、昨日延续及断档清零）", () => {
    const now = new Date("2026-05-10T10:00:00.000Z");

    assert.equal(computeStreakDays([], now), 0);

    // 连续 3 天（含同天多条去重）
    assert.equal(
      computeStreakDays(
        [
          "2026-05-10T01:00:00.000Z",
          "2026-05-10T08:00:00.000Z",
          "2026-05-09T22:00:00.000Z",
          "2026-05-08T12:00:00.000Z",
          "2026-05-06T12:00:00.000Z",
        ],
        now
      ),
      3
    );

    // 今天尚未记录，但昨天和前天连续 -> 保持 2 天
    assert.equal(
      computeStreakDays(["2026-05-09T18:00:00.000Z", "2026-05-08T09:00:00.000Z"], now),
      2
    );

    // 最近一次在前天 -> 已断档归零
    assert.equal(computeStreakDays(["2026-05-08T09:00:00.000Z"], now), 0);
  });

  test("normalizeMood 将历史 bad 归一化为 nightmare，空值归为 neutral", () => {
    assert.equal(normalizeMood("good"), "good");
    assert.equal(normalizeMood("nightmare"), "nightmare");
    assert.equal(normalizeMood("bad"), "nightmare");
    assert.equal(normalizeMood(null), "neutral");
    assert.equal(normalizeMood("unknown"), "neutral");
  });

  test("escapeLikePattern 正确转义 LIKE 通配符", () => {
    assert.equal(escapeLikePattern("100%_test\\a"), "100\\%\\_test\\\\a");
  });

  test("r2-storage normalizeEndpoint 对空串返回空串（修复假真值 Bug）", () => {
    assert.equal(normalizeEndpoint(""), "");
    assert.equal(normalizeEndpoint("   "), "");
    assert.equal(normalizeEndpoint("abc.r2.cloudflarestorage.com/"), "https://abc.r2.cloudflarestorage.com");
  });

  test("crypto-utils OTP 6位范围与 HMAC 恒定时间校验", () => {
    for (let i = 0; i < 20; i++) {
      const code = generateOtpCode();
      assert.match(code, /^\d{6}$/);
    }
    const h1 = hashAuthCode("Alice@Example.com", "123456");
    const h2 = hashAuthCode("  alice@example.com ", "123456");
    const h3 = hashAuthCode("alice@example.com", "654321");
    assert.equal(timingSafeHexEqual(h1, h2), true);
    assert.equal(timingSafeHexEqual(h1, h3), false);
    assert.equal(timingSafeHexEqual(h1, "not-hex"), false);
    assert.equal(sha256Hex("abc").length, 64);
  });
});

describe("MIGRATION_SQL & RLS_SQL 安全与兼容核查", () => {
  const allTables = [
    "dreamdis_dreams",
    "dreamdis_dream_tags",
    "dreamdis_messages",
    "dreamdis_interpretations",
    "dreamdis_devices",
    "dreamdis_users",
    "dreamdis_auth_codes",
    "dreamdis_sessions",
  ];

  test("全部 8 张表均在 MIGRATION_SQL 中定义，且具备关键新列与复合索引", () => {
    for (const table of allTables) {
      assert.ok(
        MIGRATION_SQL.includes(`CREATE TABLE IF NOT EXISTS ${table}`),
        `Missing table creation for ${table}`
      );
    }
    assert.ok(MIGRATION_SQL.includes("token_hash VARCHAR(64)"));
    assert.ok(MIGRATION_SQL.includes("code_hash VARCHAR(64)"));
    assert.ok(MIGRATION_SQL.includes("attempts INTEGER NOT NULL DEFAULT 0"));
    assert.ok(MIGRATION_SQL.includes("dreamdis_dreams_user_created_id_idx"));
    assert.ok(MIGRATION_SQL.includes("dreamdis_messages_dream_interp_created_idx"));
    assert.ok(MIGRATION_SQL.includes("dreamdis_dream_tags_dream_tag_uidx"));
    assert.ok(MIGRATION_SQL.includes("dreamdis_sessions_expires_at_idx"));
    // 条件挂载 auth.users 外键，确保纯 Postgres/PGlite 不报错
    assert.ok(MIGRATION_SQL.includes("table_schema = 'auth' AND table_name = 'users'"));
  });

  test("RLS_SQL 对全部 8 张表开启 RLS、零 USING(true) 并条件回收 anon/authenticated 权限", () => {
    for (const table of allTables) {
      assert.ok(
        RLS_SQL.includes(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`),
        `Missing ENABLE ROW LEVEL SECURITY for ${table}`
      );
    }
    assert.ok(!/USING\s*\(\s*true\s*\)/i.test(RLS_SQL), "RLS_SQL 不得包含任何 USING (true)");
    assert.ok(!/WITH CHECK\s*\(\s*true\s*\)/i.test(RLS_SQL), "RLS_SQL 不得包含任何 WITH CHECK (true)");
    assert.ok(RLS_SQL.includes("DROP POLICY IF EXISTS dreams_select_all"));
    assert.ok(RLS_SQL.includes("REVOKE ALL ON TABLE"));
    assert.ok(RLS_SQL.includes("pg_roles WHERE rolname = role_name"));
  });
});

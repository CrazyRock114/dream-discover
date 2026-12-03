/**
 * Supabase Admin Client（惰性初始化）
 *
 * - 未配置 SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 时导入绝不崩溃
 * - 仅用于按需创建或同步 Supabase Auth 用户，彻底废除每次登录调用 listUsers()
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let cachedClient: SupabaseClient | null = null;
let cachedSignature = "";

export function isSupabaseConfigured(): boolean {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

export function getSupabaseAdmin(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL || "";
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!url || !serviceRoleKey) {
    return null;
  }

  const sig = `${url}|${serviceRoleKey.slice(0, 8)}`;
  if (!cachedClient || cachedSignature !== sig) {
    cachedClient = createClient(url, serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
    cachedSignature = sig;
  }

  return cachedClient;
}

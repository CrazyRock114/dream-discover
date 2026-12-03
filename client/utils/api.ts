import AsyncStorage from '@react-native-async-storage/async-storage';
import { createFormDataFile } from '@/utils';
import { getDeviceToken, refreshDeviceCredentials } from '@/hooks/useDeviceId';
import { secureStorage, invalidateDreamsCache } from '@/utils/storage';
import {
  DEFAULT_INTERPRETERS,
  isInterpreterId,
  normalizeMood,
  sanitizeErrorMessage,
  type DreamMood,
  type InterpretationMode,
  type InterpreterId,
  type InterpreterMeta,
} from '@/constants/dream';

export const BASE_URL = (process.env.EXPO_PUBLIC_BACKEND_BASE_URL || '').replace(/\/+$/, '');

export const AUTH_TOKEN_STORAGE_KEY = 'dreamdiscover_auth_token_v2';
export const LEGACY_AUTH_TOKEN_KEY = '@dreamdiscover:auth_token';

export interface DreamInterpretation {
  interpreter: InterpreterId;
  interpretation: string;
  mode: InterpretationMode;
  updated_at: string;
}

export interface Dream {
  id: number;
  content: string;
  mood: DreamMood | null;
  interpreter: InterpreterId | null;
  interpreters: InterpreterId[];
  interpretation: string | null;
  tags: string[];
  created_at: string;
  updated_at?: string;
  interpretations?: DreamInterpretation[];
}

export interface Message {
  id: number;
  dream_id: number;
  interpreter: InterpreterId;
  role: 'user' | 'assistant';
  content: string;
  created_at: string;
}

export interface DreamTagCount {
  tag: string;
  count: number;
}

export interface DreamStats {
  total_dreams: number;
  this_month_dreams: number;
  streak_days: number;
  mood_distribution: {
    good: number;
    nightmare: number;
    neutral: number;
  };
  top_tags: DreamTagCount[];
  interpreter_usage: Record<string, number>;
}

export interface DreamsListResponse {
  data: Dream[];
  next_cursor: string | null;
  has_more: boolean;
}

export interface AuthUser {
  id: string;
  email: string;
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

// ---------------- 会话过期事件监听 ----------------

type SessionExpiredListener = (message: string) => void;
const sessionExpiredListeners = new Set<SessionExpiredListener>();

export function onSessionExpired(listener: SessionExpiredListener): () => void {
  sessionExpiredListeners.add(listener);
  return () => {
    sessionExpiredListeners.delete(listener);
  };
}

export function notifySessionExpired(message = '登录已过期，请重新登录'): void {
  sessionExpiredListeners.forEach((listener) => {
    try {
      listener(message);
    } catch {
      // ignore listener errors
    }
  });
}

// ---------------- 跨端兼容超时 Fetch ----------------

export async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs: number = 20_000
): Promise<Response> {
  const controller = new AbortController();
  const externalSignal = options.signal;

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err: unknown) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new ApiError('请求超时，请检查网络后重试', 408, 'TIMEOUT');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

// ---------------- Token 与请求头 ----------------

let cachedAuthToken: string | null | undefined = undefined;

export function setMemoryAuthToken(token: string | null): void {
  cachedAuthToken = token;
}

export async function getStoredAuthToken(): Promise<string | null> {
  if (cachedAuthToken !== undefined) {
    return cachedAuthToken;
  }
  try {
    const v2 = await secureStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
    if (v2) {
      cachedAuthToken = v2;
      return v2;
    }
    const legacy = await AsyncStorage.getItem(LEGACY_AUTH_TOKEN_KEY);
    if (legacy) {
      const parsed = JSON.parse(legacy);
      if (typeof parsed === 'string' && parsed) {
        cachedAuthToken = parsed;
        await secureStorage.setItem(AUTH_TOKEN_STORAGE_KEY, parsed);
        await AsyncStorage.removeItem(LEGACY_AUTH_TOKEN_KEY);
        return parsed;
      }
    }
  } catch {
    // ignore storage read error
  }
  cachedAuthToken = null;
  return null;
}

export async function getHeaders(options?: {
  includeContentType?: boolean;
  skipDeviceToken?: boolean;
}): Promise<Record<string, string>> {
  const includeContentType = options?.includeContentType ?? true;
  const headers: Record<string, string> = {};

  if (includeContentType) {
    headers['Content-Type'] = 'application/json';
  }

  const authToken = await getStoredAuthToken();
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`;
  }

  if (!options?.skipDeviceToken) {
    const deviceToken = await getDeviceToken();
    if (deviceToken) {
      headers['x-device-token'] = deviceToken;
    }
  }

  return headers;
}

async function parseErrorResponse(res: Response, fallback: string): Promise<ApiError> {
  let rawMessage = '';
  let code: string | undefined;

  try {
    const body = await res.json();
    if (typeof body?.error === 'string') rawMessage = body.error;
    if (typeof body?.code === 'string') code = body.code;
  } catch {
    // ignore non-json error body
  }

  if (res.status === 401 && code === 'SESSION_EXPIRED') {
    return new ApiError('登录已过期，请重新登录', 401, 'SESSION_EXPIRED');
  }
  if (res.status === 401 && code === 'INVALID_DEVICE_TOKEN') {
    return new ApiError('设备会话已失效，正在重新连接', 401, 'INVALID_DEVICE_TOKEN');
  }
  if (res.status === 429) {
    return new ApiError(sanitizeErrorMessage(rawMessage, '操作太频繁，请稍后再试'), 429, code);
  }
  if (res.status >= 500) {
    return new ApiError(fallback, res.status, code);
  }

  return new ApiError(sanitizeErrorMessage(rawMessage, fallback), res.status, code);
}

/**
 * 统一鉴权请求封装：
 * - 自动携带 Authorization / x-device-token
 * - 遇 401 INVALID_DEVICE_TOKEN 自动刷新设备凭据并重试一次
 * - 遇 401 SESSION_EXPIRED 触发全局登出通知
 * - 所有异常统一脱敏为中文友好提示
 */
async function requestWithAuth(
  path: string,
  init: RequestInit,
  fallbackError: string,
  timeoutMs: number = 20_000,
  includeContentType: boolean = true
): Promise<Response> {
  const execute = async (allowRetry: boolean): Promise<Response> => {
    const headers = await getHeaders({ includeContentType });
    const mergedHeaders = {
      ...headers,
      ...(init.headers as Record<string, string> | undefined),
    };

    const res = await fetchWithTimeout(
      `${BASE_URL}${path}`,
      { ...init, headers: mergedHeaders },
      timeoutMs
    );

    if (!res.ok) {
      const apiErr = await parseErrorResponse(res, fallbackError);

      if (apiErr.code === 'INVALID_DEVICE_TOKEN' && allowRetry) {
        try {
          await refreshDeviceCredentials();
          return execute(false);
        } catch {
          throw new ApiError(fallbackError, 401, 'INVALID_DEVICE_TOKEN');
        }
      }

      if (apiErr.code === 'SESSION_EXPIRED') {
        notifySessionExpired(apiErr.message);
      }

      throw apiErr;
    }

    return res;
  };

  try {
    return await execute(true);
  } catch (err: unknown) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(sanitizeErrorMessage(err, fallbackError), 0);
  }
}

// ---------------- 数据归一化（兼容 v2 及旧结构） ----------------

function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const list: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      list.push(item.trim());
    } else if (item && typeof item === 'object' && typeof (item as { tag?: unknown }).tag === 'string') {
      const t = ((item as { tag: string }).tag || '').trim();
      if (t) list.push(t);
    }
  }
  return Array.from(new Set(list));
}

function normalizeInterpretations(raw: unknown): DreamInterpretation[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const result: DreamInterpretation[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (!isInterpreterId(rec.interpreter as string)) continue;
    result.push({
      interpreter: rec.interpreter as InterpreterId,
      interpretation: typeof rec.interpretation === 'string' ? rec.interpretation : '',
      mode: rec.mode === 'concise' ? 'concise' : 'detailed',
      updated_at: typeof rec.updated_at === 'string' ? rec.updated_at : new Date().toISOString(),
    });
  }
  return result;
}

export function normalizeDream(raw: unknown): Dream {
  const rec = (raw || {}) as Record<string, unknown>;
  const primaryInterpreter = isInterpreterId(rec.interpreter as string)
    ? (rec.interpreter as InterpreterId)
    : null;
  const interpretations = normalizeInterpretations(rec.interpretations);
  const interpretersSet = new Set<InterpreterId>();

  if (Array.isArray(rec.interpreters)) {
    for (const id of rec.interpreters) {
      if (isInterpreterId(id as string)) interpretersSet.add(id as InterpreterId);
    }
  }
  if (interpretations) {
    for (const interp of interpretations) {
      interpretersSet.add(interp.interpreter);
    }
  }
  if (primaryInterpreter) {
    interpretersSet.add(primaryInterpreter);
  }

  return {
    id: Number(rec.id),
    content: typeof rec.content === 'string' ? rec.content : '',
    mood: normalizeMood(rec.mood as string | null),
    interpreter: primaryInterpreter,
    interpreters: Array.from(interpretersSet),
    interpretation: typeof rec.interpretation === 'string' ? rec.interpretation : null,
    tags: normalizeTags(rec.tags),
    created_at: typeof rec.created_at === 'string' ? rec.created_at : new Date().toISOString(),
    updated_at: typeof rec.updated_at === 'string' ? rec.updated_at : undefined,
    interpretations,
  };
}

// ---------------- 解梦师元数据（带内存缓存 + fallback） ----------------

let cachedInterpreters: InterpreterMeta[] | null = null;

export function getCachedInterpreters(): InterpreterMeta[] {
  return cachedInterpreters || DEFAULT_INTERPRETERS;
}

export async function fetchInterpreters(force = false): Promise<InterpreterMeta[]> {
  if (cachedInterpreters && !force) {
    return cachedInterpreters;
  }
  try {
    const res = await fetchWithTimeout(`${BASE_URL}/api/v1/interpreters`, { method: 'GET' }, 10_000);
    if (!res.ok) {
      return DEFAULT_INTERPRETERS;
    }
    const payload = await res.json();
    const list = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : [];
    const normalized: InterpreterMeta[] = [];
    for (const raw of list) {
      if (!raw || typeof raw !== 'object' || !isInterpreterId(raw.id)) continue;
      const fallback = DEFAULT_INTERPRETERS.find((d) => d.id === raw.id)!;
      normalized.push({
        id: raw.id,
        name: typeof raw.name === 'string' ? raw.name : fallback.name,
        english_name:
          typeof raw.english_name === 'string'
            ? raw.english_name
            : typeof raw.name_en === 'string'
              ? raw.name_en
              : fallback.english_name,
        title: typeof raw.title === 'string' ? raw.title : fallback.title,
        tagline: typeof raw.tagline === 'string' ? raw.tagline : fallback.tagline,
        description: typeof raw.description === 'string' ? raw.description : fallback.description,
        style_tags: Array.isArray(raw.style_tags) && raw.style_tags.length > 0 ? raw.style_tags : fallback.style_tags,
        sample_excerpt: typeof raw.sample_excerpt === 'string' ? raw.sample_excerpt : fallback.sample_excerpt,
        accent_color: typeof raw.accent_color === 'string' ? raw.accent_color : fallback.accent_color,
        avatar_key: isInterpreterId(raw.avatar_key) ? raw.avatar_key : fallback.avatar_key,
        suggested_questions:
          Array.isArray(raw.suggested_questions) && raw.suggested_questions.length > 0
            ? raw.suggested_questions
            : fallback.suggested_questions,
      });
    }
    if (normalized.length > 0) {
      cachedInterpreters = normalized;
      return normalized;
    }
  } catch {
    // fall back to built-in metadata seamlessly
  }
  return DEFAULT_INTERPRETERS;
}

// ---------------- 梦境 CRUD / 搜索 / 标签 / 统计 / 导出 ----------------

export interface FetchDreamsParams {
  limit?: number;
  cursor?: string;
  mood?: DreamMood | '';
  tag?: string;
  q?: string;
  interpreter?: InterpreterId | '';
}

export async function fetchDreams(params: FetchDreamsParams = {}): Promise<DreamsListResponse> {
  const qs = new URLSearchParams({ limit: String(params.limit ?? 20) });
  if (params.cursor) qs.set('cursor', params.cursor);
  if (params.mood) qs.set('mood', params.mood);
  if (params.tag) qs.set('tag', params.tag);
  if (params.q && params.q.trim()) qs.set('q', params.q.trim());
  if (params.interpreter) qs.set('interpreter', params.interpreter);

  const res = await requestWithAuth(
    `/api/v1/dreams?${qs.toString()}`,
    { method: 'GET' },
    '加载梦境列表失败，请稍后重试'
  );
  const payload = await res.json();
  const rows = Array.isArray(payload?.data) ? payload.data.map(normalizeDream) : [];
  const nextCursor =
    typeof payload?.next_cursor === 'string'
      ? payload.next_cursor
      : typeof payload?.nextCursor === 'string'
        ? payload.nextCursor
        : null;
  const hasMore =
    typeof payload?.has_more === 'boolean' ? payload.has_more : Boolean(nextCursor);

  return {
    data: rows,
    next_cursor: nextCursor,
    has_more: hasMore,
  };
}

export async function fetchDreamTags(): Promise<DreamTagCount[]> {
  const res = await requestWithAuth(
    '/api/v1/dreams/tags',
    { method: 'GET' },
    '加载标签失败'
  );
  const payload = await res.json();
  const list = Array.isArray(payload?.data) ? payload.data : [];
  return list
    .filter((item: unknown) => item && typeof (item as { tag?: unknown }).tag === 'string')
    .map((item: { tag: string; count?: number }) => ({
      tag: item.tag,
      count: Number(item.count) || 0,
    }));
}

export async function fetchDreamStats(): Promise<DreamStats> {
  const res = await requestWithAuth(
    '/api/v1/dreams/stats',
    { method: 'GET' },
    '加载梦境统计失败'
  );
  const payload = await res.json();
  const data = payload?.data || {};
  return {
    total_dreams: Number(data.total_dreams) || 0,
    this_month_dreams: Number(data.this_month_dreams) || 0,
    streak_days: Number(data.streak_days) || 0,
    mood_distribution: {
      good: Number(data.mood_distribution?.good) || 0,
      nightmare: Number(data.mood_distribution?.nightmare) || 0,
      neutral: Number(data.mood_distribution?.neutral) || 0,
    },
    top_tags: Array.isArray(data.top_tags)
      ? data.top_tags.map((t: { tag: string; count?: number }) => ({
          tag: String(t.tag),
          count: Number(t.count) || 0,
        }))
      : [],
    interpreter_usage:
      data.interpreter_usage && typeof data.interpreter_usage === 'object'
        ? (data.interpreter_usage as Record<string, number>)
        : {},
  };
}

export async function exportDreams(
  format: 'json' | 'markdown'
): Promise<{ content: string; filename: string; mimeType: string }> {
  const res = await requestWithAuth(
    `/api/v1/dreams/export?format=${format}`,
    { method: 'GET' },
    '导出梦境日记失败，请稍后重试',
    30_000
  );
  const dateStamp = new Date().toISOString().slice(0, 10);
  if (format === 'markdown') {
    const content = await res.text();
    return {
      content,
      filename: `dreamdiscover-${dateStamp}.md`,
      mimeType: 'text/markdown;charset=utf-8',
    };
  }
  const jsonObj = await res.json();
  return {
    content: JSON.stringify(jsonObj, null, 2),
    filename: `dreamdiscover-${dateStamp}.json`,
    mimeType: 'application/json;charset=utf-8',
  };
}

export async function createDream(data: {
  content: string;
  mood?: DreamMood;
  tags?: string[];
  interpreter?: InterpreterId;
}): Promise<Dream> {
  const res = await requestWithAuth(
    '/api/v1/dreams',
    {
      method: 'POST',
      body: JSON.stringify(data),
    },
    '保存梦境失败，请重试'
  );
  const payload = await res.json();
  const dream = normalizeDream(payload?.data ?? payload);
  await invalidateDreamsCache();
  return dream;
}

export async function findDream(content: string, interpreter?: InterpreterId): Promise<Dream | null> {
  const res = await requestWithAuth(
    '/api/v1/dreams/find',
    {
      method: 'POST',
      body: JSON.stringify({ content: content.trim(), interpreter }),
    },
    '查找梦境记录失败'
  );
  const payload = await res.json();
  const raw = payload?.data !== undefined ? payload.data : payload;
  return raw ? normalizeDream(raw) : null;
}

export async function fetchDream(id: number): Promise<Dream> {
  const res = await requestWithAuth(
    `/api/v1/dreams/${id}`,
    { method: 'GET' },
    '加载梦境详情失败，请稍后重试'
  );
  const payload = await res.json();
  return normalizeDream(payload?.data ?? payload);
}

export async function updateDream(
  id: number,
  data: {
    content?: string;
    mood?: DreamMood;
    tags?: string[];
    interpreter?: InterpreterId;
  }
): Promise<Dream> {
  const res = await requestWithAuth(
    `/api/v1/dreams/${id}`,
    {
      method: 'PATCH',
      body: JSON.stringify(data),
    },
    '更新梦境失败，请重试'
  );
  const payload = await res.json();
  const dream = normalizeDream(payload?.data ?? payload);
  await invalidateDreamsCache();
  return dream;
}

export async function deleteDream(id: number): Promise<void> {
  await requestWithAuth(
    `/api/v1/dreams/${id}`,
    { method: 'DELETE' },
    '删除梦境失败，请重试'
  );
  await invalidateDreamsCache();
}

export async function fetchMessages(dreamId: number, interpreter?: InterpreterId): Promise<Message[]> {
  const qs = interpreter ? `?interpreter=${encodeURIComponent(interpreter)}` : '';
  const res = await requestWithAuth(
    `/api/v1/dreams/${dreamId}/messages${qs}`,
    { method: 'GET' },
    '加载对话记录失败，请重试'
  );
  const payload = await res.json();
  const list = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload) ? payload : [];
  return list.map((item: Record<string, unknown>) => ({
    id: Number(item.id),
    dream_id: Number(item.dream_id) || dreamId,
    interpreter: isInterpreterId(item.interpreter as string)
      ? (item.interpreter as InterpreterId)
      : (interpreter || 'freud'),
    role: item.role === 'user' ? 'user' : 'assistant',
    content: typeof item.content === 'string' ? item.content : '',
    created_at: typeof item.created_at === 'string' ? item.created_at : new Date().toISOString(),
  }));
}

// ---------------- 语音转文字（multipart 字段名 audio） ----------------

export async function transcribeAudioDirect(
  fileUri: string,
  mimeType: string
): Promise<{ text: string }> {
  const formData = new FormData();
  const rawName = fileUri.split('/').pop() || 'recording.m4a';
  const file = await createFormDataFile(fileUri, rawName, mimeType);
  formData.append('audio', file as unknown as Blob);

  const res = await requestWithAuth(
    '/api/v1/asr/transcribe',
    {
      method: 'POST',
      body: formData,
    },
    '语音识别失败，请重试或手动输入',
    90_000,
    false
  );
  const payload = await res.json();
  return { text: typeof payload?.text === 'string' ? payload.text : '' };
}

// ---------------- 邮箱 OTP 认证接口 ----------------

export async function sendAuthCode(
  email: string
): Promise<{ success: boolean; expires_in: number; cooldown: number }> {
  const res = await fetchWithTimeout(
    `${BASE_URL}/api/v1/auth/send-code`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim().toLowerCase() }),
    },
    15_000
  );
  if (!res.ok) {
    throw await parseErrorResponse(res, '验证码发送失败，请稍后重试');
  }
  const payload = await res.json();
  return {
    success: true,
    expires_in: Number(payload?.expires_in) || 600,
    cooldown: Number(payload?.cooldown) || 60,
  };
}

export async function verifyAuthCode(
  email: string,
  code: string
): Promise<{ token: string; user: AuthUser; migrated_count: number }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const deviceToken = await getDeviceToken();
  if (deviceToken) {
    headers['x-device-token'] = deviceToken;
  }

  const res = await fetchWithTimeout(
    `${BASE_URL}/api/v1/auth/verify-code`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        email: email.trim().toLowerCase(),
        code: code.trim(),
      }),
    },
    15_000
  );
  if (!res.ok) {
    throw await parseErrorResponse(res, '验证码错误或已过期，请重试');
  }
  const payload = await res.json();
  return {
    token: String(payload.token),
    user: {
      id: String(payload.user?.id || ''),
      email: String(payload.user?.email || email.trim().toLowerCase()),
    },
    migrated_count: Number(payload.migrated_count) || 0,
  };
}

export async function fetchMe(): Promise<{ user: AuthUser }> {
  const res = await requestWithAuth(
    '/api/v1/auth/me',
    { method: 'GET' },
    '获取登录状态失败',
    10_000
  );
  const payload = await res.json();
  return {
    user: {
      id: String(payload?.user?.id || ''),
      email: String(payload?.user?.email || ''),
    },
  };
}

export async function logoutApi(): Promise<void> {
  const token = await getStoredAuthToken();
  if (!token) return;
  try {
    await fetchWithTimeout(
      `${BASE_URL}/api/v1/auth/logout`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
      },
      8_000
    );
  } catch {
    // 登出接口网络异常不阻塞本地清理
  }
}

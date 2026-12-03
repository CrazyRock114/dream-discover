import { useMemo, useCallback } from 'react';
import {
  useRouter as useExpoRouter,
  useLocalSearchParams as useExpoParams,
} from 'expo-router';
import { Base64 } from 'js-base64';

const PAYLOAD_KEY = '__safeRouterPayload__';

function isPlainPrimitives(params: Record<string, unknown>): boolean {
  return Object.values(params).every(
    (v) =>
      v === undefined ||
      v === null ||
      typeof v === 'string' ||
      typeof v === 'number' ||
      typeof v === 'boolean'
  );
}

function serializeParams(params: Record<string, unknown>): Record<string, string> {
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') {
      cleaned[k] = v;
    }
  }
  const keys = Object.keys(cleaned);
  if (keys.length === 0) return {};

  // 简单标量参数直接输出人类可读的标准 Query String（如 ?dreamId=42&interpreter=freud）
  if (isPlainPrimitives(cleaned)) {
    const out: Record<string, string> = {};
    for (const key of keys) {
      out[key] = String(cleaned[key]);
    }
    return out;
  }

  try {
    return { [PAYLOAD_KEY]: Base64.encodeURI(JSON.stringify(cleaned)) };
  } catch {
    return {};
  }
}

function coerceParamValue(key: string, val: string): unknown {
  if (key === 'dreamId' && /^\d+$/.test(val)) {
    return Number(val);
  }
  if (val === 'true') return true;
  if (val === 'false') return false;
  return val;
}

function decodeParams(rawParams: Record<string, string | string[]>): Record<string, unknown> {
  const payload = rawParams[PAYLOAD_KEY];
  if (payload && typeof payload === 'string') {
    try {
      const jsonStr = Base64.decode(payload);
      const parsed = JSON.parse(jsonStr);
      if (parsed && typeof parsed === 'object') {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // fall through to standard query params
    }
  }

  const result: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(rawParams)) {
    if (key === PAYLOAD_KEY) continue;
    const single = Array.isArray(raw) ? raw[0] : raw;
    if (typeof single === 'string') {
      result[key] = coerceParamValue(key, single);
    }
  }
  return result;
}

/**
 * 稳定记忆化的安全路由 Hook：
 * - 不订阅 URL params 避免无关重渲染
 * - 短标量参数输出可读 Query String（?dreamId=42&interpreter=freud），拒绝把长文本塞进 URL
 */
export function useSafeRouter() {
  const router = useExpoRouter();

  const push = useCallback(
    (pathname: string, params?: Record<string, unknown>) => {
      const serialized = params ? serializeParams(params) : {};
      if (Object.keys(serialized).length === 0) {
        router.push(pathname as `/${string}`);
        return;
      }
      router.push({
        pathname: pathname as `/${string}`,
        params: serialized,
      });
    },
    [router]
  );

  const replace = useCallback(
    (pathname: string, params?: Record<string, unknown>) => {
      const serialized = params ? serializeParams(params) : {};
      if (Object.keys(serialized).length === 0) {
        router.replace(pathname as `/${string}`);
        return;
      }
      router.replace({
        pathname: pathname as `/${string}`,
        params: serialized,
      });
    },
    [router]
  );

  const navigate = useCallback(
    (pathname: string, params?: Record<string, unknown>) => {
      const serialized = params ? serializeParams(params) : {};
      if (Object.keys(serialized).length === 0) {
        router.navigate(pathname as `/${string}`);
        return;
      }
      router.navigate({
        pathname: pathname as `/${string}`,
        params: serialized,
      });
    },
    [router]
  );

  const setParams = useCallback(
    (params: Record<string, unknown>) => {
      router.setParams(serializeParams(params));
    },
    [router]
  );

  const back = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/');
    }
  }, [router]);

  const canGoBack = useCallback(() => router.canGoBack(), [router]);

  return useMemo(
    () => ({
      push,
      replace,
      navigate,
      setParams,
      back,
      canGoBack,
    }),
    [push, replace, navigate, setParams, back, canGoBack]
  );
}

/**
 * 安全获取路由参数 Hook：兼容标准 Query String 与旧版 Base64 Payload
 */
export function useSafeSearchParams<T = Record<string, unknown>>(): T {
  const rawParams = useExpoParams<Record<string, string | string[]>>();
  const key = JSON.stringify(rawParams);

  return useMemo(() => {
    try {
      const parsed = JSON.parse(key) as Record<string, string | string[]>;
      return decodeParams(parsed) as T;
    } catch {
      return {} as T;
    }
  }, [key]);
}

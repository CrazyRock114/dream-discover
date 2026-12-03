import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';

/**
 * 跨平台安全键值存储
 * - Native (iOS / Android): 优先使用 expo-secure-store（Keychain / Keystore）
 * - Web / 测试降级: 使用 AsyncStorage
 */
export const secureStorage = {
  async getItem(key: string): Promise<string | null> {
    if (Platform.OS !== 'web') {
      try {
        const value = await SecureStore.getItemAsync(key);
        if (value !== null) return value;
      } catch {
        // fallback to AsyncStorage
      }
    }
    try {
      return await AsyncStorage.getItem(key);
    } catch {
      return null;
    }
  },

  async setItem(key: string, value: string): Promise<void> {
    if (Platform.OS !== 'web') {
      try {
        await SecureStore.setItemAsync(key, value);
        return;
      } catch {
        // fallback to AsyncStorage
      }
    }
    await AsyncStorage.setItem(key, value);
  },

  async deleteItem(key: string): Promise<void> {
    if (Platform.OS !== 'web') {
      try {
        await SecureStore.deleteItemAsync(key);
      } catch {
        // ignore
      }
    }
    try {
      await AsyncStorage.removeItem(key);
    } catch {
      // ignore
    }
  },
};

// ---------------- 全局梦境列表缓存失效通知 ----------------

export const DREAMS_CACHE_KEY = '@dreamdiscover:dreams_v2_cache';
export const LEGACY_DREAMS_CACHE_KEY = '@dreamdiscover:dreams_cache';

type CacheListener = (version: number) => void;
let dreamsCacheVersion = 0;
const listeners = new Set<CacheListener>();

export function getDreamsCacheVersion(): number {
  return dreamsCacheVersion;
}

export function subscribeDreamsCacheInvalidation(listener: CacheListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function invalidateDreamsCache(): Promise<number> {
  dreamsCacheVersion += 1;
  try {
    await AsyncStorage.multiRemove([DREAMS_CACHE_KEY, LEGACY_DREAMS_CACHE_KEY]);
  } catch {
    // ignore storage errors
  }
  listeners.forEach((listener) => {
    try {
      listener(dreamsCacheVersion);
    } catch {
      // ignore listener errors
    }
  });
  return dreamsCacheVersion;
}

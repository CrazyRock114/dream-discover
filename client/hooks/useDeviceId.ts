import { useState, useEffect } from 'react';
import { secureStorage } from '@/utils/storage';

const DEVICE_CRED_KEY = 'dreamdiscover_device_cred_v2';

export interface DeviceCredentials {
  deviceId: string;
  deviceToken: string;
}

let cachedCredentials: DeviceCredentials | null = null;
let inFlightPromise: Promise<DeviceCredentials> | null = null;

function getNormalizedBaseUrl(): string {
  return (process.env.EXPO_PUBLIC_BACKEND_BASE_URL || '').replace(/\/+$/, '');
}

async function registerDeviceOnServer(): Promise<DeviceCredentials> {
  const baseUrl = getNormalizedBaseUrl();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);

  try {
    const res = await fetch(`${baseUrl}/api/v1/devices/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const payload = await res.json();
    const deviceId = payload?.device_id;
    const deviceToken = payload?.device_token;
    if (!deviceId || !deviceToken) {
      throw new Error('Invalid device registration payload');
    }
    const creds: DeviceCredentials = {
      deviceId: String(deviceId),
      deviceToken: String(deviceToken),
    };
    cachedCredentials = creds;
    await secureStorage.setItem(DEVICE_CRED_KEY, JSON.stringify(creds));
    return creds;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 获取或向服务端注册匿名设备凭据（单飞 Promise 锁防止冷启动并发竞态）
 */
export async function getDeviceCredentials(): Promise<DeviceCredentials> {
  if (cachedCredentials?.deviceToken) {
    return cachedCredentials;
  }

  if (inFlightPromise) {
    return inFlightPromise;
  }

  inFlightPromise = (async () => {
    try {
      const stored = await secureStorage.getItem(DEVICE_CRED_KEY);
      if (stored) {
        const parsed = JSON.parse(stored) as Partial<DeviceCredentials>;
        if (parsed.deviceId && parsed.deviceToken) {
          cachedCredentials = {
            deviceId: parsed.deviceId,
            deviceToken: parsed.deviceToken,
          };
          return cachedCredentials;
        }
      }
    } catch {
      // ignore corrupt storage and re-register
    }

    return registerDeviceOnServer();
  })().finally(() => {
    inFlightPromise = null;
  });

  return inFlightPromise;
}

/**
 * 遇 401 INVALID_DEVICE_TOKEN 时清空本地凭据并向服务端重新签发
 */
export async function refreshDeviceCredentials(): Promise<DeviceCredentials> {
  cachedCredentials = null;
  await secureStorage.deleteItem(DEVICE_CRED_KEY);
  if (inFlightPromise) {
    return inFlightPromise;
  }
  inFlightPromise = registerDeviceOnServer().finally(() => {
    inFlightPromise = null;
  });
  return inFlightPromise;
}

export function resetDeviceCredentialsMemoryCache(): void {
  cachedCredentials = null;
  inFlightPromise = null;
}

export async function getDeviceToken(): Promise<string | null> {
  try {
    const creds = await getDeviceCredentials();
    return creds.deviceToken;
  } catch {
    return null;
  }
}

export async function getDeviceId(): Promise<string> {
  try {
    const creds = await getDeviceCredentials();
    return creds.deviceId;
  } catch {
    return '';
  }
}

export function useDeviceId(): string {
  const [deviceId, setDeviceId] = useState<string>('');

  useEffect(() => {
    let active = true;
    getDeviceId().then((id) => {
      if (active) setDeviceId(id);
    });
    return () => {
      active = false;
    };
  }, []);

  return deviceId;
}

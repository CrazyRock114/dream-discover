import {
  ApiError,
  fetchDreams,
  normalizeDream,
  onSessionExpired,
  setMemoryAuthToken,
} from '@/utils/api';
import {
  getDreamsCacheVersion,
  invalidateDreamsCache,
  subscribeDreamsCacheInvalidation,
} from '@/utils/storage';

const mockGetDeviceToken = jest.fn(async () => 'device-tok-1');
const mockRefreshDeviceCredentials = jest.fn(async () => ({
  deviceId: 'dev-2',
  deviceToken: 'device-tok-2',
}));

jest.mock('@/hooks/useDeviceId', () => ({
  getDeviceToken: () => mockGetDeviceToken(),
  refreshDeviceCredentials: () => mockRefreshDeviceCredentials(),
}));

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => undefined),
    removeItem: jest.fn(async () => undefined),
    multiRemove: jest.fn(async () => undefined),
  },
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));

beforeEach(() => {
  setMemoryAuthToken('session-tok-abc');
  mockGetDeviceToken.mockReset();
  mockGetDeviceToken.mockResolvedValue('device-tok-1');
  mockRefreshDeviceCredentials.mockClear();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('api.ts —— 401 处理、设备刷新重试与错误脱敏', () => {
  it('401 SESSION_EXPIRED 触发全局过期回调且抛出 ApiError（绝不静默降级）', async () => {
    const expiredListener = jest.fn();
    const unsub = onSessionExpired(expiredListener);

    (global as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ code: 'SESSION_EXPIRED', error: '登录已过期，请重新登录' }),
    });

    await expect(fetchDreams()).rejects.toMatchObject({
      status: 401,
      code: 'SESSION_EXPIRED',
      message: '登录已过期，请重新登录',
    });
    expect(expiredListener).toHaveBeenCalledWith('登录已过期，请重新登录');
    unsub();
  });

  it('401 INVALID_DEVICE_TOKEN 自动调用 refreshDeviceCredentials 并重试一次成功', async () => {
    setMemoryAuthToken(null);
    mockGetDeviceToken
      .mockResolvedValueOnce('stale-device-tok')
      .mockResolvedValueOnce('device-tok-2');

    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({ code: 'INVALID_DEVICE_TOKEN', error: '设备会话已失效' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: [{ id: 7, content: '星空列车', mood: 'good', tags: ['灵感来源'], interpreters: ['jung'] }],
          next_cursor: null,
          has_more: false,
        }),
      });
    (global as unknown as { fetch: jest.Mock }).fetch = fetchMock;

    const result = await fetchDreams({ q: '星空' });

    expect(mockRefreshDeviceCredentials).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.data).toHaveLength(1);
    expect(result.data[0].interpreters).toEqual(['jung']);
  });

  it('HTTP 500 暴露 DATABASE_URL 时脱敏为友好中文提示', async () => {
    (global as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ error: 'DATABASE_URL is not set' }),
    });

    let caught: unknown;
    try {
      await fetchDreams();
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).message).not.toContain('DATABASE_URL');
    expect((caught as ApiError).message).toBe('加载梦境列表失败，请稍后重试');
  });

  it('normalizeDream 兼容新旧 tags / mood / interpreters 格式', () => {
    const legacy = normalizeDream({
      id: 12,
      content: '旧版梦境',
      mood: 'bad',
      interpreter: 'freud',
      tags: [{ id: 1, tag: '印象深刻', is_custom: false }],
      created_at: '2026-01-01T00:00:00.000Z',
    });
    expect(legacy.mood).toBe('nightmare');
    expect(legacy.tags).toEqual(['印象深刻']);
    expect(legacy.interpreters).toEqual(['freud']);
  });

  it('invalidateDreamsCache 递增版本号并通知所有订阅者', async () => {
    const before = getDreamsCacheVersion();
    const listener = jest.fn();
    const unsub = subscribeDreamsCacheInvalidation(listener);

    const next = await invalidateDreamsCache();
    expect(next).toBe(before + 1);
    expect(listener).toHaveBeenCalledWith(next);
    unsub();
  });
});

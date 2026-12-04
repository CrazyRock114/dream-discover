import React from 'react';
import renderer, { act } from 'react-test-renderer';
import ChatScreen from '@/screens/chat';

const mockConnectSSE = jest.fn(() => ({ close: jest.fn() }));
const mockInvalidateCache = jest.fn(async () => 1);
const mockGetHeaders = jest.fn(async () => ({
  'Content-Type': 'application/json',
  'x-device-token': 'device-token-under-test',
  Authorization: 'Bearer test-token',
}));
let mockSearchParams: { dreamId?: number; interpreter?: string } = {
  dreamId: 42,
  interpreter: 'freud',
};

jest.mock('@/utils/sse', () => {
  const actual = jest.requireActual('@/utils/sse');
  return {
    ...actual,
    connectSSE: (...args: unknown[]) => mockConnectSSE(...args),
  };
});

jest.mock('@/utils/api', () => ({
  BASE_URL: 'http://localhost:9091',
  getHeaders: () => mockGetHeaders(),
  getCachedInterpreters: () => require('@/constants/dream').DEFAULT_INTERPRETERS,
  fetchInterpreters: jest.fn(async () => require('@/constants/dream').DEFAULT_INTERPRETERS),
  fetchDream: jest.fn(async () => ({
    id: 42,
    content: '测试梦境内容',
    interpreter: 'freud',
    interpreters: ['freud'],
    interpretation: null,
    mood: 'good',
    tags: ['灵感来源'],
    created_at: '2026-01-01T00:00:00.000Z',
  })),
  fetchMessages: jest.fn(async () => []),
  notifySessionExpired: jest.fn(),
}));

jest.mock('@/hooks/useSafeRouter', () => ({
  useSafeRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
    setParams: jest.fn(),
    back: jest.fn(),
  }),
  useSafeSearchParams: () => mockSearchParams,
}));

jest.mock('@/hooks/useVoiceInput', () => ({
  useVoiceInput: () => ({
    isRecording: false,
    isProcessing: false,
    recordingDuration: 0,
    startRecording: jest.fn(),
    stopRecording: jest.fn(),
    cancelRecording: jest.fn(),
  }),
}));

jest.mock('@/hooks/useDeviceId', () => ({
  refreshDeviceCredentials: jest.fn(),
}));

jest.mock('@/utils/storage', () => ({
  invalidateDreamsCache: () => mockInvalidateCache(),
}));

jest.mock('@/components/Toast', () => ({
  Toast: () => null,
  useToast: () => ({
    toast: null,
    showToast: jest.fn(),
    dismissToast: jest.fn(),
  }),
}));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

jest.mock('expo-image', () => ({ Image: 'Image' }));
jest.mock('expo-linear-gradient', () => ({ LinearGradient: 'LinearGradient' }));
jest.mock('@expo/vector-icons/FontAwesome6', () => 'FontAwesome6');

jest.mock('@/components/Screen', () => ({
  Screen: ({ children }: { children: React.ReactNode }) => children,
}));

describe('ChatScreen —— 归属凭证与容错状态', () => {
  beforeEach(() => {
    mockSearchParams = { dreamId: 42, interpreter: 'freud' };
    mockConnectSSE.mockClear();
    mockGetHeaders.mockClear();
    mockInvalidateCache.mockClear();
  });

  it('无历史消息时自动发起解读，且请求头含 x-device-token 与 Authorization', async () => {
    let tree: renderer.ReactTestRenderer | undefined;

    await act(async () => {
      tree = renderer.create(<ChatScreen />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockGetHeaders).toHaveBeenCalled();
    expect(mockConnectSSE).toHaveBeenCalledTimes(1);

    const [url, body, headers] = mockConnectSSE.mock.calls[0];
    expect(url).toContain('/api/v1/dreams/42/interpret');
    expect(body).toMatchObject({ interpreter: 'freud', mode: 'detailed' });
    expect(headers['x-device-token']).toBe('device-token-under-test');
    expect(headers['Authorization']).toBe('Bearer test-token');

    await act(async () => {
      tree?.unmount();
    });
  });

  it('缺少 dreamId 参数时不会卡死在无限加载，而是展示错误提示', async () => {
    mockSearchParams = {};
    let tree: renderer.ReactTestRenderer | undefined;

    await act(async () => {
      tree = renderer.create(<ChatScreen />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    const json = JSON.stringify(tree?.toJSON());
    expect(json).toContain('暂时无法连接解梦对话');
    expect(json).not.toContain('正在进入梦境对话');
    expect(mockConnectSSE).not.toHaveBeenCalled();

    await act(async () => {
      tree?.unmount();
    });
  });

  it('点击停止生成后展示「重新生成」按钮，且中途 SSE error 不会误触发缓存失效', async () => {
    let onMessageCb: ((data: string) => void) | undefined;
    let onDoneCb: (() => void) | undefined;
    mockConnectSSE.mockImplementationOnce(
      (
        _url: string,
        _body: object,
        _headers: Record<string, string>,
        onMsg: (d: string) => void,
        onDone: () => void
      ) => {
        onMessageCb = onMsg;
        onDoneCb = onDone;
        return { close: jest.fn() };
      }
    );

    let tree: renderer.ReactTestRenderer | undefined;
    try {
      await act(async () => {
        tree = renderer.create(<ChatScreen />);
      });
      await act(async () => {
        await Promise.resolve();
      });

      // 模拟中途收到 chunk 后点击停止生成
      await act(async () => {
        onMessageCb?.('{"type":"chunk","content":"前文内容"}');
      });

      const stopBtn = tree?.root.findAll(
        (node) => node.props?.accessibilityLabel === '停止生成'
      )?.[0];
      expect(stopBtn).toBeDefined();

      await act(async () => {
        stopBtn?.props.onPress();
      });

      const stoppedNotice = tree?.root.findAll(
        (node) => node.props?.children === '已手动停止生成'
      );
      expect(stoppedNotice && stoppedNotice.length > 0).toBe(true);

      const regenBtn = tree?.root.findAll(
        (node) => node.props?.accessibilityLabel === '重新生成回复'
      )?.[0];
      expect(regenBtn).toBeDefined();

      // 模拟重跑时中途收到 type:"error" 再触发 onDone：绝不触发 invalidateDreamsCache
      mockConnectSSE.mockImplementationOnce(
        (
          _url: string,
          _body: object,
          _headers: Record<string, string>,
          onMsg: (d: string) => void,
          onDone: () => void
        ) => {
          onMessageCb = onMsg;
          onDoneCb = onDone;
          return { close: jest.fn() };
        }
      );

      await act(async () => {
        regenBtn?.props.onPress();
        await Promise.resolve();
      });
      await act(async () => {
        onMessageCb?.('{"type":"error","error":"模型异常"}');
        onDoneCb?.();
      });

      expect(mockInvalidateCache).not.toHaveBeenCalled();
    } finally {
      await act(async () => {
        tree?.unmount();
      });
    }
  });
});

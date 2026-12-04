import { Platform } from 'react-native';
import { connectSSE, drainSSEBuffer, parseSSEEvent } from '@/utils/sse';

jest.mock('react-native-sse', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    addEventListener: jest.fn(),
    close: jest.fn(),
  })),
}));

const AUTH_HEADERS = {
  'Content-Type': 'application/json',
  'x-device-token': 'device-token-under-test',
  Authorization: 'Bearer test-token',
};

function asWeb() {
  Object.defineProperty(Platform, 'OS', { get: () => 'web', configurable: true });
}

function asNative() {
  Object.defineProperty(Platform, 'OS', { get: () => 'ios', configurable: true });
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('parseSSEEvent & drainSSEBuffer', () => {
  it('正确解析 v2 chunk / done(含追问建议) / error 事件并兼容旧格式', () => {
    expect(parseSSEEvent('{"type":"chunk","content":"你好"}')).toEqual({
      type: 'chunk',
      content: '你好',
    });
    expect(
      parseSSEEvent(
        '{"type":"done","interpreter":"jung","suggested_questions":["阴影是什么？","下一步怎么做？"]}'
      )
    ).toEqual({
      type: 'done',
      interpreter: 'jung',
      suggested_questions: ['阴影是什么？', '下一步怎么做？'],
    });
    expect(parseSSEEvent('{"type":"error","error":"模型繁忙","code":"RATE_LIMIT"}')).toEqual({
      type: 'error',
      error: '模型繁忙',
      code: 'RATE_LIMIT',
    });
    expect(parseSSEEvent('[DONE]')).toEqual({ type: 'done' });
    expect(parseSSEEvent('{"content":"legacy"}')).toEqual({ type: 'chunk', content: 'legacy' });
    expect(parseSSEEvent('not-json')).toBeNull();
  });

  it('兼容 CRLF、跨分片残余行与流尾 flush', () => {
    const first = drainSSEBuffer('data: {"type":"chunk","content":"A"}\r\ndata: {"type":"ch', false);
    expect(first.payloads).toEqual(['{"type":"chunk","content":"A"}']);
    expect(first.remainder).toBe('data: {"type":"ch');

    const second = drainSSEBuffer(first.remainder + 'unk","content":"B"}', true);
    expect(second.payloads).toEqual(['{"type":"chunk","content":"B"}']);
    expect(second.remainder).toBe('');
  });
});

describe('connectSSE —— Web 分支', () => {
  it('把 x-device-token 与 Authorization 原样传给服务端并流式解析 chunk + done', async () => {
    asWeb();
    const encoder = new TextEncoder();
    const chunks = [
      encoder.encode('data: {"type":"chunk","content":"梦境"}\r\n\r\n'),
      encoder.encode('data: {"type":"done","suggested_questions":["追问1"]}'),
    ];
    let idx = 0;

    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      body: {
        getReader: () => ({
          read: async () => {
            if (idx < chunks.length) {
              return { done: false, value: chunks[idx++] };
            }
            return { done: true, value: undefined };
          },
        }),
      },
    });
    (global as unknown as { fetch: jest.Mock }).fetch = fetchMock;

    const received: string[] = [];
    const onDone = jest.fn();
    const onError = jest.fn();

    connectSSE(
      'http://localhost:9091/api/v1/dreams/1/chat',
      { message: 'hi', interpreter: 'freud', mode: 'detailed' },
      AUTH_HEADERS,
      (payload) => received.push(payload),
      onDone,
      onError
    );

    await new Promise((r) => setTimeout(r, 15));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0][1];
    expect(init.headers).toEqual(AUTH_HEADERS);
    expect(received).toHaveLength(2);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it('HTTP 401 错误时解析后端 code 并走 onError', async () => {
    asWeb();
    (global as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ code: 'SESSION_EXPIRED', error: '登录已过期，请重新登录' }),
    });
    const onError = jest.fn();

    connectSSE('http://x/chat', {}, AUTH_HEADERS, jest.fn(), jest.fn(), onError);
    await new Promise((r) => setTimeout(r, 10));

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0].status).toBe(401);
    expect(onError.mock.calls[0][0].code).toBe('SESSION_EXPIRED');
  });

  it('主动调用 close() 中止请求时不会误触发 onError 或 onDone', async () => {
    asWeb();
    let rejectFetch: ((err: Error) => void) | undefined;
    (global as unknown as { fetch: jest.Mock }).fetch = jest.fn(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          rejectFetch = reject;
          init.signal?.addEventListener('abort', () => {
            const abortErr = new Error('Aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        })
    );

    const onDone = jest.fn();
    const onError = jest.fn();
    const conn = connectSSE('http://x/chat', {}, AUTH_HEADERS, jest.fn(), onDone, onError);
    conn.close();
    if (rejectFetch) {
      // ensure settled
      await new Promise((r) => setTimeout(r, 10));
    }

    expect(onDone).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('connectSSE —— Native 分支', () => {
  it('把 x-device-token 与 Authorization 传给 react-native-sse', () => {
    asNative();
    const RNSSE = require('react-native-sse').default;
    RNSSE.mockClear();

    connectSSE(
      'http://localhost:9091/api/v1/dreams/1/chat',
      { message: 'hi' },
      AUTH_HEADERS,
      jest.fn(),
      jest.fn(),
      jest.fn()
    );

    expect(RNSSE).toHaveBeenCalledTimes(1);
    const options = RNSSE.mock.calls[0][1];
    expect(options.headers).toEqual(AUTH_HEADERS);
  });
});

import { Platform } from 'react-native';
import RNSSE from 'react-native-sse';

export interface SSEChunkEvent {
  type: 'chunk';
  content: string;
}

export interface SSEDoneEvent {
  type: 'done';
  interpreter?: string;
  suggested_questions?: string[];
}

export interface SSEErrorEvent {
  type: 'error';
  error: string;
  code?: string;
}

export type SSEEvent = SSEChunkEvent | SSEDoneEvent | SSEErrorEvent;

export interface SSEHttpError extends Error {
  status?: number;
  code?: string;
}

/**
 * 解析单条 SSE data payload，兼容 v2 标准事件与历史格式
 */
export function parseSSEEvent(rawData: string): SSEEvent | null {
  const trimmed = rawData.trim();
  if (!trimmed) return null;
  if (trimmed === '[DONE]') {
    return { type: 'done' };
  }
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (parsed.type === 'chunk' && typeof parsed.content === 'string') {
      return { type: 'chunk', content: parsed.content };
    }
    if (parsed.type === 'done') {
      return {
        type: 'done',
        interpreter: typeof parsed.interpreter === 'string' ? parsed.interpreter : undefined,
        suggested_questions: Array.isArray(parsed.suggested_questions)
          ? parsed.suggested_questions.filter((q): q is string => typeof q === 'string')
          : undefined,
      };
    }
    if (parsed.type === 'error') {
      return {
        type: 'error',
        error: typeof parsed.error === 'string' ? parsed.error : '生成中断，请重试',
        code: typeof parsed.code === 'string' ? parsed.code : undefined,
      };
    }
    // 兼容旧版 payload
    if (typeof parsed.content === 'string') {
      return { type: 'chunk', content: parsed.content };
    }
    if (typeof parsed.error === 'string') {
      return { type: 'error', error: parsed.error };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 增量解析 SSE 文本缓冲区，兼容 \r\n 与跨分片折行，支持流尾 flush
 */
export function drainSSEBuffer(
  buffer: string,
  flush: boolean = false
): { payloads: string[]; remainder: string } {
  const lines = buffer.split(/\r?\n/);
  const remainder = flush ? '' : lines.pop() ?? '';
  const payloads: string[] = [];

  for (const line of lines) {
    if (line.startsWith('data:')) {
      const payload = line.slice(5).trim();
      if (payload) {
        payloads.push(payload);
      }
    }
  }

  return { payloads, remainder };
}

/**
 * 统一的 SSE 连接函数，兼容 Web（ReadableStream）和 Native（react-native-sse）
 * 支持主动 AbortController 中止、\r\n 兼容、流尾 flush 与防重复回调
 */
export function connectSSE(
  url: string,
  body: object,
  headers: Record<string, string>,
  onMessage: (data: string) => void,
  onDone: () => void,
  onError: (err: SSEHttpError) => void
): { close: () => void } {
  let closed = false;
  let finished = false;

  const safeDone = () => {
    if (closed || finished) return;
    finished = true;
    onDone();
  };

  const safeError = (err: SSEHttpError) => {
    if (closed || finished) return;
    finished = true;
    onError(err);
  };

  const safeMessage = (payload: string) => {
    if (closed || finished) return;
    if (payload === '[DONE]') {
      safeDone();
      return;
    }
    onMessage(payload);
  };

  if (Platform.OS === 'web') {
    const controller = new AbortController();

    fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    })
      .then(async (response) => {
        if (closed) return;

        if (!response.ok) {
          let errMsg = `HTTP ${response.status}`;
          let errCode: string | undefined;
          try {
            const errJson = await response.json();
            if (typeof errJson?.error === 'string') errMsg = errJson.error;
            if (typeof errJson?.code === 'string') errCode = errJson.code;
          } catch {
            // ignore non-json error body
          }
          const httpErr: SSEHttpError = new Error(errMsg);
          httpErr.status = response.status;
          httpErr.code = errCode;
          safeError(httpErr);
          return;
        }

        const reader = (response as unknown as { body?: ReadableStream<Uint8Array> }).body?.getReader?.();
        if (!reader) {
          const text = await response.text();
          const { payloads } = drainSSEBuffer(text, true);
          for (const payload of payloads) {
            safeMessage(payload);
            if (closed || finished) return;
          }
          safeDone();
          return;
        }

        const decoder = new TextDecoder();
        let buffer = '';
        while (!closed && !finished) {
          const { done, value } = await reader.read();
          if (done) {
            buffer += decoder.decode();
            const { payloads } = drainSSEBuffer(buffer, true);
            for (const payload of payloads) {
              safeMessage(payload);
              if (closed || finished) return;
            }
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          const { payloads, remainder } = drainSSEBuffer(buffer, false);
          buffer = remainder;
          for (const payload of payloads) {
            safeMessage(payload);
            if (closed || finished) return;
          }
        }
        safeDone();
      })
      .catch((err: unknown) => {
        if (closed) return;
        const e = err instanceof Error ? (err as SSEHttpError) : (new Error('SSE connection error') as SSEHttpError);
        if (e.name === 'AbortError') return;
        safeError(e);
      });

    return {
      close: () => {
        closed = true;
        try {
          controller.abort();
        } catch {
          // ignore abort errors
        }
      },
    };
  }

  // Native: react-native-sse
  const sse = new RNSSE(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  sse.addEventListener('message', (event: { data?: string | null }) => {
    if (closed || finished) return;
    if (!event.data || event.data === '[DONE]') {
      safeDone();
      sse.close();
      return;
    }
    safeMessage(event.data);
  });

  sse.addEventListener('error', (event: unknown) => {
    if (closed || finished) return;
    const status = typeof (event as { xhrStatus?: number })?.xhrStatus === 'number'
      ? (event as { xhrStatus: number }).xhrStatus
      : undefined;
    const err: SSEHttpError = new Error(status ? `HTTP ${status}` : 'SSE connection error');
    err.status = status;
    safeError(err);
    sse.close();
  });

  return {
    close: () => {
      closed = true;
      try {
        sse.close();
      } catch {
        // ignore close errors
      }
    },
  };
}

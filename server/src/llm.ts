/**
 * LLM Client — 通用 OpenAI 兼容流式接口
 *
 * - 惰性读取 process.env（兼容任意 dotenv 加载顺序与测试环境切换）
 * - 支持 maxTokens 成本护栏与 AbortSignal 客户端断连立即中止上游扣费
 */
import OpenAI from "openai";
import type { LLMMessage } from "./llm-types.js";
import { AppError } from "./errors.js";

export interface LLMStreamChunk {
  content: string | null;
}

export interface StreamChatOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export type StreamChatFn = (
  messages: LLMMessage[],
  options?: StreamChatOptions
) => AsyncGenerator<LLMStreamChunk>;

let cachedClient: OpenAI | null = null;
let cachedConfigSignature = "";

function resolveLlmConfig() {
  const llmApiKey = process.env.LLM_API_KEY || "";
  const deepseekApiKey = process.env.DEEPSEEK_API_KEY || "";
  const apiKey = llmApiKey || deepseekApiKey;
  const baseURL = llmApiKey
    ? process.env.LLM_BASE_URL || "https://api.deepseek.com"
    : process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com";
  const model = process.env.LLM_MODEL || "deepseek-chat";
  return { apiKey, baseURL, model };
}

function getOpenAIClient(): { client: OpenAI; defaultModel: string } {
  const { apiKey, baseURL, model } = resolveLlmConfig();
  if (!apiKey) {
    throw new AppError(503, "解梦 AI 服务暂未配置，请稍后再试", { expose: true });
  }

  const signature = `${apiKey.slice(0, 8)}|${baseURL}`;
  if (!cachedClient || cachedConfigSignature !== signature) {
    cachedClient = new OpenAI({
      apiKey,
      baseURL,
      timeout: 90_000,
      maxRetries: 1,
    });
    cachedConfigSignature = signature;
  }

  return { client: cachedClient, defaultModel: model };
}

/**
 * Stream chat completion with cost & abort guardrails
 */
export async function* streamChat(
  messages: LLMMessage[],
  options?: StreamChatOptions
): AsyncGenerator<LLMStreamChunk> {
  const { client, defaultModel } = getOpenAIClient();
  const model = options?.model || defaultModel;
  const temperature = options?.temperature ?? 0.55;
  const maxTokens = options?.maxTokens ?? 2200;

  if (options?.signal?.aborted) {
    return;
  }

  const stream = await client.chat.completions.create(
    {
      model,
      messages,
      temperature,
      max_tokens: maxTokens,
      stream: true,
    },
    options?.signal ? { signal: options.signal } : undefined
  );

  for await (const chunk of stream) {
    if (options?.signal?.aborted) {
      break;
    }
    const content = chunk.choices[0]?.delta?.content ?? null;
    if (content !== null && content.length > 0) {
      yield { content };
    }
  }
}

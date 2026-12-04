/**
 * ASR (Automatic Speech Recognition) Client — 火山引擎豆包语音极速版
 *
 * 安全与可靠性加固：
 * - 基于文件头魔数校验真实音频格式（不信任客户端文件扩展名）
 * - ffmpeg 子进程并发信号量（上限 2）、30s 超时 SIGKILL、stdout/stderr 上限防 OOM
 * - 监听 ffmpeg.stdin "error" 事件，彻底杜绝畸形音频引发 EPIPE 进程崩溃
 * - 火山引擎请求配置 60s AbortSignal 超时，对外隐藏内部错误栈与上游详情
 * - 移除未使用的 audio_url 拉取分支，消除潜藏 SSRF 面
 */
import crypto from "crypto";
import { spawn } from "child_process";
import { AppError } from "./errors.js";

const FLASH_URL = "https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash";
const FFMPEG_TIMEOUT_MS = 30_000;
const FLASH_TIMEOUT_MS = 60_000;
const MAX_FFMPEG_STDOUT_BYTES = 10 * 1024 * 1024; // 10MB MP3 足够覆盖数十分钟语音
const MAX_FFMPEG_STDERR_BYTES = 16 * 1024; // 16KB 诊断上限
const MAX_FFMPEG_CONCURRENCY = 2;
const SEMAPHORE_WAIT_TIMEOUT_MS = 15_000;

export interface ASRResult {
  text: string;
}

export type DetectedAudioFormat = "wav" | "mp3" | "ogg" | "flac" | "mp4" | "webm";

export type TranscribeBufferFn = (
  audioBuffer: Buffer,
  fileName?: string,
  mimeType?: string,
  signal?: AbortSignal
) => Promise<ASRResult>;

// ─── Concurrency Semaphore for ffmpeg ───

let activeFfmpegJobs = 0;
const waitQueue: Array<{ resolve: () => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }> = [];

async function acquireFfmpegSlot(): Promise<() => void> {
  if (activeFfmpegJobs < MAX_FFMPEG_CONCURRENCY) {
    activeFfmpegJobs++;
    return releaseFfmpegSlot;
  }

  return new Promise<() => void>((resolve, reject) => {
    const entry = {
      resolve: () => {
        clearTimeout(entry.timer);
        activeFfmpegJobs++;
        resolve(releaseFfmpegSlot);
      },
      reject: (err: Error) => {
        clearTimeout(entry.timer);
        reject(err);
      },
      timer: setTimeout(() => {
        const idx = waitQueue.indexOf(entry);
        if (idx >= 0) waitQueue.splice(idx, 1);
        reject(new AppError(503, "语音转写服务繁忙，请稍后重试"));
      }, SEMAPHORE_WAIT_TIMEOUT_MS),
    };
    waitQueue.push(entry);
  });
}

function releaseFfmpegSlot(): void {
  activeFfmpegJobs = Math.max(0, activeFfmpegJobs - 1);
  const next = waitQueue.shift();
  if (next) {
    next.resolve();
  }
}

// ─── Audio Magic-Bytes Validation ───

/**
 * 通过文件头魔数检测真实音频格式（拒绝伪造扩展名的非音频/恶意文件）
 */
export function detectAudioFormat(buffer: Buffer): DetectedAudioFormat | null {
  if (!buffer || buffer.length < 4) return null;

  // WAV: "RIFF....WAVE"
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x41 &&
    buffer[10] === 0x56 &&
    buffer[11] === 0x45
  ) {
    return "wav";
  }

  // OGG: "OggS"
  if (buffer[0] === 0x4f && buffer[1] === 0x67 && buffer[2] === 0x67 && buffer[3] === 0x53) {
    return "ogg";
  }

  // FLAC: "fLaC"
  if (buffer[0] === 0x66 && buffer[1] === 0x4c && buffer[2] === 0x61 && buffer[3] === 0x43) {
    return "flac";
  }

  // WebM / Matroska EBML header: 0x1A 0x45 0xDF 0xA3
  if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
    return "webm";
  }

  // MP4 / M4A / 3GP ISO Base Media: bytes 4..7 == "ftyp"
  if (
    buffer.length >= 12 &&
    buffer[4] === 0x66 &&
    buffer[5] === 0x74 &&
    buffer[6] === 0x79 &&
    buffer[7] === 0x70
  ) {
    return "mp4";
  }

  // MP3 with ID3v2 tag: "ID3"
  if (buffer[0] === 0x49 && buffer[1] === 0x44 && buffer[2] === 0x33) {
    return "mp3";
  }

  // Raw MP3 / ADTS MPEG frame sync: 11 leading 1-bits (0xFF, 0xE0 mask) + valid layer != 00
  if (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0 && (buffer[1] & 0x06) !== 0) {
    return "mp3";
  }

  return null;
}

// ─── Hardened ffmpeg Transcoder ───

export async function convertToMp3(
  inputBuffer: Buffer,
  options?: { signal?: AbortSignal; timeoutMs?: number; maxOutputBytes?: number }
): Promise<Buffer> {
  const release = await acquireFfmpegSlot();
  const timeoutMs = options?.timeoutMs ?? FFMPEG_TIMEOUT_MS;
  const maxOutputBytes = options?.maxOutputBytes ?? MAX_FFMPEG_STDOUT_BYTES;

  try {
    return await new Promise<Buffer>((resolve, reject) => {
      let settled = false;
      const finish = (err: Error | null, result?: Buffer) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (options?.signal) {
          options.signal.removeEventListener("abort", onAbort);
        }
        if (err) {
          reject(err);
        } else {
          resolve(result!);
        }
      };

      const ffmpeg = spawn(
        "ffmpeg",
        [
          "-nostdin",
          "-hide_banner",
          "-loglevel",
          "error",
          "-i",
          "pipe:0",
          "-vn",
          "-ar",
          "16000",
          "-ac",
          "1",
          "-b:a",
          "32k",
          "-f",
          "mp3",
          "pipe:1",
        ],
        {
          stdio: ["pipe", "pipe", "pipe"],
        }
      );

      const killChild = () => {
        try {
          ffmpeg.kill("SIGKILL");
        } catch {
          // ignore already exited
        }
      };

      const timer = setTimeout(() => {
        killChild();
        finish(new AppError(504, "音频转码超时，请尝试较短的录音"));
      }, timeoutMs);

      const onAbort = () => {
        killChild();
        finish(new AppError(499, "请求已取消"));
      };

      if (options?.signal) {
        if (options.signal.aborted) {
          onAbort();
          return;
        }
        options.signal.addEventListener("abort", onAbort, { once: true });
      }

      const chunks: Buffer[] = [];
      let stdoutBytes = 0;
      const errChunks: Buffer[] = [];
      let stderrBytes = 0;

      // 关键防崩溃护栏：ffmpeg 提前退出时 stdin 写入会触发 EPIPE，必须监听防止击穿 Node 进程
      ffmpeg.stdin.on("error", () => {
        // 交由 close/error 事件统一处理
      });

      ffmpeg.stdout.on("data", (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > maxOutputBytes) {
          killChild();
          finish(new AppError(413, "音频解码后体积超出限制，请缩短录音时长"));
          return;
        }
        chunks.push(chunk);
      });

      ffmpeg.stderr.on("data", (chunk: Buffer) => {
        if (stderrBytes >= MAX_FFMPEG_STDERR_BYTES) return;
        const remaining = MAX_FFMPEG_STDERR_BYTES - stderrBytes;
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
        stderrBytes += slice.length;
        errChunks.push(slice);
      });

      ffmpeg.on("error", (err: NodeJS.ErrnoException) => {
        console.error("[asr] ffmpeg spawn error:", err.code || err.message);
        if (err.code === "ENOENT") {
          finish(new AppError(503, "服务器音频转码组件不可用，请稍后重试"));
        } else {
          finish(new AppError(500, "音频转码失败，请稍后重试"));
        }
      });

      ffmpeg.on("close", (code) => {
        if (settled) return;
        if (code !== 0) {
          const errMsg = Buffer.concat(errChunks).toString("utf-8").trim();
          console.error(`[asr] ffmpeg exited with code ${code}: ${errMsg.slice(0, 500)}`);
          finish(new AppError(422, "音频格式无法解析，请重新录制后再试"));
          return;
        }
        finish(null, Buffer.concat(chunks));
      });

      try {
        ffmpeg.stdin.end(inputBuffer);
      } catch {
        // EPIPE handled via close event
      }
    });
  } finally {
    release();
  }
}

// ─── Volcengine Flash ASR ───

async function flashRecognize(
  audioBase64: string,
  taskId: string,
  apiKey: string,
  resourceId: string,
  externalSignal?: AbortSignal
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FLASH_TIMEOUT_MS);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      throw new AppError(499, "请求已取消");
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  try {
    const body = {
      user: { uid: "dream-discover-user" },
      audio: {
        data: audioBase64,
      },
      request: {
        model_name: "bigmodel",
        enable_itn: true,
        enable_punc: true,
      },
    };

    const response = await fetch(FLASH_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Api-Key": apiKey,
        "X-Api-Resource-Id": resourceId,
        "X-Api-Request-Id": taskId,
        "X-Api-Sequence": "-1",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      console.error(`[asr] Flash HTTP ${response.status}: ${text.slice(0, 400)}`);
      throw new AppError(502, "语音识别服务暂时不可用，请稍后重试");
    }

    const statusCode = response.headers.get("X-Api-Status-Code") || "";
    const statusMsg = response.headers.get("X-Api-Message") || "";

    if (statusCode === "20000003" || statusCode === "45000002") {
      return "";
    }

    if (statusCode !== "20000000") {
      console.error(`[asr] Flash upstream status ${statusCode}: ${statusMsg}`);
      throw new AppError(502, "语音识别失败，请重新录制后再试");
    }

    const data = (await response.json()) as { result?: { text?: string } };
    return data.result?.text || "";
  } catch (err: any) {
    if (err instanceof AppError) throw err;
    if (err?.name === "AbortError") {
      throw new AppError(504, "语音识别超时，请稍后重试");
    }
    console.error("[asr] Flash request error:", err?.message);
    throw new AppError(502, "语音识别服务连接失败，请稍后重试");
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

/**
 * 直接从音频 Buffer 转录（验证魔数 → 按需转码 → 火山极速版识别 → 幻觉过滤）
 */
export async function transcribeBuffer(
  audioBuffer: Buffer,
  _fileName = "recording.m4a",
  _mimeType = "audio/m4a",
  signal?: AbortSignal
): Promise<ASRResult> {
  const apiKey = process.env.VOLCENGINE_API_KEY || "";
  const resourceId = process.env.VOLCENGINE_RESOURCE_ID || "volc.bigasr.auc_turbo";
  if (!apiKey) {
    throw new AppError(503, "语音识别服务暂未配置，请稍后再试");
  }

  const detectedFormat = detectAudioFormat(audioBuffer);
  if (!detectedFormat) {
    throw new AppError(400, "不支持的音频文件格式，请上传有效的音频文件");
  }

  let processedBuffer = audioBuffer;
  const flashNativeFormats: DetectedAudioFormat[] = ["mp3", "wav", "ogg"];
  if (!flashNativeFormats.includes(detectedFormat)) {
    processedBuffer = await convertToMp3(audioBuffer, { signal });
  }

  const taskId = crypto.randomUUID();
  const audioBase64 = processedBuffer.toString("base64");
  const rawText = await flashRecognize(audioBase64, taskId, apiKey, resourceId, signal);

  return { text: filterHallucinations(rawText) };
}

/**
 * 过滤 ASR 常见幻觉文本
 */
export function filterHallucinations(text: string): string {
  const hallucinationPatterns = [
    "请不吝点赞",
    "订阅 转发",
    "大赏支持",
    "感谢收看",
    "谢谢观看",
    "字幕制作",
    "仅供参考",
  ];

  let cleaned = text;
  for (const pattern of hallucinationPatterns) {
    if (cleaned.includes(pattern)) {
      if (cleaned.length < 200) {
        return "";
      }
      cleaned = cleaned
        .split(/[。！？；\n]/)
        .filter((sentence) => !hallucinationPatterns.some((p) => sentence.includes(p)))
        .join("。")
        .trim();
    }
  }

  return cleaned;
}

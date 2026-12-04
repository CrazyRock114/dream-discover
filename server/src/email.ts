/**
 * Email Service — 使用 Resend 发送登录验证码
 *
 * - 惰性读取环境变量，不依赖 import 顺序
 * - 修正文案为「10 分钟内有效」（与验证码真实 TTL 一致）
 * - 补齐纯文本回退与 15s 超时保护
 */
import { Resend } from "resend";
import { AppError } from "./errors.js";

const EMAIL_TIMEOUT_MS = 15_000;

export type SendLoginCodeFn = (email: string, code: string) => Promise<void>;

let cachedResend: Resend | null = null;
let cachedApiKey = "";

function getResend(): { client: Resend; fromEmail: string } {
  const apiKey = process.env.RESEND_API_KEY || "";
  const fromEmail = process.env.FROM_EMAIL || "noreply@dreamdiscover.top";

  if (!apiKey) {
    throw new AppError(503, "邮件服务暂未配置，请稍后再试");
  }

  if (!cachedResend || cachedApiKey !== apiKey) {
    cachedResend = new Resend(apiKey);
    cachedApiKey = apiKey;
  }

  return { client: cachedResend, fromEmail };
}

export async function sendLoginCode(email: string, code: string): Promise<void> {
  const { client, fromEmail } = getResend();

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const sendPromise = client.emails.send({
      from: fromEmail,
      to: email,
      subject: "梦境录 - 你的登录验证码",
      text: `你正在登录梦境录，验证码为：${code}\n\n验证码 10 分钟内有效。如果你没有请求登录，请忽略此邮件。`,
      html: `
        <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto; padding: 32px;">
          <h2 style="color: #A78BFA; margin-bottom: 24px;">梦境录</h2>
          <p style="color: #333; font-size: 16px; line-height: 1.6;">
            你正在登录梦境录，验证码如下：
          </p>
          <div style="background: #f5f3ff; border-radius: 12px; padding: 24px; text-align: center; margin: 24px 0;">
            <span style="font-size: 32px; font-weight: bold; color: #A78BFA; letter-spacing: 8px;">${code}</span>
          </div>
          <p style="color: #666; font-size: 14px; line-height: 1.6;">
            验证码 10 分钟内有效。如果你没有请求登录，请忽略此邮件。
          </p>
          <hr style="border: none; border-top: 1px solid #eee; margin: 24px 0;" />
          <p style="color: #999; font-size: 12px;">
            梦境录 - 记录每一个梦，解读每一个谜
          </p>
        </div>
      `,
    });

    const result = await Promise.race([
      sendPromise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new AppError(504, "验证码邮件发送超时，请稍后重试")), EMAIL_TIMEOUT_MS);
      }),
    ]);

    if (result.error) {
      console.error("[email] Resend returned error:", result.error.message);
      throw new AppError(502, "验证码发送失败，请稍后重试");
    }
  } catch (err: any) {
    if (err instanceof AppError) throw err;
    console.error("[email] Failed to send email:", err?.message);
    throw new AppError(502, "验证码发送失败，请稍后重试");
  } finally {
    if (timer) clearTimeout(timer);
  }
}

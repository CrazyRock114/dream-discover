import crypto from "crypto";

// Ephemeral fallback only used when no persistent secret/DB URL env is configured (e.g., local unit tests)
const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString("hex");
let warnedMissingSecret = false;

function getOtpSecret(): string {
  const configured =
    process.env.AUTH_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.DATABASE_URL ||
    process.env.PGDATABASE_URL;
  if (configured) return configured;
  if (!warnedMissingSecret) {
    warnedMissingSecret = true;
    console.warn("[security] AUTH_SECRET is not set; using ephemeral process secret for OTP HMAC");
  }
  return EPHEMERAL_FALLBACK_SECRET;
}

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export function generateRandomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("hex");
}

export function generateOtpCode(): string {
  return String(crypto.randomInt(100_000, 1_000_000));
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function hashAuthCode(email: string, code: string): string {
  const normalized = normalizeEmail(email);
  return crypto
    .createHmac("sha256", getOtpSecret())
    .update(`${normalized}:${code}`, "utf8")
    .digest("hex");
}

export function timingSafeHexEqual(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length || a.length === 0 || a.length % 2 !== 0) return false;
  if (!/^[0-9a-fA-F]+$/.test(a) || !/^[0-9a-fA-F]+$/.test(b)) return false;
  const bufA = Buffer.from(a, "hex");
  const bufB = Buffer.from(b, "hex");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Neutralize XML-like closing tags in untrusted user text so prompt delimiters cannot be broken out of.
 */
export function escapeXmlTagContent(text: string, tagName: string): string {
  const pattern = new RegExp(`</?\\s*${tagName}\\b[^>]*>`, "gi");
  return text.replace(pattern, (match) => match.replace(/</g, "＜").replace(/>/g, "＞"));
}

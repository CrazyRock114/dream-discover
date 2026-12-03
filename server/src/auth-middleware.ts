/**
 * Auth Middleware — Session Token & Registered Device Token 校验
 *
 * 严格遵循 v2 安全契约：
 * 1. 全量 try/catch + next(err)，彻底杜绝 Express 4 异步中间件未捕获拒绝崩溃
 * 2. 携带 Authorization 头但无效或已过期 → 必须返回 401 SESSION_EXPIRED（绝不静默降级）
 * 3. 匿名访问必须提供服务端签发并已注册的 x-device-token（严禁读取 URL ?device_id=）
 * 4. 无有效登录且 x-device-token 无效/缺失 → 返回 401 INVALID_DEVICE_TOKEN
 */
import type { Request, Response, NextFunction, RequestHandler } from "express";
import type { DbStore } from "./db.js";
import { sha256Hex } from "./crypto-utils.js";

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      userId?: string;
      userEmail?: string;
      sessionTokenHash?: string;
      deviceId?: string;
    }
  }
}

export interface AuthMiddlewares {
  optionalAuth: RequestHandler;
  requireAuth: RequestHandler;
  requireIdentity: RequestHandler;
}

function extractBearerToken(req: Request): { present: boolean; token: string | null } {
  const header = req.headers.authorization;
  if (header === undefined) return { present: false, token: null };
  if (typeof header !== "string") return { present: true, token: null };
  const trimmed = header.trim();
  if (!trimmed) return { present: false, token: null };
  if (!trimmed.startsWith("Bearer ")) return { present: true, token: null };
  const token = trimmed.slice(7).trim();
  return { present: true, token: token.length > 0 ? token : null };
}

export function extractDeviceTokenHeader(req: Request): string | null {
  const raw = req.headers["x-device-token"];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function createAuthMiddlewares(store: DbStore): AuthMiddlewares {
  const optionalAuth: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
    try {
      // 1. 若携带 Authorization 头，必须严格校验；无效/过期立即 401，禁止静默降级为匿名
      const bearer = extractBearerToken(req);
      if (bearer.present) {
        if (!bearer.token) {
          res.status(401).json({ code: "SESSION_EXPIRED", error: "登录已过期，请重新登录" });
          return;
        }
        const tokenHash = sha256Hex(bearer.token);
        const session = await store.findSessionByTokenHash(tokenHash);
        if (!session || new Date(session.expires_at).getTime() <= Date.now()) {
          res.status(401).json({ code: "SESSION_EXPIRED", error: "登录已过期，请重新登录" });
          return;
        }
        req.userId = session.user_id;
        req.userEmail = session.email;
        req.sessionTokenHash = tokenHash;
      }

      // 2. 可选解析服务端签发的 x-device-token（严禁回退读取 req.query.device_id）
      const deviceToken = extractDeviceTokenHeader(req);
      if (deviceToken) {
        const device = await store.findDeviceByTokenHash(sha256Hex(deviceToken));
        if (device) {
          req.deviceId = device.device_id;
        }
      }

      next();
    } catch (err) {
      next(err);
    }
  };

  const requireAuth: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.userId) {
        res.status(401).json({ code: "SESSION_EXPIRED", error: "登录已过期，请重新登录" });
        return;
      }
      next();
    } catch (err) {
      next(err);
    }
  };

  const requireIdentity: RequestHandler = async (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    try {
      if (req.userId || req.deviceId) {
        next();
        return;
      }
      res.status(401).json({
        code: "INVALID_DEVICE_TOKEN",
        error: "设备会话已失效，请重新注册",
      });
    } catch (err) {
      next(err);
    }
  };

  return { optionalAuth, requireAuth, requireIdentity };
}

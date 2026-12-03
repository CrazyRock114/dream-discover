import type { Request, Response, NextFunction, RequestHandler } from "express";

export class AppError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly expose: boolean;

  constructor(status: number, message: string, options?: { code?: string; expose?: boolean }) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = options?.code;
    this.expose = options?.expose ?? status < 500;
  }
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void> | void
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

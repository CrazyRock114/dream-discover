import "dotenv/config";
import type { Server } from "http";
import { createApp } from "./app.js";
import { runMigration } from "./migrate.js";
import { closeDb } from "./db.js";

const port = Number(process.env.PORT) || 9091;

process.on("unhandledRejection", (reason) => {
  console.error("[server] Unhandled promise rejection:", reason);
});

process.on("uncaughtException", (err) => {
  console.error("[server] Uncaught exception:", err);
  process.exit(1);
});

let httpServer: Server | null = null;
let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[server] Received ${signal}, starting graceful shutdown...`);

  const forceTimer = setTimeout(() => {
    console.error("[server] Forced shutdown after timeout");
    process.exit(1);
  }, 15_000);
  forceTimer.unref();

  try {
    if (httpServer) {
      await new Promise<void>((resolve) => {
        httpServer!.close(() => resolve());
      });
    }
    await closeDb();
    console.log("[server] Graceful shutdown complete");
    process.exit(0);
  } catch (err) {
    console.error("[server] Error during shutdown:", err);
    process.exit(1);
  }
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

async function bootstrap(): Promise<void> {
  // 有 DATABASE_URL 时迁移失败立即非零退出（fail-fast）；无 DATABASE_URL 时允许本地无库优雅启动
  await runMigration();

  const app = createApp();
  httpServer = app.listen(port, () => {
    console.log(`[server] Dream Discover v2 listening at http://localhost:${port}/`);
  });

  // 120s 超时以适配 SSE 流与 ASR 转写
  httpServer.timeout = 120_000;
  httpServer.headersTimeout = 125_000;
  httpServer.keepAliveTimeout = 65_000;
}

bootstrap().catch((err) => {
  console.error("[server] Fatal startup error:", err?.message || err);
  process.exit(1);
});

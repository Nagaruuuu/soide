import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import { initDb, purgeOld, db } from "./db/db.js";
import apiRouter from "./routes/index.js";
import { rateLimit, inputLimit } from "./middleware/rateLimit.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { corsOrigins, validateEnv } from "./config.js";
import { resolveAuthMiddleware } from "./modules/auth/auth.js";
import { waitForActiveCheckJobs } from "./routes/checks.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const envProblems = validateEnv();
if (envProblems.length) {
  console.error("[soide] CẤU HÌNH KHÔNG HỢP LỆ:\n- " + envProblems.join("\n- "));
  process.exit(1);
}

function resolveTrustProxy() {
  const raw = process.env.TRUST_PROXY;
  if (raw == null || raw === "") return process.env.NODE_ENV === "production" ? 1 : false;
  const low = String(raw).trim().toLowerCase();
  if (low === "false" || low === "0") return false;
  if (low === "true") return true;
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 0) return n;
  return raw;
}

const app = express();
const PORT = process.env.PORT || 8010;

app.disable("x-powered-by");
app.set("trust proxy", resolveTrustProxy());
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (req.secure) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
});
// Chỉ cho phép origin khai báo (mặc định Vite dev). Cần mở rộng thì đặt CORS_ORIGIN.
app.use(cors({ origin: corsOrigins(), credentials: true }));
app.use(express.json({ limit: "200kb" }));

const rlWindowMs = Number(process.env.RATE_LIMIT_WINDOW_MS || 60_000);
const rlMax = Number(process.env.RATE_LIMIT_MAX || 30);
const rlPollMax = Number(process.env.RATE_LIMIT_POLL_MAX || 180);
const isPollRoute = (req) => req.method === "GET" && /^\/(?:check-jobs|textbooks\/jobs)\/[^/]+$/.test(req.path || "");
// Chỉ gắn auth + inputLimit + rateLimit trên /api để static assets & /health không query SQLite.
app.use("/api", resolveAuthMiddleware, inputLimit);
app.use("/api", rateLimit({ windowMs: rlWindowMs, max: rlMax, skip: isPollRoute }));
app.use("/api", rateLimit({ windowMs: rlWindowMs, max: rlPollMax, skip: (req) => !isPollRoute(req) }));

app.get("/health", (_req, res) => {
  try {
    db.prepare("SELECT 1").get();
    res.json({ ok: true, service: "soide-backend", db: "ok" });
  } catch {
    res.status(503).json({ ok: false, service: "soide-backend", db: "error" });
  }
});

initDb();
try { const n = purgeOld(30); if (n) console.log(`[soide] purged ${n} checks >30d`); } catch {}
setInterval(() => {
  try {
    const n = purgeOld(30);
    if (n) console.log(`[soide] purged ${n} checks >30d`);
  } catch {}
}, 24 * 3600 * 1000).unref();

// Job nạp sách chạy trong RAM; sau restart phải nối lại hoặc báo thất bại,
// không được để người dùng nhìn thanh tiến độ đứng yên mãi.
let scheduleIngestRun = null;
try {
  const jobsMod = await import("./modules/knowledge/jobs.js");
  scheduleIngestRun = jobsMod.scheduleRun;
  jobsMod.recoverJobs();
} catch (e) { console.error("[job] không khôi phục được job cũ:", e?.message || e); }
try {
  const { recoverCheckJobs } = await import("./routes/checks.js");
  recoverCheckJobs();
} catch (e) { console.error("[check-job] không khôi phục được job cũ:", e?.message || e); }
app.use("/api", apiRouter);
app.use("/api", (_req, res) => res.status(404).json({ error_code: "NOT_FOUND", message_vi: "Không tìm thấy API.", retryable: false }));

// Serve Frontend build tĩnh trong 1 container duy nhất (tiết kiệm VPS/proxy).
const defaultDist = path.resolve(__dirname, "..", "..", "frontend", "dist");
const frontendDist = process.env.FRONTEND_DIST || defaultDist;
const serveStatic = process.env.SERVE_FRONTEND === "1" || (process.env.NODE_ENV === "production" && fs.existsSync(frontendDist));
if (serveStatic && fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist));
  app.get("*", (_req, res) => {
    res.sendFile(path.join(frontendDist, "index.html"));
  });
  app.use((_req, res) => res.status(404).json({ error_code: "NOT_FOUND", message_vi: "Không tìm thấy đường dẫn.", retryable: false }));
} else {
  app.get("/", (_req, res) => res.json({ ok: true, service: "soide-backend", api: "/api" }));
  app.use((_req, res) => res.status(404).json({ error_code: "NOT_FOUND", message_vi: "Không tìm thấy API.", retryable: false }));
}
app.use(errorHandler);

const server = app.listen(PORT, () => console.log(`[soide-backend] http://localhost:${PORT}`));

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[soide] nhận ${signal}, đang dừng...`);
  const force = setTimeout(() => {
    console.error("[soide] quá 10s, buộc thoát.");
    process.exit(1);
  }, 10_000);
  force.unref();
  server.close(async () => {
    // Chờ ngắn (tối đa 5s) cho các job đang chạy dở kết thúc sạch trước khi đóng SQLite.
    try {
      const waits = [waitForActiveCheckJobs(5000)];
      if (typeof scheduleIngestRun === "function") {
        const hasRunningIngest = Boolean(db.prepare("SELECT 1 FROM ingest_jobs WHERE status='processing' LIMIT 1").get());
        if (hasRunningIngest) {
          waits.push(Promise.race([
            Promise.resolve(scheduleIngestRun()),
            new Promise((resolve) => { const t = setTimeout(resolve, 5000); t.unref?.(); }),
          ]));
        }
      }
      await Promise.allSettled(waits);
    } catch {}
    // Gộp WAL về DB chính rồi truncate để file .db-wal không phình mãi.
    try { db.exec("PRAGMA wal_checkpoint(TRUNCATE);"); } catch {}
    try { db.close(); } catch {}
    clearTimeout(force);
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("unhandledRejection", (e) => {
  console.error("[soide] unhandledRejection:", e?.message || e);
});
process.on("uncaughtException", (e) => {
  console.error("[soide] uncaughtException:", e);
  shutdown("uncaughtException");
});

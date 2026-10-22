import "dotenv/config";
import express from "express";
import cors from "cors";
import { initDb, purgeOld, db } from "./db/db.js";
import apiRouter from "./routes/index.js";
import { rateLimit, inputLimit } from "./middleware/rateLimit.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { CURRENT_USER, corsOrigins, validateEnv } from "./config.js";

const envProblems = validateEnv();
if (envProblems.length) {
  console.error("[soide] CẤU HÌNH KHÔNG HỢP LỆ:\n- " + envProblems.join("\n- "));
  process.exit(1);
}

const app = express();
const PORT = process.env.PORT || 8010;

app.set("trust proxy", 1);
// Chỉ cho phép origin khai báo (mặc định Vite dev). Cần mở rộng thì đặt CORS_ORIGIN.
app.use(cors({ origin: corsOrigins() }));
app.use(express.json({ limit: "200kb" }));
// Chế độ 1 người dùng: server tự gán user, KHÔNG đọc x-user-id từ client.
app.use((req, _res, next) => { req.user = { id: CURRENT_USER }; next(); });
app.use(inputLimit);
app.use(rateLimit({ windowMs: 60_000, max: Number(process.env.RATE_LIMIT_MAX || 30) }));

app.get("/health", (_req, res) => {
  try {
    db.prepare("SELECT 1").get();
    res.json({ ok: true, service: "soide-backend", db: "ok" });
  } catch {
    res.status(503).json({ ok: false, service: "soide-backend", db: "error" });
  }
});
app.get("/", (_req, res) => res.json({ ok: true, service: "soide-backend", api: "/api" }));

initDb();
try { const n = purgeOld(30); if (n) console.log(`[soide] purged ${n} checks >30d`); } catch {}
// Job nạp sách chạy trong RAM; sau restart phải nối lại hoặc báo thất bại,
// không được để người dùng nhìn thanh tiến độ đứng yên mãi.
try {
  const { recoverJobs } = await import("./modules/knowledge/jobs.js");
  recoverJobs();
} catch (e) { console.error("[job] không khôi phục được job cũ:", e?.message || e); }
try {
  const { recoverCheckJobs } = await import("./routes/checks.js");
  recoverCheckJobs();
} catch (e) { console.error("[check-job] không khôi phục được job cũ:", e?.message || e); }
app.use("/api", apiRouter);
app.use((_req, res) => res.status(404).json({ error_code: "NOT_FOUND", message_vi: "Không tìm thấy API.", retryable: false }));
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
  server.close(() => {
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

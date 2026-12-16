// Quota + chi phí (T18). Một nguồn sự thật cho paywall và log cost.
// Bảng users giữ nguyên plan/monthly_quota/used_this_month; thêm cột đo chi phí AI.
import { db } from "../../db/db.js";
import { CURRENT_USER, freeQuota, quotaUnlimited } from "../../config.js";

let _spSeq = 0;

function runInTx(fn) {
  let useSavepoint = false;
  let spName = "";
  try {
    db.exec("BEGIN IMMEDIATE");
  } catch (e) {
    if (/cannot start a transaction within a transaction/i.test(e?.message || "")) {
      useSavepoint = true;
      spName = `sp_quota_${++_spSeq}`;
      db.exec(`SAVEPOINT ${spName}`);
    } else {
      throw e;
    }
  }
  try {
    const out = fn();
    db.exec(useSavepoint ? `RELEASE SAVEPOINT ${spName}` : "COMMIT");
    return out;
  } catch (e) {
    try {
      if (useSavepoint) {
        db.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
        db.exec(`RELEASE SAVEPOINT ${spName}`);
      } else {
        db.exec("ROLLBACK");
      }
    } catch {}
    throw e;
  }
}

// Reset số đã dùng nếu sang tháng mới (so sánh chuỗi YYYY-MM để không cần cột tháng).
function currentMonth() {
  return new Date().toISOString().slice(0, 7);
}

function quotaExceededError(used, quota) {
  const left = Math.max(0, quota - used);
  const e = new Error(`Đã dùng ${used}/${quota} câu trong tháng này. Hết lượt miễn phí — nâng cấp Premium để không giới hạn câu.`);
  e.code = "QUOTA_EXCEEDED";
  e.status = 402; // Payment Required
  e.retryable = false;
  e.upgrade_hint = { code: "QUOTA_EXCEEDED", plan: "premium", message_vi: "Nâng cấp Premium để kiểm tra không giới hạn câu." };
  e.quota_left = left;
  return e;
}

export function ensureUser(id = CURRENT_USER) {
  let u = db.prepare("SELECT * FROM users WHERE id=?").get(id);
  const month = currentMonth();
  // Không hardcode premium cho user demo. Mở khoá không giới hạn phải do
  // QUOTA_UNLIMITED=1 (hoặc plan='premium' trong DB) quyết định.
  const unlimited = quotaUnlimited();
  const isAdminKey = id === "admin-key";
  const defaultPlan = (unlimited || isAdminKey) ? "premium" : "free";
  const defaultQuota = (unlimited || isAdminKey) ? 999999 : freeQuota();
  if (!u) {
    db.prepare("INSERT OR IGNORE INTO users(id, display_name, plan, monthly_quota, used_this_month, quota_month, byod_ingests_month) VALUES(?,?,?,?,?,?,0)")
      .run(id, id === CURRENT_USER ? "GV Demo" : (isAdminKey ? "Admin API" : "User " + id), defaultPlan, defaultQuota, 0, month);
    u = db.prepare("SELECT * FROM users WHERE id=?").get(id);
  } else if (!u.quota_month) {
    // Dữ liệu cũ có quota_month IS NULL: chỉ backfill tháng hiện tại, KHÔNG xóa used_this_month.
    db.prepare("UPDATE users SET quota_month=? WHERE id=? AND quota_month IS NULL").run(month, id);
    u = db.prepare("SELECT * FROM users WHERE id=?").get(id);
  } else if (u.quota_month !== month) {
    // Sang tháng mới -> reset quota + bộ đếm BYOD tháng, KHÔNG đụng thống kê dài hạn.
    db.prepare("UPDATE users SET used_this_month=0, byod_ingests_month=0, quota_month=? WHERE id=? AND quota_month!=?").run(month, id, month);
    u = db.prepare("SELECT * FROM users WHERE id=?").get(id);
  }
  return u;
}

// Kiểm tra trước khi tạo check: đủ câu trong quota không?
// Free = giới hạn theo câu/tháng. Premium (plan='premium') = không giới hạn (gói tháng).
export function checkQuota(questionsCount, userId = CURRENT_USER) {
  const u = ensureUser(userId);
  const quota = Number(u.monthly_quota ?? freeQuota());
  const used = Number(u.used_this_month ?? 0);
  const unlimited = String(u.plan || "free").toLowerCase() === "premium" || quotaUnlimited();
  if (unlimited) {
    return { ok: true, plan: u.plan || "premium", quota_left: null, unlimited: true };
  }
  const left = quota - used;
  if (left < questionsCount) {
    throw quotaExceededError(used, quota);
  }
  return { ok: true, plan: u.plan, quota_left: left - questionsCount, unlimited: false };
}

// Đặt chỗ quota NGUYÊN TỬ (chống race TOCTOU khi gửi nhiều request song song).
export function reserveQuota(count, userId = CURRENT_USER) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  return runInTx(() => {
    const u = ensureUser(userId);
    const defaultFree = freeQuota();
    if (quotaUnlimited()) {
      if (n > 0) {
        db.prepare("UPDATE users SET used_this_month = used_this_month + ? WHERE id=?").run(n, userId);
      }
      return { ok: true, plan: u.plan || "premium", quota_left: null, unlimited: true, reserved: n };
    }
    if (n === 0) {
      const st = checkQuota(0, userId);
      return { ...st, reserved: 0 };
    }
    const r = db.prepare(
      `UPDATE users
       SET used_this_month = used_this_month + ?
       WHERE id = ?
         AND (lower(COALESCE(plan, 'free')) = 'premium' OR used_this_month + ? <= COALESCE(monthly_quota, ?))`
    ).run(n, userId, n, defaultFree);
    if (r.changes !== 1) {
      const cur = db.prepare("SELECT monthly_quota, used_this_month FROM users WHERE id=?").get(userId);
      throw quotaExceededError(Number(cur?.used_this_month ?? 0), Number(cur?.monthly_quota ?? defaultFree));
    }
    const after = db.prepare("SELECT plan, monthly_quota, used_this_month FROM users WHERE id=?").get(userId);
    const isPrem = String(after?.plan || "free").toLowerCase() === "premium";
    const qLim = Number(after?.monthly_quota ?? defaultFree);
    const qUsed = Number(after?.used_this_month ?? 0);
    return {
      ok: true,
      plan: isPrem ? "premium" : (after?.plan || "free"),
      quota_left: isPrem ? null : Math.max(0, qLim - qUsed),
      unlimited: isPrem,
      reserved: n,
    };
  });
}

// Trả lại slot quota đã đặt chỗ nhưng không dùng hết (không bao giờ giảm dưới 0).
export function releaseQuota(count, userId = CURRENT_USER) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (n <= 0) return 0;
  db.prepare("UPDATE users SET used_this_month = MAX(0, used_this_month - ?) WHERE id=?").run(n, userId);
  return n;
}

// Ghi nhận sau khi tạo check thành công (giữ tương thích cho caller/test cũ).
export function consumeQuota(questionsCount, userId = CURRENT_USER) {
  db.prepare("UPDATE users SET used_this_month = used_this_month + ? WHERE id=?").run(questionsCount, userId);
}

// Hoàn quota khi chạy nền thất bại. Nguyên tử trong transaction: chỉ hoàn 1 lần
// (UPDATE checks SET quota_charged=0 WHERE id=? AND quota_charged>0 AND status!='done'),
// không bao giờ hoàn cho đề đã 'done', và chỉ hoàn nếu tạo trong tháng hiện tại.
export function refundQuota(checkId) {
  return runInTx(() => {
    const c = db.prepare("SELECT user_id, quota_charged, status, created_at FROM checks WHERE id=?").get(checkId);
    if (!c || c.status === "done" || !Number(c.quota_charged)) return 0;
    const charged = Number(c.quota_charged);
    const upd = db.prepare("UPDATE checks SET quota_charged=0 WHERE id=? AND quota_charged>0 AND status!='done'").run(checkId);
    if (upd.changes !== 1) return 0;
    const sameMonth = !c.created_at || String(c.created_at).slice(0, 7) === currentMonth();
    if (sameMonth) {
      db.prepare("UPDATE users SET used_this_month = MAX(0, used_this_month - ?) WHERE id=?").run(charged, c.user_id);
    }
    return sameMonth ? charged : 0;
  });
}

// Ghi log chi phí AI (USD) + telemetry (cache_hits, retries, rate_limited). Không chặn luồng chính nếu lỗi.
export function recordCost({
  checkId,
  userId = CURRENT_USER,
  model,
  inputTokens = 0,
  outputTokens = 0,
  cachedTokens = 0,
  costUSD = 0,
  cacheHits = 0,
  retries = 0,
  rateLimited = 0,
}) {
  try {
    db.prepare(
      "INSERT INTO ai_cost_log(check_id, user_id, model, input_tokens, output_tokens, cached_tokens, cost_usd, cache_hits, retries, rate_limited, at) VALUES(?,?,?,?,?,?,?,?,?,?,?)"
    ).run(
      checkId || null,
      userId || CURRENT_USER,
      model || "unknown",
      inputTokens,
      outputTokens,
      cachedTokens,
      costUSD,
      cacheHits,
      retries,
      rateLimited,
      new Date().toISOString()
    );
  } catch (e) {
    console.error("[quota] ghi ai_cost_log lỗi:", e?.message || e);
  }
}

// Tổng chi phí AI tích luỹ (để báo cáo T21: đơn giá thực/câu).
export function totalCost(userId = null) {
  const r = userId
    ? db.prepare("SELECT SUM(cost_usd) AS cost, SUM(input_tokens) AS tin, SUM(output_tokens) AS tout, SUM(cached_tokens) AS tcached, SUM(COALESCE(cache_hits,0)) AS chits, SUM(COALESCE(retries,0)) AS tretries, SUM(COALESCE(rate_limited,0)) AS trl, COUNT(*) AS calls FROM ai_cost_log WHERE user_id=?").get(userId)
    : db.prepare("SELECT SUM(cost_usd) AS cost, SUM(input_tokens) AS tin, SUM(output_tokens) AS tout, SUM(cached_tokens) AS tcached, SUM(COALESCE(cache_hits,0)) AS chits, SUM(COALESCE(retries,0)) AS tretries, SUM(COALESCE(rate_limited,0)) AS trl, COUNT(*) AS calls FROM ai_cost_log").get();
  return {
    costUSD: r?.cost || 0,
    inputTokens: r?.tin || 0,
    outputTokens: r?.tout || 0,
    cachedTokens: r?.tcached || 0,
    cacheHits: r?.chits || 0,
    retries: r?.tretries || 0,
    rateLimited: r?.trl || 0,
    calls: r?.calls || 0,
  };
}
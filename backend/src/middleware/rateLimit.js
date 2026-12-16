export function rateLimit({ windowMs = 60_000, max = 30, skip = null, maxEntries = 10_000, keyByIp = false } = {}) {
  const hits = new Map();
  const cap = Math.max(1, Number(maxEntries) || 10_000);
  setInterval(() => {
    const now = Date.now();
    for (const [k, arr] of hits) {
      const f = arr.filter((t) => now - t < windowMs);
      if (!f.length) hits.delete(k); else hits.set(k, f);
    }
  }, windowMs).unref?.();
  return (req, res, next) => {
    if (typeof skip === "function" && skip(req)) return next();
    const limit = typeof max === "function" ? Number(max(req)) : Number(max);
    // Key lấy từ user đã xác thực hoặc IP thực — tránh gom tất cả khách chưa đăng nhập vào chung 1 bucket.
    const key = (!keyByIp && req.user?.authenticated) ? `u:${req.user.id}` : `ip:${req.ip || "local"}`;
    const now = Date.now();
    const prev = hits.get(key);
    const arr = (prev || []).filter((t) => now - t < windowMs);
    arr.push(now);
    if (hits.has(key)) {
      hits.delete(key);
    } else if (hits.size >= cap) {
      const oldest = hits.keys().next().value;
      if (oldest !== undefined) hits.delete(oldest);
    }
    hits.set(key, arr);
    if (Number.isFinite(limit) && limit > 0 && arr.length > limit) {
      res.setHeader?.("Retry-After", String(Math.ceil(windowMs / 1000)));
      const e = new Error("Quá nhiều yêu cầu, vui lòng thử lại sau.");
      e.status = 429; e.code = "RATE_LIMITED"; e.retryable = true;
      return next(e);
    }
    next();
  };
}

export function inputLimit(req, _res, next) {
  const t = req.body?.exam_text;
  if (t != null && typeof t !== "string") {
    const e = new Error("exam_text phải là chuỗi văn bản.");
    e.status = 400; e.code = "BAD_REQUEST"; e.retryable = false;
    return next(e);
  }
  if (typeof t === "string" && t.length > 20_000) {
    const e = new Error("Nội dung quá dài (tối đa ~20.000 ký tự). Hãy chia nhỏ.");
    e.status = 413; e.code = "INPUT_TOO_LONG"; e.retryable = false;
    return next(e);
  }
  const qs = req.body?.questions;
  if (qs != null && !Array.isArray(qs)) {
    const e = new Error("questions phải là mảng câu hỏi.");
    e.status = 400; e.code = "BAD_REQUEST"; e.retryable = false;
    return next(e);
  }
  if (Array.isArray(qs) && qs.length > 50) {
    const e = new Error("Tối đa 50 câu/lần.");
    e.status = 413; e.code = "INPUT_TOO_LONG"; e.retryable = false;
    return next(e);
  }
  next();
}

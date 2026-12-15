export function rateLimit({ windowMs = 60_000, max = 30, skip = null } = {}) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, arr] of hits) {
      const f = arr.filter((t) => now - t < windowMs);
      if (!f.length) hits.delete(k); else hits.set(k, f);
    }
  }, windowMs).unref?.();
  return (req, res, next) => {
    if (typeof skip === "function" && skip(req)) return next();
    // Key lấy từ user đã xác thực hoặc IP thực — tránh gom tất cả khách chưa đăng nhập vào chung 1 bucket.
    const key = req.user?.authenticated ? `u:${req.user.id}` : `ip:${req.ip || "local"}`;
    const now = Date.now();
    const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
    arr.push(now); hits.set(key, arr);
    if (arr.length > max) {
      res.setHeader?.("Retry-After", String(Math.ceil(windowMs / 1000)));
      const e = new Error("Quá nhiều yêu cầu, thử lại sau 1 phút."); e.status = 429; e.code = "RATE_LIMITED"; e.retryable = true; return next(e);
    }
    next();
  };
}

export function inputLimit(req, _res, next) {
  const t = req.body?.exam_text;
  if (typeof t === "string" && t.length > 20_000) {
    const e = new Error("Nội dung quá dài (tối đa ~20.000 ký tự). Hãy chia nhỏ.");
    e.status = 413; e.code = "INPUT_TOO_LONG"; e.retryable = false;
    return next(e);
  }
  const n = req.body?.questions?.length ?? 0;
  if (n > 50) {
    const e = new Error("Tối đa 50 câu/lần.");
    e.status = 413; e.code = "INPUT_TOO_LONG"; e.retryable = false;
    return next(e);
  }
  next();
}

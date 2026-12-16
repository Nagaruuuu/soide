export function errorHandler(e, _req, res, _next) {
  if (res.headersSent) return _next(e);
  let status = e?.status || 500;
  let code = e?.code || "INTERNAL";
  let message = e?.message || "Yêu cầu không hợp lệ.";
  let retryable = !!e?.retryable;

  if (e?.type === "entity.parse.failed" || (e instanceof SyntaxError && e?.status === 400 && "body" in e)) {
    status = 400;
    code = "BAD_JSON";
    message = "Dữ liệu JSON không hợp lệ.";
    retryable = false;
  } else if (e?.type === "entity.too.large") {
    status = 413;
    code = "PAYLOAD_TOO_LARGE";
    message = "Dữ liệu gửi lên vượt quá giới hạn cho phép.";
    retryable = false;
  }

  const isInternal = status >= 500;
  if (isInternal) {
    console.error("[SERVER ERROR]", e);
  }
  const body = {
    error_code: code,
    message_vi: isInternal ? "Lỗi hệ thống, vui lòng thử lại sau." : message,
    retryable,
  };
  // T18: lỗi paywall mang upgrade_hint để FE hiện upsell mà không parse message.
  if (e?.upgrade_hint) body.upgrade_hint = e.upgrade_hint;
  // Lỗi quota cũng trả quota để FE chặn sớm và đổi sang màn nâng cấp.
  if (e?.quota_left !== undefined) body.quota_left = e.quota_left;
  res.status(status).json(body);
}

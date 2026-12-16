function shouldDispatchAuthRequired(status, data, path) {
  return (
    status === 401 &&
    data?.error_code === "AUTH_REQUIRED" &&
    !String(path || "").startsWith("/api/auth/")
  );
}

export async function api(path, opts = {}) {
  const { headers: customHeaders, ...restOpts } = opts;
  const r = await fetch(path, {
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(customHeaders || {}) },
    ...restOpts,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const detail = data.message_vi || data.error || (r.status ? `Lỗi kết nối máy chủ (${r.status})` : "Lỗi hệ thống.");
    const e = new Error(detail);
    e.status = r.status;
    e.code = data.error_code;
    e.retryable = data.retryable;
    if (shouldDispatchAuthRequired(r.status, data, path) && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("soide:auth-required", { detail: data }));
    }
    throw e;
  }
  return data;
}

export const listChecks = (opts = {}) => api("/api/checks", opts);
export const getMe = (opts = {}) => api("/api/me", opts);
export const authRegister = (payload) => api("/api/auth/register", { method: "POST", body: JSON.stringify(payload) });
export const authLogin = (payload) => api("/api/auth/login", { method: "POST", body: JSON.stringify(payload) });
export const authLogout = () => api("/api/auth/logout", { method: "POST" });

export const previewExam = (exam_text, opts = {}) => api("/api/checks/preview", { method: "POST", body: JSON.stringify({ exam_text }), ...opts });
export const createCheck = (payload, opts = {}) => api("/api/checks", { method: "POST", body: JSON.stringify(payload), ...opts });
export const runCheck = (id, body = {}, opts = {}) => api(`/api/checks/${id}/run`, { method: "POST", body: JSON.stringify(body), ...opts });
// Chạy nền: trả { job_id, check_id, reused } ngay; poll getCheckJob tới khi done/error.
export const runCheckAsync = (id, body = {}, opts = {}) => api(`/api/checks/${id}/run-async`, { method: "POST", body: JSON.stringify(body), ...opts });
export const getCheckJob = (jobId, opts = {}) => api(`/api/check-jobs/${jobId}`, opts);
export const getResults = (id, opts = {}) => api(`/api/checks/${id}/results`, opts);
export const reviewFinding = (qid, finding_id, action) => api(`/api/results/${qid}`, { method: "PATCH", body: JSON.stringify({ finding_id, action }) });
export const getReport = (id, opts = {}) => api(`/api/checks/${id}/report`, opts);
export const deleteCheck = (id) => api(`/api/checks/${id}`, { method: "DELETE" });

// Kho tài liệu đối chiếu riêng của giáo viên (BYOD) & mục lục CT GDPT 2018
export const listSyllabi = (opts = {}) => api("/api/syllabus", opts);
export const listTextbooks = (opts = {}) => api("/api/textbooks", opts);
export const getTextbookJob = (jobId, opts = {}) => api(`/api/textbooks/jobs/${jobId}`, opts);
export const deleteTextbook = (id) => api(`/api/textbooks/${id}`, { method: "DELETE" });

export async function uploadTextbook({ file, subject, grade, bookSeries, title, signal }, opts = {}) {
  const form = new FormData();
  form.append("file", file);
  if (subject) form.append("subject", subject);
  if (grade) form.append("grade", grade);
  if (bookSeries) form.append("bookSeries", bookSeries);
  if (title) form.append("title", title);
  const resolvedSignal = signal || opts?.signal;
  const r = await fetch("/api/textbooks", {
    method: "POST",
    credentials: "include",
    body: form,
    ...(resolvedSignal ? { signal: resolvedSignal } : {}),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(data.message_vi || "Không tải lên được tài liệu đối chiếu.");
    e.status = r.status;
    e.code = data.error_code;
    e.retryable = data.retryable;
    if (shouldDispatchAuthRequired(r.status, data, "/api/textbooks") && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("soide:auth-required", { detail: data }));
    }
    throw e;
  }
  return data;
}

// Upload file đề (.docx/.pdf/.txt) -> trích xuất text thuần code ở server (không AI).
// Dùng FormData nên không set Content-Type thủ công (browser tự gắn boundary).
export async function extractFile(file, opts = {}) {
  const form = new FormData();
  form.append("file", file);
  const r = await fetch("/api/files/extract", {
    method: "POST",
    credentials: "include",
    body: form,
    ...(opts?.signal ? { signal: opts.signal } : {}),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(data.message_vi || "Không đọc được file.");
    e.status = r.status;
    e.code = data.error_code;
    e.retryable = data.retryable;
    if (shouldDispatchAuthRequired(r.status, data, "/api/files/extract") && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("soide:auth-required", { detail: data }));
    }
    throw e;
  }
  return data; // { text, fileType, pageCount?, warnings[], metadata{} }
}

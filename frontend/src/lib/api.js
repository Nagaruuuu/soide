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
    if (r.status === 401 && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("soide:auth-required", { detail: data }));
    }
    throw e;
  }
  return data;
}

export const listChecks = () => api("/api/checks");
export const getMe = () => api("/api/me");
export const authRegister = (payload) => api("/api/auth/register", { method: "POST", body: JSON.stringify(payload) });
export const authLogin = (payload) => api("/api/auth/login", { method: "POST", body: JSON.stringify(payload) });
export const authLogout = () => api("/api/auth/logout", { method: "POST" });

export const previewExam = (exam_text) => api("/api/checks/preview", { method: "POST", body: JSON.stringify({ exam_text }) });
export const createCheck = (payload) => api("/api/checks", { method: "POST", body: JSON.stringify(payload) });
export const runCheck = (id, body = {}) => api(`/api/checks/${id}/run`, { method: "POST", body: JSON.stringify(body) });
// Chạy nền: trả { job_id, check_id, reused } ngay; poll getCheckJob tới khi done/error.
export const runCheckAsync = (id, body = {}) => api(`/api/checks/${id}/run-async`, { method: "POST", body: JSON.stringify(body) });
export const getCheckJob = (jobId, opts = {}) => api(`/api/check-jobs/${jobId}`, opts);
export const getResults = (id) => api(`/api/checks/${id}/results`);
export const reviewFinding = (qid, finding_id, action) => api(`/api/results/${qid}`, { method: "PATCH", body: JSON.stringify({ finding_id, action }) });
export const getReport = (id) => api(`/api/checks/${id}/report`);
export const deleteCheck = (id) => api(`/api/checks/${id}`, { method: "DELETE" });

// Kho tài liệu đối chiếu riêng của giáo viên (BYOD) & mục lục CT GDPT 2018
export const listSyllabi = () => api("/api/syllabus");
export const listTextbooks = () => api("/api/textbooks");
export const getTextbookJob = (jobId, opts = {}) => api(`/api/textbooks/jobs/${jobId}`, opts);
export const deleteTextbook = (id) => api(`/api/textbooks/${id}`, { method: "DELETE" });

export async function uploadTextbook({ file, subject, grade, bookSeries, title }) {
  const form = new FormData();
  form.append("file", file);
  if (subject) form.append("subject", subject);
  if (grade) form.append("grade", grade);
  if (bookSeries) form.append("bookSeries", bookSeries);
  if (title) form.append("title", title);
  const r = await fetch("/api/textbooks", { method: "POST", credentials: "include", body: form });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(data.message_vi || "Không tải lên được tài liệu đối chiếu.");
    e.status = r.status;
    e.code = data.error_code;
    e.retryable = data.retryable;
    if (r.status === 401 && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("soide:auth-required", { detail: data }));
    }
    throw e;
  }
  return data;
}

// Upload file đề (.docx/.pdf/.txt) -> trích xuất text thuần code ở server (không AI).
// Dùng FormData nên không set Content-Type thủ công (browser tự gắn boundary).
export async function extractFile(file) {
  const form = new FormData();
  form.append("file", file);
  const r = await fetch("/api/files/extract", { method: "POST", credentials: "include", body: form });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(data.message_vi || "Không đọc được file.");
    e.status = r.status;
    e.code = data.error_code;
    e.retryable = data.retryable;
    if (r.status === 401 && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("soide:auth-required", { detail: data }));
    }
    throw e;
  }
  return data; // { text, fileType, pageCount?, warnings[], metadata{} }
}

export function guessGroup(subject = "") {
  const s = String(subject).toLowerCase();
  if (/toán|toan|lý|vật lý|hóa/.test(s)) return "T";
  if (/anh|english|tin/.test(s)) return "N";
  return "H";
}

import React, { useState } from "react";
import { IconFileText, IconTrash, IconPlus, IconInfo } from "../components/Icons.jsx";
import Toast from "../components/Toast.jsx";

// Quản lý tài liệu SGK cho RAG.
//
// Cảnh báo thời gian là BẮT BUỘC, không phải chi tiết trang trí: một cuốn PDF 170
// trang hỏng font phải OCR (~9 phút) trước khi nạp được. Giấu điều đó thì GV nghĩ
// app treo. Nạp theo từng chương vẫn được nhưng mỗi lần nhanh hơn nhiều.
const SUGGESTION = "Sách dạy của tôi / tài liệu tôi soạn. Không tải sách có bản quyền của NXB.";

export default function Knowledge() {
  const [books, setBooks] = useState([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState(null);
  const [form, setForm] = useState({ subject: "Tin học", grade: "10", bookSeries: "", title: "" });
  const [result, setResult] = useState(null);
  const [toast, setToast] = useState(null);

  async function load() {
    setLoading(true);
    try {
      const r = await fetch("/api/textbooks");
      const d = await r.json();
      setBooks(d.textbooks || []);
    } catch {
      setToast("Không tải được danh sách tài liệu.");
    } finally {
      setLoading(false);
    }
  }

  async function upload() {
    if (!file) return;
    setBusy(true);
    setResult(null);
    const fd = new FormData();
    fd.append("file", file);
    for (const k of ["subject", "grade", "bookSeries", "title"]) if (form[k]) fd.append(k, form[k]);
    try {
      const r = await fetch("/api/textbooks", { method: "POST", body: fd });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message_vi || "Không nạp được tài liệu.");
      setResult(d);
      setFile(null);
      load();
    } catch (e) {
      setResult({ error: e.message });
    } finally {
      setBusy(false);
    }
  }

  async function remove(id) {
    if (!confirm("Xoá tài liệu này cùng toàn bộ nội dung đã nạp?")) return;
    await fetch(`/api/textbooks/${id}`, { method: "DELETE" });
    load();
  }

  return (
    <div className="knowledge-page">
      <h2 className="page-title">Tài liệu đối chiếu (SGK)</h2>

      <div className="kb-note">
        <IconInfo size={15} />
        <div>
          <p>
            Mỗi câu hỏi sẽ được tìm đoạn sách gần nhất và hiện kèm nguồn để GV đối chiếu.
            Nếu sách không đọc được chữ (bản PDF scan), hệ thống sẽ tự nhận dạng bằng OCR.
          </p>
          <p className="kb-note-warn">
            <strong>PDF nhiều trang có thể mất vài phút</strong> (170 trang khoảng 9 phút).
            Nên nạp từng chương riêng nếu tài liệu dài. {SUGGESTION}
          </p>
        </div>
      </div>

      <div className="kb-upload">
        <input type="file" accept=".docx,.pdf,.txt" onChange={(e) => setFile(e.target.files?.[0] || null)} />
        <div className="kb-form-grid">
          <input placeholder="Môn (vd: Tin học)" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} />
          <input placeholder="Lớp (vd: 10)" value={form.grade} onChange={(e) => setForm({ ...form, grade: e.target.value })} />
          <input placeholder="Bộ sách (vd: Chân trời sáng tạo)" value={form.bookSeries} onChange={(e) => setForm({ ...form, bookSeries: e.target.value })} />
          <input placeholder="Tên hiển thị (tuỳ chọn)" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        </div>
        <button className="btn-primary" disabled={!file || busy} onClick={upload}>
          <IconPlus size={15} />
          <span>{busy ? "Đang xử lý…" : "Nạp tài liệu"}</span>
        </button>
        {busy && <p className="kb-busy">Đang đọc tài liệu. Với PDF cần OCR, việc này có thể mất vài phút — đừng đóng trang.</p>}
      </div>

      {result && (
        <div className="kb-result">
          {result.error ? (
            <p className="kb-error">{result.error}</p>
          ) : (
            <>
              <p>
                <strong>Đã nạp:</strong> {result.textbook?.title} — {result.ingested?.chunks} đoạn
                {result.ingested?.chars ? ` (${result.ingested.chars.toLocaleString("vi-VN")} ký tự)` : ""}.
              </p>
              {(result.warnings || []).map((w, i) => (
                <p key={i} className="kb-warning">{w}</p>
              ))}
            </>
          )}
        </div>
      )}

      <div className="kb-list">
        <h3>Tài liệu đang dùng ({books.length})</h3>
        {loading && <p>Đang tải…</p>}
        {!loading && !books.length && <p className="kb-empty">Chưa nạp tài liệu nào. Câu hỏi sẽ được kiểm bằng code + phản biện AI, chưa có đối chiếu SGK.</p>}
        {books.map((b) => (
          <div key={b.id} className="kb-item">
            <IconFileText size={15} />
            <div className="kb-item-main">
              <span className="kb-item-title">{b.title || "(chưa đặt tên)"}</span>
              <span className="kb-item-meta">
                {b.subject} · lớp {b.grade}{b.book_series ? ` · ${b.book_series}` : ""} · {b.chunk_count} đoạn
                {b.text_source === "ocr" ? " · nguồn: OCR (có thể sai chính tả)" : ""}
              </span>
            </div>
            <button className="btn-ghost" onClick={() => remove(b.id)} title="Xoá">
              <IconTrash size={14} />
            </button>
          </div>
        ))}
      </div>

      {toast && <Toast message={toast} onClose={() => setToast(null)} />}
    </div>
  );
}
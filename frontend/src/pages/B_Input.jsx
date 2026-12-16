import React, { useState, useEffect, useRef } from "react";
import { api, extractFile, runCheckAsync, getCheckJob, listTextbooks, uploadTextbook, getTextbookJob, deleteTextbook } from "../lib/api.js";
import CheckResultsPanel from "../components/CheckResultsPanel.jsx";

function sleepWithAbort(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

const DEFAULT_EXAM_SAMPLES = {
  "Tin học": `Câu 1: Thiết bị nào sau đây là thiết bị vào của máy tính?
A. Chuột (Mouse)
B. Màn hình (Monitor)
C. Máy in (Printer)
D. Loa (Speaker)
Đáp án: A

Câu 2: Dung lượng 1 GB (Gigabyte) tương đương với bao nhiêu Megabyte?
A. 1000 MB
B. 1024 MB
C. 1048 MB
D. 512 MB
Đáp án: B

Câu 3: Trong mạng máy tính, giao thức nào sau đây có thể dùng để truyền tải trang web an toàn?
A. HTTP
B. FTP
C. HTTPS
D. Tất cả đều đúng trong mọi trường hợp nếu xét mô hình dưới đây
Đáp án: C`,

  "Toán": `Câu 1: Giá trị của biểu thức 2 + 3 x 4 bằng bao nhiêu?
A. 20
B. 14
C. 12
D. 24
Đáp án: B

Câu 2: Một vật rơi tự do không vận tốc đầu từ độ cao h. Gia tốc trọng trường là g. Vận tốc của vật khi chạm đất là gì?
A. v = sqrt(2gh)
B. v = 2gh
C. v = sqrt(gh)
D. v = gh
Đáp án: A

Câu 3: Cho tam giác ABC vuông tại A. Khẳng định nào sau đây có thể đúng?
A. AB + AC < BC
B. AB^2 + AC^2 = BC^2
C. BC luôn ngắn hơn AB
D. Tất cả đều đúng trong mọi trường hợp nếu xét hình vẽ dưới đây
Đáp án: B`,

  "Ngữ văn": `Câu 1: Tác phẩm "Chí Phèo" của nhà văn Nam Cao được sáng tác vào năm nào?
A. 1941
B. 1945
C. 1930
D. 1954
Đáp án: A

Câu 2: Biện pháp tu từ nào được sử dụng trong câu: "Bàn tay ta làm nên tất cả / Có sức người sỏi đá cũng thành cơm"?
A. So sánh
B. Hoán dụ
C. Ẩn dụ
D. Nhân hóa
Đáp án: B`,
};

const MAX_PASTE_CHARS = 20000;

export default function CheckExamPage({ onDone, onGoToReport, currentCheckId, onClearCheck, user, authRequired = false, onRequireUpgrade, onToast }) {
  const [mode, setMode] = useState("file"); // "file" | "text"
  const [subject, setSubject] = useState("Tin học");
  const [grade, setGrade] = useState("Lớp 12");
  const [bookSeries, setBookSeries] = useState("Kết nối tri thức");
  const [checkLevel, setCheckLevel] = useState("standard"); // "standard" | "deep"
  const [answerMode, setAnswerMode] = useState("auto"); // "auto" | "yes" | "no"
  const [questionFormat, setQuestionFormat] = useState("auto"); // "auto" | "choice" | "essay"
  const [examText, setExamText] = useState("");
  const [fileText, setFileText] = useState("");
  const [uploadedFileName, setUploadedFileName] = useState("");
  const [uploadedFileInfo, setUploadedFileInfo] = useState("");
  const [extracting, setExtracting] = useState(false);
  const [loading, setLoading] = useState(false);
  const [currentStep, setCurrentStep] = useState(0); // 0 = idle, 1..4
  const [progressPct, setProgressPct] = useState(0);
  const [stageText, setStageText] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [byodOpen, setByodOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [byodDocs, setByodDocs] = useState([]);
  const [byodLimits, setByodLimits] = useState({ maxBooks: 1, maxMb: 5, used_books: 0 });
  const [byodUploading, setByodUploading] = useState(false);
  const [byodMsg, setByodMsg] = useState("");

  const hasExam = mode === "file"
    ? Boolean(uploadedFileName && !extracting && fileText && fileText.trim().length > 0)
    : Boolean(examText && examText.trim().length > 0);

  const STEPS = [
    { id: 1, label: "Đọc đề", desc: "Đang phân tích nội dung và cấu trúc đề..." },
    { id: 2, label: "Kiểm tra đáp án", desc: "Đang kiểm tra logic và đáp án từng câu..." },
    { id: 3, label: "Đối chiếu chuẩn", desc: "Đang đối chiếu đáp án và chuẩn chương trình..." },
    { id: 4, label: "Tổng hợp báo cáo", desc: "Đang hoàn thiện biên bản & ma trận CV 7991..." },
  ];

  // Results state if showing results on this page
  const [resultsData, setResultsData] = useState(null);
  const [severityFilter, setSeverityFilter] = useState("all");
  const abortCtrlRef = useRef(null);
  const resultsAbortRef = useRef(null);
  const resultsReqIdRef = useRef(0);
  const fileAbortRef = useRef(null);
  const fileReqIdRef = useRef(0);

  const subjectsList = ["Tin học", "Toán", "Ngữ văn", "Tiếng Anh", "Vật lý", "Hóa học", "Lịch sử", "Địa lý", "Sinh học", "GDCD", "Khác"];

  useEffect(() => {
    abortCtrlRef.current = new AbortController();
    return () => {
      abortCtrlRef.current?.abort();
      resultsAbortRef.current?.abort();
      fileAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (currentCheckId) {
      if (resultsData?.check?.id !== currentCheckId) {
        loadResults(currentCheckId);
      }
    } else {
      resultsAbortRef.current?.abort();
      resultsReqIdRef.current += 1;
      setResultsData(null);
    }
  }, [currentCheckId]);

  useEffect(() => {
    if (byodOpen) loadByodDocs();
  }, [byodOpen]);

  async function loadByodDocs() {
    try {
      const res = await listTextbooks({ signal: abortCtrlRef.current?.signal });
      if (abortCtrlRef.current?.signal?.aborted) return;
      setByodDocs(res.textbooks || []);
      if (res.limits) setByodLimits(res.limits);
    } catch {
      // ignore
    }
  }

  async function handleByodUpload(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || byodUploading) return;
    setByodUploading(true);
    setByodMsg("Đang tải tài liệu đối chiếu lên...");
    const signal = abortCtrlRef.current?.signal;
    try {
      const res = await uploadTextbook({
        file,
        subject,
        grade: grade.replace("Lớp ", ""),
        bookSeries: bookSeries === "Khác / Đề chung" ? "chung" : bookSeries,
        title: file.name.replace(/\.[^/.]+$/, ""),
      }, { signal });
      if (signal?.aborted) return;
      const deadline = Date.now() + 5 * 60 * 1000;
      let pollMs = 1000;
      for (;;) {
        await sleepWithAbort(pollMs, signal);
        let job;
        try {
          job = await getTextbookJob(res.job_id, { signal });
          pollMs = 1000;
        } catch (pollErr) {
          if (pollErr?.status === 429 || pollErr?.retryable) {
            pollMs = Math.min(5000, Math.round(pollMs * 1.5));
            if (Date.now() > deadline) throw new Error("Quá thời gian xử lý tài liệu.");
            continue;
          }
          throw pollErr;
        }
        if (job.status === "done") {
          setByodMsg(`Đã nạp xong "${file.name}" (${job.result?.ingested?.chunks || 0} đoạn).`);
          await loadByodDocs();
          break;
        }
        if (job.status === "error") {
          throw new Error(job.message_vi || "Không nạp được tài liệu.");
        }
        setByodMsg(`${job.stage || "Đang xử lý"} (${job.progress || 0}%)...`);
        if (Date.now() > deadline) throw new Error("Quá thời gian xử lý tài liệu.");
      }
    } catch (err) {
      if (err?.name === "AbortError" || signal?.aborted) return;
      if (err.status === 402 || err.code === "BYOD_LIMIT_REACHED") {
        onRequireUpgrade?.(err.message);
      }
      setByodMsg(err.message || "Lỗi tải tài liệu.");
    } finally {
      if (!signal?.aborted) setByodUploading(false);
    }
  }

  async function handleByodDelete(doc) {
    if (!window.confirm(`Thầy/Cô có chắc chắn muốn xóa tài liệu "${doc.title}"?`)) return;
    try {
      await deleteTextbook(doc.id);
      setByodMsg("Đã xóa tài liệu đối chiếu.");
      await loadByodDocs();
    } catch (err) {
      setByodMsg(err.message || "Không xóa được tài liệu.");
    }
  }

  async function loadResults(id) {
    resultsAbortRef.current?.abort();
    const ctrl = new AbortController();
    resultsAbortRef.current = ctrl;
    const reqId = ++resultsReqIdRef.current;
    setResultsData(null);
    setErrorMsg("");
    try {
      const d = await api(`/api/checks/${id}/results`, { signal: ctrl.signal });
      if (ctrl.signal.aborted || reqId !== resultsReqIdRef.current) return;
      setResultsData(d);
    } catch (err) {
      if (err?.name === "AbortError" || ctrl.signal.aborted || reqId !== resultsReqIdRef.current) return;
      setResultsData(null);
      setErrorMsg(err?.message || "Không tải được kết quả thẩm định. Vui lòng thử lại.");
    }
  }

  async function processFile(file) {
    if (!file) return;
    fileAbortRef.current?.abort();
    const ctrl = new AbortController();
    fileAbortRef.current = ctrl;
    const reqId = ++fileReqIdRef.current;
    setUploadedFileName(file.name);
    setUploadedFileInfo("");
    setFileText("");
    setErrorMsg("");
    // Trích xuất ở server bằng code (mammoth/pdf-parse/đọc UTF-8), không gửi ra ngoài.
    setExtracting(true);
    try {
      const out = await extractFile(file, { signal: ctrl.signal });
      if (ctrl.signal.aborted || reqId !== fileReqIdRef.current) return;
      setFileText(out.text || "");
      const parts = [`Loại: ${out.fileType}`];
      if (out.pageCount) parts.push(`${out.pageCount} trang`);
      setUploadedFileInfo(parts.join(" · ") + (out.warnings?.length ? " — " + out.warnings.join(" ") : ""));
    } catch (err) {
      if (err?.name === "AbortError" || ctrl.signal.aborted || reqId !== fileReqIdRef.current) return;
      setUploadedFileName("");
      setFileText("");
      setUploadedFileInfo("");
      setErrorMsg(err.message + (err.code ? ` [${err.code}]` : ""));
    } finally {
      if (!ctrl.signal.aborted && reqId === fileReqIdRef.current) {
        setExtracting(false);
      }
    }
  }

  function handleClearSelectedFile() {
    fileAbortRef.current?.abort();
    fileReqIdRef.current += 1;
    setExtracting(false);
    setUploadedFileName("");
    setUploadedFileInfo("");
    setFileText("");
  }

  async function handleFileSelect(e) {
    const file = e.target.files?.[0];
    e.target.value = ""; // cho phép chọn lại cùng file
    await processFile(file);
  }

  async function handleCheck() {
    if (extracting) {
      setErrorMsg("File đang được trích xuất, vui lòng đợi xong rồi bấm thẩm định.");
      return;
    }
    if (!hasExam) {
      setErrorMsg(
        mode === "file"
          ? "Vui lòng tải tệp đề (.docx, .pdf, .txt) và đợi trích xuất xong để bắt đầu thẩm định."
          : "Vui lòng nhập/dán nội dung đề thi để bắt đầu thẩm định."
      );
      return;
    }
    setErrorMsg("");
    setLoading(true);
    setCurrentStep(1); // Bước 1: Đọc đề
    setProgressPct(10);
    setStageText("");
    const signal = abortCtrlRef.current?.signal;

    try {
      const title = mode === "file" && uploadedFileName
        ? `Đề ${subject} - ${uploadedFileName.replace(/\.[^/.]+$/, "")}`
        : `Đề ${subject} - ${grade} (${bookSeries})`;
      const textToAnalyze = mode === "file" ? fileText.trim() : examText.trim();

      // Bước 1: Đọc đề & gửi dữ liệu lên server
      const c = await api("/api/checks", {
        method: "POST",
        signal,
        body: JSON.stringify({
          title,
          subject,
          grade: grade.replace("Lớp ", ""),
          book_series: bookSeries === "Khác / Đề chung" ? "chung" : bookSeries,
          exam_text: textToAnalyze,
          check_level: checkLevel,
          has_answer: answerMode === "auto" ? "auto" : answerMode === "yes",
          question_format: questionFormat,
        }),
      });
      if (signal?.aborted) return;

      // Bước 2: Giải mù độc lập (Blind Solving Sandbox).
      // Chạy NỀN + poll: thẩm định có thể lâu hơn timeout proxy, nên không giữ
      // một HTTP request mở suốt quá trình. Server trả job_id ngay.
      setCurrentStep((prev) => Math.max(prev, 2));
      const { job_id } = await runCheckAsync(c.check_id, {}, { signal });
      if (signal?.aborted) return;
      const deadline = Date.now() + 15 * 60 * 1000;
      let pollMs = 1000;
      for (;;) {
        await sleepWithAbort(pollMs, signal);
        let job;
        try {
          job = await getCheckJob(job_id, { signal });
          pollMs = 1000;
        } catch (pollErr) {
          if (pollErr?.status === 429 || pollErr?.retryable) {
            pollMs = Math.min(5000, Math.round(pollMs * 1.5));
            if (Date.now() > deadline) {
              const e = new Error("Thẩm định quá lâu (quá 15 phút). Vui lòng thử lại.");
              e.code = "TIMEOUT";
              throw e;
            }
            continue;
          }
          throw pollErr;
        }
        if (job.status === "done") break;
        if (job.status === "error") {
          const e = new Error(job.message_vi || "Thẩm định thất bại.");
          e.code = job.error_code;
          throw e;
        }
        const p = Number(job.progress || 0);
        setProgressPct((prev) => Math.max(prev, Math.min(99, p)));
        const mappedStep = p < 45 ? 1 : p < 65 ? 2 : p < 95 ? 3 : 4;
        setCurrentStep((prev) => Math.max(prev, mappedStep));
        if (job.stage) setStageText(job.stage);
        if (Date.now() > deadline) {
          const e = new Error("Thẩm định quá lâu (quá 15 phút). Vui lòng thử lại.");
          e.code = "TIMEOUT";
          throw e;
        }
      }

      // Bước 3: Đối soát đáp án & logic
      setCurrentStep((prev) => Math.max(prev, 3));
      const d = await api(`/api/checks/${c.check_id}/results`, { signal });
      if (signal?.aborted) return;
      setResultsData(d);

      // Bước 4: Xuất báo cáo & biên bản
      setCurrentStep(4);
      setProgressPct(100);
      setStageText("");

      setLoading(false);
      onDone(c.check_id);
    } catch (err) {
      if (err?.name === "AbortError" || signal?.aborted) return;
      setLoading(false);
      setCurrentStep(0);
      setProgressPct(0);
      setStageText("");
      if (err.status === 402 || err.code === "QUOTA_EXCEEDED" || err.code === "PREMIUM_REQUIRED") {
        onRequireUpgrade?.(err.message);
      }
      setErrorMsg(err.message || "Lỗi thẩm định đề thi.");
    }
  }

  async function handleReview(qid, fid, action) {
    if (!resultsData?.check?.id) return;
    try {
      await api(`/api/results/${qid}`, {
        method: "PATCH",
        body: JSON.stringify({ finding_id: fid, action }),
      });
      const d = await api(`/api/checks/${resultsData.check.id}/results`);
      setResultsData(d);
    } catch (err) {
      onToast?.("Lỗi: " + (err?.message || "Không cập nhật được trạng thái duyệt."));
    }
  }

  // If results exist and user wants to view them
  if (resultsData && resultsData.questions) {
    return (
      <CheckResultsPanel
        resultsData={resultsData}
        severityFilter={severityFilter}
        onSeverityFilter={setSeverityFilter}
        onReview={handleReview}
        onReset={() => {
          setResultsData(null);
          handleClearSelectedFile();
          setSeverityFilter("all");
          setErrorMsg("");
          onClearCheck?.();
        }}
        onGoToReport={onGoToReport}
      />
    );
  }

  return (
    <div className="spec-container">
      {/* Title & Subtitle */}
      <div style={{ textAlign: "center", marginBottom: 14 }}>
        <h1 className="spec-hero-title">
          Đề của bạn đã thực sự đúng?
        </h1>
        <p className="spec-hero-subtitle">
          Đồng hành hỗ trợ giáo viên đối soát câu hỏi mơ hồ, lệch đáp án và chuẩn kiến thức — <strong>AI hỗ trợ, không thay thế con người</strong>.
        </p>
      </div>

      {/* Floating Crisp Glass Card */}
      <div className="spec-card">
        {/* Upload Mode Tabs */}
        <div className="upload-mode-tabs">
          <button
            className={`upload-mode-tab ${mode === "file" ? "active" : ""}`}
            onClick={() => { setMode("file"); setErrorMsg(""); }}
          >
            Tải tệp đề
          </button>
          <button
            className={`upload-mode-tab ${mode === "text" ? "active" : ""}`}
            onClick={() => { setMode("text"); setErrorMsg(""); }}
          >
            Dán nội dung
          </button>
        </div>

        {/* Tab 1: Dropzone Box */}
        {mode === "file" ? (
          <div style={{ marginBottom: 16 }}>
            <label
              className="dropzone-box"
              style={{ display: "block", marginBottom: uploadedFileName ? 8 : 0 }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const f = e.dataTransfer?.files?.[0];
                if (f) processFile(f);
              }}
            >
              <input
                type="file"
                accept=".docx,.pdf,.txt"
                style={{ display: "none" }}
                onChange={handleFileSelect}
              />
              <div className="dropzone-icon" style={{ marginBottom: 6 }}>
                <svg
                  width="24"
                  height="24"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="#3b82f6"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                  <polyline points="14 2 14 8 20 8"></polyline>
                  <line x1="12" y1="12" x2="12" y2="18"></line>
                  <polyline points="9 15 12 12 15 15"></polyline>
                </svg>
              </div>
              <div className="dropzone-title" style={{ fontSize: "14.5px", marginBottom: "3px" }}>
                {extracting ? "Đang trích xuất nội dung file..." : uploadedFileName ? `Đã chọn: ${uploadedFileName}` : "Kéo thả tệp đề vào đây (DOCX, PDF, TXT) hoặc nhấp chọn"}
              </div>
              <div className="dropzone-note" style={{ fontSize: "11.5px" }}>
                {uploadedFileInfo || "Chưa hỗ trợ PDF scan; công thức và hình ảnh phức tạp chỉ nhận diện văn bản thô."}
              </div>
            </label>
            {uploadedFileName && (
              <div style={{ textAlign: "center" }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{
                    padding: "3px 10px",
                    fontSize: 11.5,
                    color: "#dc2626",
                    borderColor: "#fecaca",
                    backgroundColor: "#fff",
                  }}
                  onClick={handleClearSelectedFile}
                >
                  🗑️ Bỏ chọn tệp
                </button>
              </div>
            )}
          </div>
        ) : (
          /* Tab 2: Dán nội dung */
          <div style={{ marginBottom: 14 }}>
            <div style={{ display: "flex", gap: 6, marginBottom: 6, justifyContent: "space-between", alignItems: "center" }}>
              <button
                type="button"
                disabled={!examText || !examText.trim()}
                className="btn btn-secondary btn-sm"
                style={{
                  padding: "3px 10px",
                  fontSize: 12,
                  color: examText && examText.trim() ? "#dc2626" : "#94a3b8",
                  borderColor: examText && examText.trim() ? "#fca5a5" : "#e2e8f0",
                  backgroundColor: examText && examText.trim() ? "#fef2f2" : "#f8fafc",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  fontWeight: 600,
                  cursor: examText && examText.trim() ? "pointer" : "not-allowed",
                  opacity: examText && examText.trim() ? 1 : 0.45,
                  transition: "all 0.15s ease",
                }}
                title={examText && examText.trim() ? "Xóa nhanh toàn bộ nội dung trong ô văn bản" : "Ô nhập liệu đang trống"}
                onClick={() => setExamText("")}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="3 6 5 6 21 6"></polyline>
                  <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                  <line x1="10" y1="11" x2="10" y2="17"></line>
                  <line x1="14" y1="11" x2="14" y2="17"></line>
                </svg>
                Xóa nhanh
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ padding: "3px 10px", fontSize: 12 }}
                onClick={() => {
                  const sampleSubject = DEFAULT_EXAM_SAMPLES[subject] ? subject : "Tin học";
                  if (!DEFAULT_EXAM_SAMPLES[subject]) setSubject(sampleSubject);
                  setExamText(DEFAULT_EXAM_SAMPLES[sampleSubject]);
                }}
              >
                Dùng đề mẫu
              </button>
            </div>
            <textarea
              className="spec-textarea"
              value={examText}
              placeholder={"Dán nội dung đề thi vào đây...\nVí dụ:\nCâu 1: Thiết bị nào sau đây là thiết bị vào của máy tính?\nA. Chuột   B. Màn hình   C. Máy in   D. Loa\nĐáp án: A"}
              onChange={(e) => setExamText(e.target.value)}
            />
            <div
              style={{
                display: "flex",
                justifyContent: "flex-end",
                fontSize: 11.5,
                fontWeight: examText.length > MAX_PASTE_CHARS ? 700 : 500,
                color: examText.length > MAX_PASTE_CHARS ? "#dc2626" : "#64748b",
              }}
            >
              {examText.length.toLocaleString("vi-VN")} / {MAX_PASTE_CHARS.toLocaleString("vi-VN")} ký tự
              {examText.length > MAX_PASTE_CHARS ? " (vượt giới hạn khuyến nghị)" : ""}
            </div>
          </div>
        )}

        {/* Môn học: Nút bấm ngang (Chips/Pills) */}
        <div style={{ marginBottom: 12 }}>
          <label style={{ fontSize: "13px", fontWeight: 700, color: "#374151", display: "block", marginBottom: 5 }}>
            Môn học
          </label>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            {subjectsList.map((s) => (
              <button
                key={s}
                type="button"
                className={`subject-chip-pill ${subject === s ? "active" : ""}`}
                onClick={() => setSubject(s)}
              >
                {s}
              </button>
            ))}
          </div>
        </div>

        {/* Lớp */}
        <div style={{ marginBottom: 14 }}>
          <label style={{ fontSize: "13px", fontWeight: 600, color: "#374151", display: "block", marginBottom: 5 }}>Lớp</label>
          <select
            className="pill-select"
            value={grade}
            onChange={(e) => setGrade(e.target.value)}
          >
            <option value="Lớp 12">Lớp 12 (THPT)</option>
            <option value="Lớp 11">Lớp 11 (THPT)</option>
            <option value="Lớp 10">Lớp 10 (THPT)</option>
            <option value="Lớp 9">Lớp 9</option>
            <option value="Lớp 8">Lớp 8</option>
            <option value="Lớp 7">Lớp 7</option>
            <option value="Lớp 6">Lớp 6</option>
          </select>
        </div>

        {/* Đính kèm tài liệu đối chiếu riêng (BYOD) */}
        <div style={{ marginBottom: 14, border: "1px solid #e2e8f0", borderRadius: 12, padding: "10px 14px", background: "#f8fafc" }}>
          <div
            style={{ display: "flex", justifyContent: "space-between", alignItems: "center", cursor: "pointer" }}
            onClick={() => setByodOpen((v) => !v)}
          >
            <div style={{ fontSize: 12.5, fontWeight: 700, color: "#0f172a" }}>
              📎 Đính kèm tài liệu / đề cương đối chiếu riêng (tùy chọn)
            </div>
            <span style={{ fontSize: 11.5, color: "#0284c7", fontWeight: 700 }}>
              {byodOpen ? "Thu gọn ▲" : "Mở rộng ▼"}
            </span>
          </div>

          {byodOpen && (
            <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px dashed #cbd5e1" }}>
              <p style={{ fontSize: 12, color: "#475569", marginBottom: 8 }}>
                Tải lên đề cương ôn tập, chuyên đề hoặc chương tài liệu (.docx, .txt, .pdf có sẵn chữ; tối đa {byodLimits.maxMb}MB) cho <strong>{subject} · {grade}</strong>. Hệ thống chỉ đối chiếu trên tài liệu riêng của bạn ({byodLimits.used_books}/{byodLimits.maxBooks} tài liệu).
              </p>
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <label className="btn btn-secondary btn-sm" style={{ cursor: byodUploading ? "wait" : "pointer", fontSize: 12 }}>
                  <input
                    type="file"
                    accept=".docx,.pdf,.txt"
                    disabled={byodUploading}
                    style={{ display: "none" }}
                    onChange={handleByodUpload}
                  />
                  {byodUploading ? "Đang nạp tài liệu..." : "+ Chọn file tài liệu đối chiếu"}
                </label>
                {byodMsg && <span style={{ fontSize: 12, color: "#0369a1", fontWeight: 600 }}>{byodMsg}</span>}
              </div>

              {byodDocs.length > 0 && (
                <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>
                  {byodDocs.map((doc) => {
                    const isShared = doc.scope === "shared";
                    const canDelete = !isShared || user?.role === "admin";
                    return (
                      <div
                        key={doc.id}
                        style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, background: "#fff", border: "1px solid #e2e8f0", borderRadius: 8, padding: "6px 10px", fontSize: 12 }}
                      >
                        <div>
                          <strong>{doc.title}</strong>
                          {isShared && (
                            <span
                              style={{
                                marginLeft: 6,
                                padding: "1px 6px",
                                borderRadius: 9999,
                                background: "#e0f2fe",
                                color: "#0369a1",
                                fontSize: 10.5,
                                fontWeight: 700,
                              }}
                            >
                              Dùng chung
                            </span>
                          )}{" "}
                          <span style={{ color: "#64748b" }}>
                            ({doc.subject}{doc.grade ? ` · Lớp ${doc.grade}` : ""} · {doc.chunk_count} đoạn)
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={!canDelete}
                          title={canDelete ? "Xóa tài liệu này" : "Tài liệu dùng chung do quản trị viên quản lý"}
                          onClick={() => canDelete && handleByodDelete(doc)}
                          style={{
                            background: "none",
                            border: "none",
                            color: canDelete ? "#dc2626" : "#94a3b8",
                            fontWeight: 700,
                            cursor: canDelete ? "pointer" : "not-allowed",
                            fontSize: 11.5,
                            flexShrink: 0,
                          }}
                        >
                          Xóa
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Tùy chọn nâng cao (mặc định Tự nhận diện) */}
        <div style={{ marginBottom: 14, border: "1px solid #e2e8f0", borderRadius: 12, padding: "10px 14px", background: "#f8fafc" }}>
          <div
            style={{ display: "flex", justifyContent: "space-between", alignItems: "center", cursor: "pointer" }}
            onClick={() => setAdvancedOpen((v) => !v)}
          >
            <div style={{ fontSize: 12.5, fontWeight: 700, color: "#0f172a" }}>
              ⚙️ Tùy chọn nâng cao (bộ sách, dạng câu hỏi, đáp án)
            </div>
            <span style={{ fontSize: 11.5, color: "#0284c7", fontWeight: 700 }}>
              {advancedOpen ? "Thu gọn ▲" : "Mặc định: Tự nhận diện ▼"}
            </span>
          </div>

          {advancedOpen && (
            <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px dashed #cbd5e1", display: "flex", flexDirection: "column", gap: 10 }}>
              <div>
                <label style={{ fontSize: "12.5px", fontWeight: 600, color: "#374151", display: "block", marginBottom: 4 }}>Bộ sách</label>
                <select
                  className="pill-select"
                  value={bookSeries}
                  onChange={(e) => setBookSeries(e.target.value)}
                >
                  <option>Kết nối tri thức</option>
                  <option>Cánh diều</option>
                  <option>Chân trời sáng tạo</option>
                  <option>Khác / Đề chung</option>
                </select>
              </div>

              <div className="custom-radio-group" style={{ marginBottom: 0 }}>
                <div className="custom-radio-label">Dạng câu hỏi trong đề?</div>
                <div className="custom-radio-row">
                  {[
                    ["auto", "Tự đoán — tự nhận diện trắc nghiệm, tự luận hoặc hỗn hợp"],
                    ["choice", "Trắc nghiệm — kiểm đủ 4 phương án"],
                    ["essay", "Tự luận — không đòi phương án"],
                    ["mixed", "Hỗn hợp — đề có cả trắc nghiệm và tự luận"],
                  ].map(([v, label]) => (
                    <div key={v} className="custom-radio-item" onClick={() => setQuestionFormat(v)}>
                      <div className={`custom-radio-circle ${questionFormat === v ? "checked" : ""}`}>
                        {questionFormat === v && <div className="custom-radio-dot" />}
                      </div>
                      <span>{label}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="custom-radio-group" style={{ marginBottom: 0 }}>
                <div className="custom-radio-label">Đề có kèm đáp án không?</div>
                <div className="custom-radio-row">
                  {[
                    ["auto", "Tự đoán — hệ thống tự nhận biết"],
                    ["yes", "Có — đối chiếu đáp án GV"],
                    ["no", "Không — chỉ soi cấu trúc + gợi ý đáp án"],
                  ].map(([v, label]) => (
                    <div key={v} className="custom-radio-item" onClick={() => setAnswerMode(v)}>
                      <div className={`custom-radio-circle ${answerMode === v ? "checked" : ""}`}>
                        {answerMode === v && <div className="custom-radio-dot" />}
                      </div>
                      <span>{label}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Mức kiểm tra */}
        <div className="custom-radio-group">
          <div className="custom-radio-label">Mức kiểm tra</div>
          <div className="custom-radio-row">
            <div
              className="custom-radio-item"
              onClick={() => setCheckLevel("standard")}
            >
              <div className={`custom-radio-circle ${checkLevel === "standard" ? "checked" : ""}`}>
                {checkLevel === "standard" && <div className="custom-radio-dot" />}
              </div>
              <span>Tiêu chuẩn — nhanh, quét nhanh lỗi cơ bản</span>
            </div>

            <div
              className="custom-radio-item"
              onClick={() => {
                const deepLocked = authRequired && user && !user.unlimited && user.role !== "admin";
                if (deepLocked) {
                  onRequireUpgrade?.("Chế độ Chuyên sâu (đối chiếu chéo 2 AI) dành cho tài khoản Premium.");
                  return;
                }
                setCheckLevel("deep");
              }}
            >
              <div className={`custom-radio-circle ${checkLevel === "deep" ? "checked" : ""}`}>
                {checkLevel === "deep" && <div className="custom-radio-dot" />}
              </div>
              <span>
                Chuyên sâu — 2 AI giải độc lập từng câu + đối chiếu chéo
                {authRequired && user && !user.unlimited && user.role !== "admin" ? " (Premium)" : ""}
              </span>
            </div>
          </div>
        </div>

        {/* Multi-step Progress Stepper (Hiện rõ 4 bước khi thẩm định) */}
        {loading && (
          <div
            style={{
              background: "linear-gradient(135deg, #f0fdf4 0%, #f0f9ff 100%)",
              border: "1.5px solid #86efac",
              borderRadius: "14px",
              padding: "16px 18px",
              marginTop: "14px",
              marginBottom: "14px",
              boxShadow: "0 4px 16px rgba(16, 185, 129, 0.08)",
            }}
          >
            {/* Header tiến độ */}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 16 }}>⚡</span>
                <span style={{ fontSize: 13.5, fontWeight: 800, color: "#0f766e" }}>
                  Tiến trình Thẩm định Đề thi:
                </span>
              </div>
              <span style={{ fontSize: 12, fontWeight: 800, color: "#0284c7", background: "#e0f2fe", padding: "2px 8px", borderRadius: 9999 }}>
                Bước {currentStep}/4 ({progressPct}%)
              </span>
            </div>

            {/* Thanh tiến độ */}
            <div style={{ width: "100%", height: 6, background: "#e2e8f0", borderRadius: 9999, overflow: "hidden", marginBottom: 12 }}>
              <div style={{ width: `${progressPct}%`, height: "100%", background: "linear-gradient(90deg, #0284c7, #10b981)", transition: "width 0.35s ease" }} />
            </div>

            {/* Dải 4 bước kết nối */}
            <div className="progress-steps-grid">
              {STEPS.map((s) => {
                const isDone = s.id < currentStep;
                const isActive = s.id === currentStep;
                return (
                  <div
                    key={s.id}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      textAlign: "center",
                      opacity: isDone || isActive ? 1 : 0.45,
                      transition: "all 0.3s ease",
                    }}
                  >
                    <div
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: "50%",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontWeight: 800,
                        fontSize: 12,
                        marginBottom: 5,
                        background: isDone
                          ? "#16a34a"
                          : isActive
                          ? "#0284c7"
                          : "#e2e8f0",
                        color: isDone || isActive ? "#ffffff" : "#64748b",
                        boxShadow: isActive ? "0 0 0 4px rgba(2, 132, 199, 0.2)" : "none",
                        transition: "all 0.3s ease",
                      }}
                    >
                      {isDone ? "✓" : s.id}
                    </div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: isActive ? "#0284c7" : isDone ? "#16a34a" : "#475569" }}>
                      {s.label}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Diễn giải bước hiện tại */}
            <div style={{ textAlign: "center", fontSize: 12, color: "#334155", fontWeight: 600, background: "rgba(255,255,255,0.7)", padding: "5px 10px", borderRadius: 8 }}>
              ➜ {stageText || STEPS.find((s) => s.id === currentStep)?.desc || "Đang xử lý dữ liệu đề thi..."}
            </div>
          </div>
        )}

        {/* Black Pill Button */}
        <button
          className="black-pill-btn"
          onClick={handleCheck}
          disabled={!hasExam || loading}
          style={{
            opacity: !hasExam ? 0.45 : loading ? 0.85 : 1,
            cursor: !hasExam ? "not-allowed" : loading ? "wait" : "pointer",
            background: !hasExam ? "#64748b" : "#0f172a",
            transition: "all 0.2s ease",
          }}
        >
          {loading ? (
            <span>Đang thẩm định đề...</span>
          ) : (
            <>
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M3 7V5a2 2 0 0 1 2-2h2"></path>
                <path d="M17 3h2a2 2 0 0 1 2 2v2"></path>
                <path d="M21 17v2a2 2 0 0 1-2 2h-2"></path>
                <path d="M7 21H5a2 2 0 0 1-2-2v-2"></path>
              </svg>
              <span>Bắt đầu thẩm định</span>
            </>
          )}
        </button>

        {/* Thông báo nhắc nhở khi chưa có đề */}
        {!hasExam && (
          <div
            style={{
              textAlign: "center",
              fontSize: "12px",
              color: "#64748b",
              marginTop: "-4px",
              marginBottom: "12px",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
            }}
          >
            <span>ℹ️</span>
            <span>
              {mode === "file"
                ? "Vui lòng tải tệp đề (.docx, .pdf, .txt) để bắt đầu thẩm định"
                : "Vui lòng nhập/dán nội dung đề thi để bắt đầu thẩm định"}
            </span>
          </div>
        )}

        {errorMsg && (
          <div style={{ textAlign: "center", color: "#dc2626", fontWeight: 600, marginBottom: 12 }}>
            {errorMsg}
          </div>
        )}
      </div>

      {/* Footer Note */}
      <div className="spec-footer-note">
        🛡️ <strong>Soi Đề AI là trợ lý phản biện chéo hỗ trợ duyệt đề, không thay thế con người.</strong> Cơ chế giải mù độc lập giúp hạn chế tối đa ảo giác AI — Quyết định chuyên môn cuối cùng luôn thuộc về Thầy/Cô và Tổ chuyên môn.
      </div>
    </div>
  );
}

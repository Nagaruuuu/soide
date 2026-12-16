import React, { useState, useEffect, useRef, lazy, Suspense } from "react";
import { api, extractFile, previewExam, runCheckAsync, getCheckJob, listTextbooks, uploadTextbook, getTextbookJob, deleteTextbook } from "../lib/api.js";
import {
  IconUpload,
  IconFileText,
  IconPaperclip,
  IconSliders,
  IconChevronDown,
  IconChevronRight,
  IconTrash,
  IconLock,
  IconX,
  IconEye,
  IconAlertTriangle,
} from "../components/Icons.jsx";
import { getQuestionBucket, getDefaultSeverityFilter } from "../lib/reportFindings.js";

const CheckResultsPanel = lazy(() => import("../components/CheckResultsPanel.jsx"));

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
const SUBJECTS_LIST = ["Tin học", "Toán", "Ngữ văn", "Tiếng Anh", "Vật lý", "Hóa học", "Lịch sử", "Địa lý", "Sinh học", "GDCD", "Khác"];

function computeInitialFilter(data) {
  const counts = { blocker: 0, review: 0, hint: 0, ok: 0 };
  for (const q of data?.questions || []) {
    counts[getQuestionBucket(q)]++;
  }
  return getDefaultSeverityFilter(counts);
}

export default function CheckExamPage({
  onDone,
  currentCheckId,
  fromHistory = false,
  onBackToHistory,
  onClearCheck,
  user,
  authRequired = false,
  onRequireUpgrade,
  onToast,
}) {
  const [mode, setMode] = useState("file"); // "file" | "text"
  const [subject, setSubject] = useState("Tin học");
  const [grade, setGrade] = useState("Lớp 12");
  const [bookSeries, setBookSeries] = useState("Kết nối tri thức");
  const [checkLevel, setCheckLevel] = useState("standard"); // "standard" | "deep"
  const [answerMode, setAnswerMode] = useState("auto"); // "auto" | "yes" | "no"
  const [questionFormat, setQuestionFormat] = useState("auto"); // "auto" | "choice" | "essay" | "mixed"
  const [examText, setExamText] = useState("");
  const [fileText, setFileText] = useState("");
  const [uploadedFileName, setUploadedFileName] = useState("");
  const [uploadedFileInfo, setUploadedFileInfo] = useState("");
  const [filePreviewCount, setFilePreviewCount] = useState(null);
  const [showFilePreview, setShowFilePreview] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [loading, setLoading] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [stageText, setStageText] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  // Single consolidated drawer for BYOD + Advanced options
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [byodDocs, setByodDocs] = useState([]);
  const [byodLimits, setByodLimits] = useState({ maxBooks: 1, maxMb: 5, used_books: 0 });
  const [byodUploading, setByodUploading] = useState(false);
  const [byodMsg, setByodMsg] = useState("");

  // Unified Results + Report data
  const [resultsData, setResultsData] = useState(null);
  const [reportData, setReportData] = useState(null);
  const [loadingResults, setLoadingResults] = useState(false);
  const [loadResultsError, setLoadResultsError] = useState("");
  const [rerunning, setRerunning] = useState(false);
  const [rerunStatus, setRerunStatus] = useState("");
  const [severityFilter, setSeverityFilter] = useState("all");

  const abortCtrlRef = useRef(null);
  const resultsAbortRef = useRef(null);
  const resultsReqIdRef = useRef(0);
  const fileAbortRef = useRef(null);
  const fileReqIdRef = useRef(0);

  const deepLocked = user?.deep_allowed !== undefined
    ? !user.deep_allowed
    : (authRequired && user && !user.unlimited && user.role !== "admin");
  const hasExam = mode === "file"
    ? Boolean(uploadedFileName && !extracting && fileText && fileText.trim().length > 0)
    : Boolean(examText && examText.trim().length > 0);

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
        loadExamWorkspace(currentCheckId);
      }
    } else {
      resultsAbortRef.current?.abort();
      resultsReqIdRef.current += 1;
      setResultsData(null);
      setReportData(null);
      setLoadingResults(false);
      setLoadResultsError("");
      setRerunning(false);
      setRerunStatus("");
    }
  }, [currentCheckId]);

  useEffect(() => {
    if (optionsOpen) loadByodDocs();
  }, [optionsOpen]);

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
    setByodMsg("Đang nạp tài liệu...");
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
          setByodMsg(`Đã nạp "${file.name}" (${job.result?.ingested?.chunks || 0} đoạn).`);
          await loadByodDocs();
          break;
        }
        if (job.status === "error") {
          throw new Error(job.message_vi || "Không nạp được tài liệu.");
        }
        setByodMsg(`${job.stage || "Đang xử lý"} (${job.progress || 0}%)`);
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
    if (!window.confirm(`Xóa tài liệu "${doc.title}"?`)) return;
    try {
      await deleteTextbook(doc.id);
      setByodMsg("Đã xóa tài liệu.");
      await loadByodDocs();
    } catch (err) {
      setByodMsg(err.message || "Không xóa được tài liệu.");
    }
  }

  async function loadExamWorkspace(id) {
    resultsAbortRef.current?.abort();
    const ctrl = new AbortController();
    resultsAbortRef.current = ctrl;
    const reqId = ++resultsReqIdRef.current;
    setLoadingResults(true);
    setLoadResultsError("");
    setResultsData(null);
    setReportData(null);
    setErrorMsg("");
    try {
      const [resData, repData] = await Promise.all([
        api(`/api/checks/${id}/results`, { signal: ctrl.signal }),
        api(`/api/checks/${id}/report`, { signal: ctrl.signal }).catch(() => null),
      ]);
      if (ctrl.signal.aborted || reqId !== resultsReqIdRef.current) return;
      setResultsData(resData);
      setReportData(repData);
      setSeverityFilter(computeInitialFilter(resData));
    } catch (err) {
      if (err?.name === "AbortError" || ctrl.signal.aborted || reqId !== resultsReqIdRef.current) return;
      setResultsData(null);
      setReportData(null);
      setLoadResultsError(err?.message || "Không tải được kết quả kiểm tra.");
    } finally {
      if (!ctrl.signal.aborted && reqId === resultsReqIdRef.current) {
        setLoadingResults(false);
      }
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
    setFilePreviewCount(null);
    setShowFilePreview(false);
    setFileText("");
    setErrorMsg("");
    setExtracting(true);
    try {
      const out = await extractFile(file, { signal: ctrl.signal });
      if (ctrl.signal.aborted || reqId !== fileReqIdRef.current) return;
      const extracted = out.text || "";
      setFileText(extracted);
      const preview = extracted.trim()
        ? await previewExam(extracted.slice(0, MAX_PASTE_CHARS), { signal: ctrl.signal }).catch(() => null)
        : null;
      if (ctrl.signal.aborted || reqId !== fileReqIdRef.current) return;
      const count = Array.isArray(preview?.questions) ? preview.questions.length : null;
      setFilePreviewCount(count);
      const parts = [out.fileType?.toUpperCase()];
      if (out.pageCount) parts.push(`${out.pageCount} trang`);
      if (count != null) parts.push(`Đã nhận diện ${count} câu`);
      setUploadedFileInfo(parts.filter(Boolean).join(" · ") + (out.warnings?.length ? ` — ${out.warnings.join(" ")}` : ""));
    } catch (err) {
      if (err?.name === "AbortError" || ctrl.signal.aborted || reqId !== fileReqIdRef.current) return;
      setUploadedFileName("");
      setFileText("");
      setUploadedFileInfo("");
      setFilePreviewCount(null);
      setShowFilePreview(false);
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
    setFilePreviewCount(null);
    setShowFilePreview(false);
    setFileText("");
  }

  async function handleFileSelect(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    await processFile(file);
  }

  async function handleCheck() {
    if (extracting) {
      setErrorMsg("Đang đọc nội dung tệp, vui lòng đợi xong rồi bấm kiểm tra.");
      return;
    }
    if (!hasExam) {
      setErrorMsg(mode === "file" ? "Vui lòng chọn tệp đề (.docx, .pdf, .txt)." : "Vui lòng dán nội dung đề thi.");
      return;
    }
    setErrorMsg("");
    setLoading(true);
    setProgressPct(10);
    setStageText("Đang đọc cấu trúc đề...");
    const signal = abortCtrlRef.current?.signal;

    try {
      const title = mode === "file" && uploadedFileName
        ? `Đề ${subject} - ${uploadedFileName.replace(/\.[^/.]+$/, "")}`
        : `Đề ${subject} - ${grade}`;
      const textToAnalyze = mode === "file" ? fileText.trim() : examText.trim();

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
              const e = new Error("Quá thời gian xử lý (15 phút). Vui lòng thử lại.");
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
        if (job.stage) setStageText(job.stage);
        if (Date.now() > deadline) {
          const e = new Error("Quá thời gian xử lý (15 phút). Vui lòng thử lại.");
          e.code = "TIMEOUT";
          throw e;
        }
      }

      setProgressPct(98);
      setStageText("Đang tổng hợp kết quả...");
      const [resData, repData] = await Promise.all([
        api(`/api/checks/${c.check_id}/results`, { signal }),
        api(`/api/checks/${c.check_id}/report`, { signal }).catch(() => null),
      ]);
      if (signal?.aborted) return;

      setResultsData(resData);
      setReportData(repData);
      setSeverityFilter(computeInitialFilter(resData));
      setProgressPct(100);
      setStageText("");
      setLoading(false);
      onDone(c.check_id);
    } catch (err) {
      if (err?.name === "AbortError" || signal?.aborted) return;
      setLoading(false);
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
      const [resData, repData] = await Promise.all([
        api(`/api/checks/${resultsData.check.id}/results`),
        api(`/api/checks/${resultsData.check.id}/report`).catch(() => reportData),
      ]);
      setResultsData(resData);
      if (repData) setReportData(repData);
    } catch (err) {
      onToast?.("Lỗi: " + (err?.message || "Không cập nhật được trạng thái duyệt."));
    }
  }

  async function handleRerunCheck(checkId) {
    if (!checkId || rerunning) return;
    const signal = abortCtrlRef.current?.signal;
    setRerunning(true);
    setRerunStatus("Đang khởi động lại...");
    try {
      const { job_id } = await runCheckAsync(checkId, {}, { signal });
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
            if (Date.now() > deadline) throw new Error("Quá thời gian xử lý (15 phút).");
            continue;
          }
          throw pollErr;
        }
        if (job.status === "done") break;
        if (job.status === "error") {
          throw new Error(job.message_vi || "Chạy lại thẩm định thất bại.");
        }
        const p = Number(job.progress || 0);
        setRerunStatus(`${job.stage || "Đang xử lý"} (${p}%)`);
        if (Date.now() > deadline) throw new Error("Quá thời gian xử lý (15 phút).");
      }
      await loadExamWorkspace(checkId);
      onDone?.(checkId);
    } catch (err) {
      if (err?.name === "AbortError" || signal?.aborted) return;
      if (err.status === 402 || err.code === "QUOTA_EXCEEDED" || err.code === "PREMIUM_REQUIRED") {
        onRequireUpgrade?.(err.message);
      }
      onToast?.(err?.message || "Không thể chạy lại thẩm định.");
    } finally {
      if (!signal?.aborted) {
        setRerunning(false);
        setRerunStatus("");
      }
    }
  }

  if (loadingResults) {
    return (
      <div className="page-shell-wide">
        <div className="skeleton" style={{ height: 110, marginBottom: 14 }} />
        <div className="skeleton" style={{ height: 320 }} />
      </div>
    );
  }

  if (currentCheckId && loadResultsError && !resultsData) {
    return (
      <div className="page-shell">
        <div className="surface-card surface-card-pad" style={{ textAlign: "center", padding: "36px 24px" }}>
          <div style={{ color: "var(--sev-blocker-solid)", marginBottom: 10, display: "inline-flex" }}>
            <IconAlertTriangle size={24} />
          </div>
          <div style={{ fontSize: 15.5, fontWeight: 700, color: "var(--ink-primary)", marginBottom: 6 }}>
            {loadResultsError}
          </div>
          <div style={{ display: "flex", justifyContent: "center", gap: 10, marginTop: 16, flexWrap: "wrap" }}>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => loadExamWorkspace(currentCheckId)}>
              Thử tải lại
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setLoadResultsError("");
                onClearCheck?.();
              }}
            >
              Quay lại nhập đề
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (resultsData && resultsData.questions) {
    return (
      <Suspense
        fallback={
          <div className="page-shell-wide">
            <div className="skeleton" style={{ height: 110, marginBottom: 14 }} />
            <div className="skeleton" style={{ height: 320 }} />
          </div>
        }
      >
        <CheckResultsPanel
          resultsData={resultsData}
          reportData={reportData}
          severityFilter={severityFilter}
          onSeverityFilter={setSeverityFilter}
          onReview={handleReview}
          onRerun={handleRerunCheck}
          rerunning={rerunning}
          rerunStatus={rerunStatus}
          fromHistory={fromHistory}
          onBackToHistory={onBackToHistory}
          onToast={onToast}
          onReset={() => {
            setResultsData(null);
            setReportData(null);
            setLoadResultsError("");
            handleClearSelectedFile();
            setSeverityFilter("all");
            setErrorMsg("");
            onClearCheck?.();
          }}
        />
      </Suspense>
    );
  }

  const hasCustomOptions =
    bookSeries !== "Kết nối tri thức" ||
    questionFormat !== "auto" ||
    answerMode !== "auto" ||
    byodDocs.length > 0;

  return (
    <div className="page-shell">
      <div className="hero-header">
        <h1 className="hero-title">Kiểm tra đề thi</h1>
        <p className="hero-subtitle">
          Phát hiện lỗi đáp án, câu hỏi mơ hồ và đối chiếu SGK — hỗ trợ .docx, .pdf và văn bản dán trực tiếp.
        </p>
      </div>

      <div className="surface-card surface-card-pad" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        {/* Input mode switch */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div className="segmented" style={{ minWidth: 260 }}>
            <button
              type="button"
              className={`segmented-btn ${mode === "file" ? "active" : ""}`}
              onClick={() => { setMode("file"); setErrorMsg(""); }}
            >
              <IconUpload size={14} />
              <span>Tải tệp đề</span>
            </button>
            <button
              type="button"
              className={`segmented-btn ${mode === "text" ? "active" : ""}`}
              onClick={() => { setMode("text"); setErrorMsg(""); }}
            >
              <IconFileText size={14} />
              <span>Dán nội dung</span>
            </button>
          </div>

          {mode === "text" && (
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => {
                  const sampleSubject = DEFAULT_EXAM_SAMPLES[subject] ? subject : "Tin học";
                  if (!DEFAULT_EXAM_SAMPLES[subject]) setSubject(sampleSubject);
                  setExamText(DEFAULT_EXAM_SAMPLES[sampleSubject]);
                }}
              >
                Dùng đề mẫu
              </button>
              {examText.trim() && (
                <button
                  type="button"
                  className="btn btn-danger-ghost btn-xs"
                  onClick={() => setExamText("")}
                >
                  <IconTrash size={13} />
                  <span>Xóa</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* File Dropzone or Textarea */}
        {mode === "file" ? (
          <div>
            <label
              className={`dropzone ${isDragging ? "is-dragging" : ""} ${uploadedFileName ? "has-file" : ""}`}
              onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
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
              <div className="dropzone-icon-wrap">
                <IconUpload size={20} />
              </div>
              <div className="dropzone-title">
                {extracting
                  ? "Đang đọc nội dung tệp..."
                  : uploadedFileName
                  ? uploadedFileName
                  : "Kéo thả tệp đề vào đây hoặc bấm để chọn"}
              </div>
              <div className="dropzone-hint">
                {uploadedFileInfo || "Hỗ trợ .docx, .pdf (có lớp chữ), .txt"}
              </div>
            </label>

            {uploadedFileName && (
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    {fileText && !extracting && (
                      <>
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs"
                          onClick={() => setShowFilePreview((v) => !v)}
                        >
                          <IconEye size={13} />
                          <span>{showFilePreview ? "Ẩn nội dung" : "Xem nhanh nội dung"}</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs"
                          onClick={() => {
                            setExamText(fileText);
                            setMode("text");
                            setShowFilePreview(false);
                          }}
                        >
                          <span>Chỉnh sửa văn bản</span>
                        </button>
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn btn-danger-ghost btn-xs"
                    onClick={handleClearSelectedFile}
                  >
                    <IconX size={13} />
                    <span>Bỏ chọn tệp</span>
                  </button>
                </div>

                {filePreviewCount === 0 && !extracting && (
                  <div className="notice-banner notice-warning" style={{ marginTop: 8, marginBottom: 0, padding: "8px 12px", fontSize: 12.5 }}>
                    <IconAlertTriangle size={15} />
                    <span>
                      Chưa tách được câu hỏi rõ ràng từ tệp này. Thầy/Cô có thể bấm "Xem nhanh nội dung" hoặc "Chỉnh sửa văn bản" trước khi kiểm tra.
                    </span>
                  </div>
                )}

                {showFilePreview && fileText && (
                  <div className="extract-preview-box">
                    {fileText.slice(0, 3000)}
                    {fileText.length > 3000 ? "\n… (đã rút gọn phần hiển thị xem trước)" : ""}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <div>
            <textarea
              className="exam-textarea"
              value={examText}
              placeholder={"Dán nội dung đề thi vào đây...\n\nCâu 1: Thiết bị nào sau đây là thiết bị vào của máy tính?\nA. Chuột   B. Màn hình   C. Máy in   D. Loa\nĐáp án: A"}
              onChange={(e) => setExamText(e.target.value)}
            />
            <div
              className="tabular-nums"
              style={{
                display: "flex",
                justifyContent: "flex-end",
                marginTop: 5,
                fontSize: 12,
                fontWeight: examText.length > MAX_PASTE_CHARS ? 700 : 500,
                color: examText.length > MAX_PASTE_CHARS ? "var(--sev-blocker-solid)" : "var(--ink-muted)",
              }}
            >
              {examText.length.toLocaleString("vi-VN")} / {MAX_PASTE_CHARS.toLocaleString("vi-VN")} ký tự
              {examText.length > MAX_PASTE_CHARS ? " (vượt giới hạn)" : ""}
            </div>
          </div>
        )}

        {/* Compact 3-Column Metadata Row */}
        <div className="form-grid-3">
          <div>
            <label className="field-label" htmlFor="exam-subject">Môn học</label>
            <select
              id="exam-subject"
              className="field-select"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
            >
              {SUBJECTS_LIST.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="field-label" htmlFor="exam-grade">Khối lớp</label>
            <select
              id="exam-grade"
              className="field-select"
              value={grade}
              onChange={(e) => setGrade(e.target.value)}
            >
              <option value="Lớp 12">Lớp 12</option>
              <option value="Lớp 11">Lớp 11</option>
              <option value="Lớp 10">Lớp 10</option>
              <option value="Lớp 9">Lớp 9</option>
              <option value="Lớp 8">Lớp 8</option>
              <option value="Lớp 7">Lớp 7</option>
              <option value="Lớp 6">Lớp 6</option>
            </select>
          </div>

          <div>
            <span className="field-label">Mức kiểm tra</span>
            <div className="segmented segmented-full" style={{ height: 38 }}>
              <button
                type="button"
                className={`segmented-btn ${checkLevel === "standard" ? "active" : ""}`}
                onClick={() => setCheckLevel("standard")}
              >
                Tiêu chuẩn
              </button>
              <button
                type="button"
                className={`segmented-btn ${checkLevel === "deep" ? "active" : ""}`}
                onClick={() => {
                  if (deepLocked) {
                    onRequireUpgrade?.("Chế độ Chuyên sâu (đối chiếu chéo 2 AI) dành cho gói Premium.");
                    return;
                  }
                  setCheckLevel("deep");
                }}
                title="2 AI giải độc lập từng câu và đối chiếu chéo"
              >
                {deepLocked && <IconLock size={12} />}
                <span>Chuyên sâu</span>
              </button>
            </div>
          </div>
        </div>

        {/* Single Consolidated Collapsible Drawer: BYOD + Advanced */}
        <div className="drawer-box">
          <button
            type="button"
            className="drawer-trigger"
            onClick={() => setOptionsOpen((v) => !v)}
            aria-expanded={optionsOpen}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <IconSliders size={15} />
              <span>Tài liệu đối chiếu &amp; tùy chọn nâng cao</span>
              {hasCustomOptions && (
                <span className="badge badge-neutral" style={{ fontSize: 11, padding: "1px 7px" }}>
                  {byodDocs.length > 0 ? `${byodDocs.length} tài liệu` : "Đã tùy chỉnh"}
                </span>
              )}
            </span>
            {optionsOpen ? <IconChevronDown size={15} /> : <IconChevronRight size={15} />}
          </button>

          {optionsOpen && (
            <div className="drawer-body">
              <div className="form-grid-3-equal">
                <div>
                  <label className="field-label" htmlFor="exam-series">Bộ sách</label>
                  <select
                    id="exam-series"
                    className="field-select"
                    value={bookSeries}
                    onChange={(e) => setBookSeries(e.target.value)}
                  >
                    <option>Kết nối tri thức</option>
                    <option>Cánh diều</option>
                    <option>Chân trời sáng tạo</option>
                    <option>Khác / Đề chung</option>
                  </select>
                </div>

                <div>
                  <label className="field-label" htmlFor="exam-format">Dạng câu hỏi</label>
                  <select
                    id="exam-format"
                    className="field-select"
                    value={questionFormat}
                    onChange={(e) => setQuestionFormat(e.target.value)}
                  >
                    <option value="auto">Tự nhận diện</option>
                    <option value="choice">Trắc nghiệm</option>
                    <option value="essay">Tự luận</option>
                    <option value="mixed">Hỗn hợp</option>
                  </select>
                </div>

                <div>
                  <label className="field-label" htmlFor="exam-answers">Đáp án trong đề</label>
                  <select
                    id="exam-answers"
                    className="field-select"
                    value={answerMode}
                    onChange={(e) => setAnswerMode(e.target.value)}
                  >
                    <option value="auto">Tự nhận diện</option>
                    <option value="yes">Có kèm đáp án</option>
                    <option value="no">Không kèm đáp án</option>
                  </select>
                </div>
              </div>

              <div style={{ borderTop: "1px solid var(--border)", paddingTop: 12 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", marginBottom: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 600, color: "var(--ink-primary)" }}>
                    <IconPaperclip size={14} />
                    <span>Tài liệu đối chiếu riêng ({byodLimits.used_books}/{byodLimits.maxBooks})</span>
                  </div>
                  <label className="btn btn-secondary btn-xs" style={{ cursor: byodUploading ? "wait" : "pointer" }}>
                    <input
                      type="file"
                      accept=".docx,.pdf,.txt"
                      disabled={byodUploading}
                      style={{ display: "none" }}
                      onChange={handleByodUpload}
                    />
                    {byodUploading ? "Đang nạp..." : "Tải tài liệu (.docx, .pdf, .txt)"}
                  </label>
                </div>

                {byodMsg && (
                  <div style={{ fontSize: 12.5, color: "var(--accent)", fontWeight: 500, marginBottom: 8 }}>
                    {byodMsg}
                  </div>
                )}

                {byodDocs.length > 0 ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {byodDocs.map((doc) => {
                      const isShared = doc.scope === "shared";
                      const canDelete = !isShared || user?.role === "admin";
                      return (
                        <div
                          key={doc.id}
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: 8,
                            padding: "7px 10px",
                            borderRadius: 8,
                            border: "1px solid var(--border)",
                            background: "var(--bg-canvas)",
                            fontSize: 12.5,
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <strong style={{ color: "var(--ink-primary)" }}>{doc.title}</strong>
                            {isShared && (
                              <span className="badge badge-hint" style={{ marginLeft: 6, fontSize: 10.5, padding: "1px 6px" }}>
                                Dùng chung
                              </span>
                            )}
                            <span style={{ color: "var(--ink-muted)", marginLeft: 6 }}>
                              {doc.subject}{doc.grade ? ` · Lớp ${doc.grade}` : ""}
                            </span>
                          </div>
                          {canDelete && (
                            <button
                              type="button"
                              className="btn btn-danger-ghost btn-xs"
                              onClick={() => handleByodDelete(doc)}
                              aria-label={`Xóa ${doc.title}`}
                            >
                              <IconTrash size={13} />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                    Đính kèm đề cương hoặc chương SGK (tối đa {byodLimits.maxMb} MB) cho {subject} · {grade} để hệ thống đối chiếu trực tiếp.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Slim Progress Panel when running */}
        {loading && (
          <div className="progress-panel">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, fontSize: 13 }}>
              <span style={{ fontWeight: 600, color: "var(--ink-primary)" }}>
                {stageText || "Đang thẩm định đề thi..."}
              </span>
              <span className="tabular-nums" style={{ fontWeight: 700, color: "var(--accent)" }}>
                {progressPct}%
              </span>
            </div>
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${progressPct}%` }} />
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="notice-banner notice-danger" style={{ marginBottom: 0 }}>
            {errorMsg}
          </div>
        )}

        <button
          type="button"
          className="btn btn-primary btn-lg"
          onClick={handleCheck}
          disabled={!hasExam || loading}
        >
          {loading ? "Đang kiểm tra đề..." : "Bắt đầu kiểm tra"}
        </button>
      </div>
    </div>
  );
}

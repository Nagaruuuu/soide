import React, { useState } from "react";
import { IconBook, IconInfo, IconAlertTriangle, IconChevronDown, IconChevronRight } from "./Icons.jsx";
import { getCitationKey } from "../lib/reportFindings.js";
import MathText from "./MathText.jsx";

// Giữ trọn 3 nguyên tắc minh bạch nguồn SGK:
// 1. Luôn hiện tên sách & chương.
// 2. Phân biệt rõ "tr.N" (trang thật) vs "tr.N · ước lượng".
// 3. Cảnh báo rõ khi trích từ bản OCR.
// Lược bỏ điểm cosine thô (0.78) vốn gây khó hiểu cho giáo viên.
function pageLabel(c) {
  if (c.page == null) return "";
  return c.page_source === "real" ? `tr.${c.page}` : `tr.${c.page} (ước lượng)`;
}

function CitationBox({ c }) {
  const hasOcr = c.text_source === "ocr";
  const isEstimated = c.page != null && c.page_source !== "real";
  return (
    <div className="citation-box">
      <div className="citation-head">
        <IconBook size={13} />
        <span className="citation-title">{c.title || "Tài liệu"}</span>
        {c.chapter && <span className="citation-chapter">· {c.chapter}</span>}
        {c.page != null && (
          <span className={`citation-page ${isEstimated ? "is-estimated" : ""}`}>
            {pageLabel(c)}
          </span>
        )}
      </div>
      {hasOcr && (
        <div className="citation-warning">
          <IconAlertTriangle size={13} />
          <span>Trích từ bản OCR — có thể sai chính tả, cần đối chiếu bản gốc.</span>
        </div>
      )}
      <div className="citation-content">
        <MathText text={c.content} />
      </div>
    </div>
  );
}

export function QuestionCitations({ citations, status, reason, defaultExpanded = false }) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  if (!citations || !citations.length) {
    if (!status || status === "found" || status === "off") return null;
    return (
      <div className="citation-empty">
        <IconInfo size={13} />
        <span>{reason || "Chưa tìm thấy đoạn SGK đủ tin cậy cho câu này."}</span>
      </div>
    );
  }

  return (
    <div className="citations-section">
      <button
        type="button"
        className="citations-toggle"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        {expanded ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
        <IconBook size={13} />
        <span>Nguồn SGK đối chiếu ({citations.length})</span>
      </button>
      {expanded && citations.map((c, i) => (
        <CitationBox key={getCitationKey(c, i)} c={c} />
      ))}
    </div>
  );
}

export { CitationBox };

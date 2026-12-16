import React from "react";
import { IconFileText, IconInfo, IconAlertTriangle } from "./Icons.jsx";
import { getCitationKey } from "../lib/reportFindings.js";

// Hiển thị trích dẫn SGK cho từng câu.
//
// BA NGUYÊN TẮC — đây là phần GV tin hay không tin, nên không được làm đẹp quá thực tế:
//  1. Luôn hiện TÊN SÁCH. Không hiện tên sách thì GV không kiểm chứng được nguồn.
//  2. Phân biệt "trang thật" vs "trang ước lượng" — không được trình bày như nhau.
//  3. Nguồn từ OCR luôn có cảnh báo sai chính tả. Đây không phải chi tiết nhỏ:
//     OCR tiếng Việt đọc sai "THIẾT" thành "THIÊT"; trích dẫn sai thì mất uy tín ngay.
function pageLabel(c) {
  if (c.page == null) return "";
  return c.page_source === "real" ? `tr.${c.page}` : `tr.${c.page} (ước lượng)`;
}

function CitationBox({ c }) {
  const hasOcr = c.text_source === "ocr";
  return (
    <div className="citation-box">
      <div className="citation-head">
        <IconFileText size={13} />
        <span className="citation-title">{c.title || "Tài liệu"}</span>
        {c.chapter && <span className="citation-chapter">{c.chapter}</span>}
        {c.page != null && <span className="citation-page">{pageLabel(c)}</span>}
        {c.score != null && <span className="citation-score" title="Độ tương đồng với câu hỏi">{c.score.toFixed(2)}</span>}
      </div>
      {hasOcr && (
        <div className="citation-warning">
          <IconAlertTriangle size={12} />
          <span>Nội dung lấy từ bản OCR — có thể sai chính tả. Hãy đối chiếu với bản gốc.</span>
        </div>
      )}
      <div className="citation-content">{c.content}</div>
    </div>
  );
}

export function QuestionCitations({ citations, status, reason }) {
  if (!citations || !citations.length) {
    if (!status || status === "found" || status === "off") return null;
    return (
      <div className="citation-empty">
        <IconInfo size={13} />
        <span>{reason || "Không tìm thấy đoạn SGK đủ tin cậy — câu này KHÔNG có trích dẫn."}</span>
      </div>
    );
  }
  return (
    <div className="question-citations">
      <div className="citations-title">Đối chiếu SGK ({citations.length})</div>
      {citations.map((c, i) => (
        <CitationBox key={getCitationKey(c, i)} c={c} />
      ))}
    </div>
  );
}

export { CitationBox };
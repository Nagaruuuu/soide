// Block câu hỏi THỰC (có nội dung) từ text thô — lọc mảnh vụn, tiêu đề phần
// nhiều dòng, bảng ma trận và mục đề cương Y HỆT parseExamText nên khớp 1:1 với questions đã parse.
import { extractContentBlocks, extractOrd } from "../parser/parser.js";

export function contentBlocks(examText = "") {
  return extractContentBlocks(examText);
}

export function blockNumber(block, fallback = null) {
  const ord = extractOrd(block);
  return ord != null ? ord : fallback;
}

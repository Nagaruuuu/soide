// Chuẩn hóa và so khớp đáp án cho đủ 4 dạng thức GDPT 2018:
// mcq (A-F) | true_false (4 ý Đ/S) | short_answer (số / chuỗi ngắn) | essay (tự luận).
import { optNumber } from "../solver/solver.js";

export function normLetter(v) {
  const m = String(v ?? "").trim().match(/^([A-F])(?![\p{L}\d])(?:\s*[).:\-–]|$)/iu);
  return m ? m[1].toUpperCase() : null;
}

export function normText(v) {
  return String(v ?? "").trim().toLowerCase().replace(/\s+/g, " ").replace(/\.$/, "");
}

function mapTfToken(tok) {
  const s = String(tok ?? "").trim().toLowerCase().replace(/\.$/, "");
  if (s === "đ" || s === "đúng" || s === "d" || s === "dung" || s === "t" || s === "true") return "Đ";
  if (s === "s" || s === "sai" || s === "f" || s === "false") return "S";
  return null;
}

// Chuẩn hóa mọi biến thể đáp án Đúng/Sai 4 ý về dạng "Đ, S, Đ, S".
// Hỗ trợ: "Đ, S, Đ, S", "a-Đ, b-S, c-Đ, d-S", "a) Đúng; b) Sai; c) Đúng; d) Sai", "ĐSĐS", "TFTF".
export function normalizeTrueFalseAnswer(v) {
  const raw = String(v ?? "").normalize("NFC").trim();
  if (!raw) return null;

  // 1. Dạng ghép 4 ký tự liền (vd "ĐSĐS", "DSDS", "TFTF", "Đ S Đ S")
  const compact = raw.replace(/\s+/g, "");
  if (compact.length === 4 && /^[đdtfs]{4}$/iu.test(compact)) {
    const items = [...compact].map(mapTfToken);
    if (items.every(Boolean)) return items.join(", ");
  }

  // 2. Dạng có nhãn từng ý (vd "a) Đúng b) Sai c) Đúng d) Sai" hoặc "a-Đ, b-S, c-Đ, d-S")
  const labeled = [...raw.matchAll(/(?:^|[\s,;\n|/]+)[a-d1-4]\s*[).:\-–]\s*(đúng|dung|sai|true|false|[đdtfs])(?=$|[\s,;\n|/.])/giu)];
  if (labeled.length === 4) {
    const items = labeled.map((m) => mapTfToken(m[1]));
    if (items.every(Boolean)) return items.join(", ");
  }

  // 3. Dạng phân tách bằng dấu phẩy / chấm phẩy / xuống dòng / gạch chéo
  const parts = raw.split(/[,;\n|/]+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 4) {
    const items = parts.map((p) => {
      const stripped = p.replace(/^[a-d1-4]\s*[).:\-–]\s*/i, "").trim();
      return mapTfToken(stripped);
    });
    if (items.every(Boolean)) return items.join(", ");
  }

  return null;
}

export function shortAnswerMatches(a, b) {
  const sa = String(a ?? "").trim();
  const sb = String(b ?? "").trim();
  if (!sa || !sb) return false;
  const na = optNumber(sa);
  const nb = optNumber(sb);
  if (na != null && nb != null && Number.isFinite(na) && Number.isFinite(nb)) {
    const tol = Math.max(1e-6, 1e-4 * Math.max(Math.abs(na), Math.abs(nb)));
    return Math.abs(na - nb) <= tol;
  }
  const ta = normText(sa).replace(/(\d),(\d)/g, "$1.$2");
  const tb = normText(sb).replace(/(\d),(\d)/g, "$1.$2");
  return ta === tb;
}

export function answersMatch(a, b, questionKind = "mcq") {
  const sa = String(a ?? "").trim();
  const sb = String(b ?? "").trim();
  if (!sa || !sb) return false;
  if (questionKind === "essay") return false;
  if (questionKind === "true_false") {
    const ta = normalizeTrueFalseAnswer(sa);
    const tb = normalizeTrueFalseAnswer(sb);
    if (ta && tb) return ta === tb;
    return normText(sa) === normText(sb);
  }
  if (questionKind === "short_answer") {
    return shortAnswerMatches(sa, sb);
  }
  const la = normLetter(sa);
  const lb = normLetter(sb);
  if (la && lb) return la === lb;
  return normText(sa) === normText(sb);
}

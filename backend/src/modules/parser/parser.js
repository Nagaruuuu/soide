// Tách đề text thành mảng câu trắc nghiệm 4 lựa chọn.
// Hỗ trợ: mỗi option 1 dòng, 4 options trên 1 dòng, (A)/(B)/(C)/(D), numbering loạn,
// xử lý phần tiêu đề/mở đầu đề thi (preamble) không bị nhận nhầm thành câu hỏi rác.

function hasOptions(text) {
  const re = /(?:^|\s)(?:[-*•+–—]\s*)?(?:[\(\[（][A-Da-d][\)\]）]|\*\*[A-Da-d]\.\*\*|[A-Da-d][\.\):\/\-])\s+/g;
  const m = text.match(re);
  return m && m.length >= 2;
}

const NUMBERED_SECTION_RE = /^\s*(?:\d{1,2}\.\d{1,2}\s*[.)]?|\d{1,2}\s*[.)])\s*(?:trắc\s*nghiệm|tự\s*luận|đọc\s*[- ]?hiểu|làm\s*văn|trả\s*lời\s*ngắn|đúng\s*[- ]?sai|mục\s*tiêu|kiến\s*thức|nội\s*dung|k[ỹĩ]\s*năng|thái\s*độ|năng\s*lực|phẩm\s*chất|yêu\s*cầu\s*cần\s*đạt|câu\s*hỏi\s+(?:và\s+bài\s+tập|minh\s*họa|ôn\s*tập)|cấu\s*trúc\s+đề|khung\s+ma\s+trận|bảng\s+đặc\s*tả)\b/i;

function isStructuralSectionOptions(opts = [], blockText = "") {
  const clean = opts.map((s) => String(s || "").trim()).filter(Boolean);
  if (clean.length < 2) return false;
  const structHits = clean.filter((o) =>
    /^(?:MỤC\s*TIÊU|YÊU\s*CẦU\s*CẦN\s*ĐẠT|KIẾN\s*THỨC\s*(?:TRỌNG\s*TÂM|CẦN\s*NHỚ)?|K[ỸĨ]\s*NĂNG|HÌNH\s*THỨC|HỆ\s*THỐNG\s*(?:LÝ\s*THUYẾT|BÀI\s*TẬP|KIẾN\s*THỨC)|KHUNG\s*MA\s*TRẬN|MA\s*TRẬN|BẢNG\s*ĐẶC\s*TẢ|ĐẶC\s*TẢ|CẤU\s*TRÚC\s*ĐỀ|ĐỀ\s*(?:THI|KIỂM\s*TRA)|HƯỚNG\s*DẪN\s*(?:CHẤM|ÔN)|ĐÁP\s*ÁN|PHẦN\s*(?:TRẮC\s*NGHIỆM|TỰ\s*LUẬN)|I+\.\s*CÂU\s*TRẮC\s*NGHIỆM|CÂU\s*TRẮC\s*NGHIỆM|CÂU\s*HỎI\s*(?:TRẮC\s*NGHIỆM|TỰ\s*LUẬN|ÔN\s*TẬP|MINH\s*HỌA)|BÀI\s*TẬP\b|TÀI\s*LIỆU\s*(?:THAM\s*KHẢO|ÔN\s*TẬP))\b/i.test(o)
  ).length;
  if (structHits >= 2) return true;
  // Mục lục tài liệu: các phương án thực chất là dòng mục lục có dấu chấm dẫn tới số trang ("... 1", "... 5")
  if (clean.filter((o) => /\.{5,}\s*\d+\s*$/.test(o)).length >= 2) return true;
  if (clean.length === 2 && !opts[2] && !opts[3] && clean.filter((o) => /^(?:TRẮC\s*NGHIỆM|TỰ\s*LUẬN)\b/i.test(o)).length === 2) {
    return true;
  }
  // Các ý tự luận hình học/toán bị viết hoa A. B. C. D. ("Chứng minh ...", "Tính độ dài ...")
  const essayTaskHits = clean.filter((o) =>
    /\b(?:chứng\s*m[iì]nh|vẽ\s+hình|tính\s+(?:giá\s*trị|độ\s*dài|diện\s*tích|thể\s*tích|chu\s*vi)|viết\s+GT|kể\s*tên|rút\s*gọn)\b/i.test(o)
  ).length;
  if (essayTaskHits >= 2) return true;
  // Bài tự luận chỉ có 2 ý A., B. (không có C/D), vd: "Bài 1: Cho biểu thức / A. Biểu thức A là ...? / B. Tính giá trị ..."
  if (clean.length === 2 && !opts[2] && !opts[3]) {
    if (/^\s*Bài\s+\d+\b/i.test(blockText)) return true;
    const twoEssayHits = clean.filter((o) =>
      /^(?:tính\s+(?:giá\s*trị|độ\s*dài|diện\s*tích|chu\s*vi)|chứng\s*m[iì]nh|kể\s*tên|rút\s*gọn|tìm\s+x\b|vẽ\s+hình)\b|\bhay\s+\S+.*\?$/i.test(o)
    ).length;
    if (twoEssayHits >= 1 && /[?？]\s*$/.test(clean[0])) return true;
  }
  return false;
}

const UNIT_TOKENS = [
  "[đĐ][iI][ểỂeE][mM]",
  "[đĐ](?![\\p{L}\\d])",
  "%",
  "(?:cm|mm|dm|nm|μm|km|Km|KM|kg|Kg|mg|ml|mL|lít|lit|giây|phút|giờ|năm|tuổi|triệu|tỉ|tỷ|tấn|lần)(?![\\p{L}\\d])",
  "(?:m|g|s|h)(?![\\p{L}\\d])",
  "(?:Pa|kPa|MPa|GPa|Hz|kHz|MHz|GHz|THz|mmHg|cmH2O|MeV|GeV|keV|eV|kV|mV|μV|MV|mA|μA|kA|kJ|mJ|MJ|kW|MW|GW|mW|Wh|kWh|MWh|mAh|Ah|mol|mmol|GB|MB|KB|TB|PB|GiB|MiB|KiB|Gbps|Mbps|Kbps|bps|USD|VND|EUR|GBP|JPY|CNY|dB|rad|sr|lm|lx|Wb|Bq|Gy|Sv|cd|pF|nF|μF|mF|mH|μH|mT|μT|kΩ|MΩ|Ω|°C|°F|ppm|ppb|pH|atm|bar|cal|kcal|AM|PM)(?![\\p{L}\\d])",
  "[VWNJMLKCTFHSΩ](?![\\p{L}\\d])",
  "A(?![\\p{L}\\d.)])",
  "\\)",
].join("|");
const SCORE_UNIT_RE = `(?:${UNIT_TOKENS})`;
const QUESTION_START_RE = new RegExp(`^(?:\\s*(?:[cC][âÂaA][uU]\\s*\\d+|[bB][àÀaA][iI]\\s*(?:\\d+|[IVX]+\\b)|[qQ][uU][eE][sS][tT][iI][oO][nN]\\s*\\d+|§\\s*\\d+)|\\s*[1-9]\\d*\\.\\d+(?![ \\t]*${SCORE_UNIT_RE})(?:[.):](?:[ \\t]+|[ \\t]*$)|[ \\t]+(?=\\p{Lu}|[^\\n]{5,220}\\n\\s*A[.)])|[ \\t]*$)|\\s*\\d{1,3}[ \\t]*[.)](?:[ \\t]+(?=\\S)|(?=\\p{Lu})))`, "mu");

export function stripExamRubricFooter(text = "") {
  const normalized = String(text || "").normalize("NFC").replace(/\r\n/g, "\n")
    .replace(/(?:^|\n)[ \t]*(?:đề\s+vip\s+\d+(?:\s*\([^)\n]+\))?|tài\s+liệu\s+chia\s+sẻ\s+bởi\b[^\n]*)[ \t]*(?=\n|$)/gi, "")
    .replace(/[ \t]*TÀI\s+LIỆU\s+CHIA\s+SẺ\s+BỞI\s+[^\n]{3,140}(?=\n|$)/gi, "")
    .replace(/(?:^|\n)[ \t]*(?:your\s*answers?|student(?:'s|s')?\s*answers?|answer\s*(?:sheet|box|grid)|phiếu\s*(?:trả\s*lời|điền\s*đáp\s*án))\s*[:：]?[ \t]*(?:\n[ \t]*)*(?:\n(?:[ \t]*\d{1,3}[ \t]*[.)][ \t]*[_.\-…]*)+[ \t]*)+/gi, "\n");
  // Cắt bỏ phần ĐÁP ÁN / HƯỚNG DẪN CHẤM / BIỂU ĐIỂM hoặc dòng --- HẾT --- / ------ THE END ------ ở cuối đề (khi phía trước đã có câu hỏi thật)
  const cutoffCandidates = [];
  const rubricRe = /\n\s*(?:[-–—*_]{2,}[^\n]*?)?(?:(?:[IVX]{1,4}|\d{1,2})\.\s*)?(đáp\s*án(?:\s*(?:và|&|\/|–|-)\s*(?:hướng\s*dẫn\s*chấm|lời\s*giải(?:\s*chi\s*tiết)?|biểu\s*điểm|thang\s*điểm)|\s+(?:chi\s*tiết|tham\s*khảo|đề(?:\s*(?:kiểm\s*tra|thi))?|phần(?:\s+[IVX0-9]+)?))?|hướng\s*dẫn\s*chấm(?:\s*(?:bài(?:\s*kiểm\s*tra)?|đề(?:\s*(?:thi|kiểm\s*tra))?|(?:và|&)\s*(?:đáp\s*án|biểu\s*điểm)|môn\s+[^\n]{1,40}|(?:lịch\s*sử|địa\s*l[íý]|toán|vật\s*l[íý]|hóa\s*học|sinh\s*học|ngữ\s*văn|tiếng\s*anh|tin\s*học|công\s*nghệ|gdcd|khtn|ls\s*[&-]\s*đl)[^\n]{0,60})?)?|biểu\s*điểm(?:\s+(?:đề|chấm|kiểm\s*tra))?)\s*(?:[:.]?\s*(?:\n|$)|(?:[-–—:\s]*(?:đề\s*(?:kiểm\s*tra|thi)|bài\s*kiểm\s*tra|môn|cuối\s*k[ìỳ]|giữa\s*k[ìỳ]|học\s*k[ìỳ]|chính\s*thức|lớp\s*\d+|khtn|gdcd|[A-ZÀ-ỸĐ]{2,}\s+\d{1,2})[^\n]{0,80})(?:\n|$))/gi;
  let firstRubricIdx = -1;
  for (const rm of normalized.matchAll(rubricRe)) {
    const label = rm[1].toLowerCase().trim();
    const isBareDapAn = label === "đáp án";
    if (isBareDapAn) {
      const after = normalized.slice(rm.index + rm[0].length, rm.index + rm[0].length + 1800);
      // Nếu là đáp án ngắn gắn cuối TỪNG câu trong file "Đề + lời giải từng câu" (ngay sau là Lời giải / câu kế tiếp có Đáp án/Lời giải) -> KHÔNG cắt
      if (/^\s*[^\n]{0,60}(?:\n\s*Lời\s*giải\b|\n[^\n]*□)|\n\s*PHẦN\s+[IVX0-9]+\b|\n\s*Câu\s+\d+\b[\s\S]{0,1200}\n\s*(?:Lời\s*giải|Đáp\s*án)\s*[:.]/i.test(after)) {
        continue;
      }
    }
    firstRubricIdx = rm.index;
    cutoffCandidates.push(rm.index);
    break;
  }
  const hetRe = /(?:^|\n|[.!?…)\]"'”’][ \t]*)[ \t]*[-–—=_~*]{1,}[ \t]*(?:hết(?:\s+(?:đề|phần|bài)(?:\s+\S+){0,2})?|(?:the\s+)?end|chúc\s+các\s+em\b[^\n]{0,60})[ \t]*[-–—=_~*]{1,}(?![\p{L}\d])/giu;
  for (const hm of normalized.matchAll(hetRe)) {
    // Không cắt tại "--- HẾT PHẦN I ---" nếu phía sau vẫn còn PHẦN / Câu / Bài tiếp theo trước phần đáp án
    if (/hết\s+phần\b/i.test(hm[0])) {
      const endLimit = firstRubricIdx > hm.index ? firstRubricIdx : Math.min(normalized.length, hm.index + hm[0].length + 1500);
      const afterBeforeRubric = normalized.slice(hm.index + hm[0].length, endLimit);
      if (/(?:^|\n)\s*(?:(?:[AB]\.\s*)?PHẦN\s+(?:[IVX0-9]+\b|(?:trắc\s*nghiệm|tự\s*luận|đúng\s*[-–/]?\s*sai|trả\s*lời\s*ngắn)\b)|[IVX]+\.\s*(?:PHẦN\s+)?(?:trắc\s*nghiệm|tự\s*luận|đúng\s*[-–/]?\s*sai|trả\s*lời\s*ngắn)|(?:Câu|Bài|Question)\s*\d+)/i.test(afterBeforeRubric)) {
        continue;
      }
    }
    cutoffCandidates.push(hm.index);
    break;
  }
  const earliestCut = cutoffCandidates.length ? Math.min(...cutoffCandidates) : -1;
  if (earliestCut > 150 && /(?:câu|bài|question)\s*0?1\b|(?:^|\n)\s*1(?:\.1)?\s*[.)]/im.test(normalized.slice(0, earliestCut))) {
    return normalized.slice(0, earliestCut).trimEnd();
  }
  return normalized;
}

export function detectSectionMeta(line) {
  const t = String(line || "").trim();
  if (!t || t.length > 140) return null;
  // Hỗ trợ: "PHẦN I...", "I. TRẮC NGHIỆM", "A. PHẦN TỰ LUẬN", "Phần trắc nghiệm:", KHÔNG bắt nhầm câu hỏi "Phần mềm...", "Phần cứng..."
  const m = t.match(/^(?:(?:[AB]\.\s*)?PHẦN\s+([IVX0-9]+\b)(.*)$|([IVX]+)\.\s*(?:PHẦN\s+)?(.*)$|(?:[AB]\.\s*)?PHẦN\s+(?=(?:trắc\s*nghiệm|tự\s*luận|đúng\s*[-–/]?\s*sai|trả\s*lời\s*ngắn|đọc\s*[- ]?hiểu|làm\s*văn)\b)(.*)$)/i);
  if (!m) return null;
  const roman = (m[1] || m[3] || "").toUpperCase();
  const rest = (m[2] || m[4] || m[5] || "").trim();
  // Nếu là "Phần 1/2/..." hay "Phần I/II..." nhưng có dấu '?' cuối câu thì vẫn là câu hỏi, không phải tiêu đề phần
  if (/[?？]\s*$/.test(t)) return null;
  // Tránh nhận nhầm câu hỏi bắt đầu bằng "I. ..." nếu không có từ khóa loại đề
  if (!m[1] && !m[5] && !/phần|trắc\s*nghiệm|tự\s*luận|đúng\s*[-–/]?\s*sai|trả\s*lời\s*ngắn/i.test(t)) return null;

  let kind = null;
  if (/đúng\s*[-–/]?\s*sai/i.test(rest)) kind = "true_false";
  else if (/trả\s*lời\s*ngắn/i.test(rest)) kind = "short_answer";
  else if (/tự\s*luận/i.test(rest)) kind = "essay";
  else if (/nhiều\s*(?:phương\s*án|lựa\s*chọn)|trắc\s*nghiệm/i.test(rest)) kind = "mcq";
  else if (roman === "I") kind = "mcq";
  else if (roman === "II") kind = "true_false";
  else if (roman === "III") kind = "short_answer";
  else if (roman === "IV") kind = "essay";

  const label = roman ? `Phần ${roman}` : (kind === "essay" ? "Tự luận" : kind === "short_answer" ? "Trả lời ngắn" : kind === "true_false" ? "Đúng - Sai" : "Trắc nghiệm");
  return { label, kind };
}

function parseExamInternal(text = "") {
  const normalized = stripExamRubricFooter(text);
  const chunks = splitChunks(normalized);
  const out = [];
  const keptBlocks = [];
  const warnings = [];
  const seenOrd = new Map();
  let curSection = null;
  const seenSections = new Set();
  let hasMultiSections = false;

  // Bỏ qua các ô rác bảng Ma trận / Bản đặc tả ở đầu file ("Câu 1\nX", "câu 40 Tổng số câu...", "15% (1,5 điểm)...")
  const hasMatrixHeader = /(?:(?:khung\s*)?ma\s*trận(?:\s*(?:nội\s*dung|đề\s*thi|kiểm\s*tra|\bkt\b))?|bản[g]?\s*đặc\s*tả|đơn\s*vị\s+kiến\s*thức[\s\S]{0,120}mức\s*độ|tỉ\s*lệ\s*%[\s\S]{0,140}(?:tỉ\s*lệ\s*chung|\(%?\))|\b\d{1,2}(?:[.,]\d+)?%[\s\n]+\(\s*\d+[.,]\d+\s*điểm\s*\))/i.test(normalized.slice(0, 8000));

  for (let i = 0; i < chunks.length; i++) {
    const origChunk = chunks[i];
    let rawChunk = origChunk;
    // Kiểm tra nếu chunk chứa marker PHẦN I/II/III/IV ở đầu hoặc cuối (do split cắt ngang)
    const lines = rawChunk.split("\n");
    let nextSectionAfterThis = null;
    const keptLines = [];
    for (const ln of lines) {
      const sec = detectSectionMeta(ln);
      if (sec) {
        seenSections.add(sec.label);
        hasMultiSections = seenSections.size >= 2;
        if (keptLines.length === 0) {
          curSection = sec;
        } else {
          // Tiêu đề PHẦN mới nằm ở cuối câu trước -> lưu lại cho câu kế tiếp
          nextSectionAfterThis = sec;
        }
        continue;
      }
      keptLines.push(ln);
    }
    rawChunk = keptLines.join("\n").trim();
    if (!rawChunk) {
      if (nextSectionAfterThis) curSection = nextSectionAfterThis;
      continue;
    }

    const qSection = curSection;
    const q = parseOne(rawChunk, { sectionKind: qSection?.kind || null });
    const rawOrd = extractOrd(rawChunk);
    if (nextSectionAfterThis) curSection = nextSectionAfterThis;
    if (!q || (!q.content && !q.opt_a && !q.opt_b && !q.opt_c && !q.opt_d)) continue;
    if (chunks.length > 1 && !q.opt_a && !q.opt_b && !q.expected_answer) {
      const bodyNoMeta = q.content.replace(/họ\s*(?:và\s*)?tên\s*:[\s\S]*$/i, "").trim();
      // Bảng đáp án tổng hợp "Câu / 1 / 2 / 3 / 4 / 5a"
      const isColNumberHeader = /^(?:câu(?:\s+|\s*\/\s*))?1(?:(?:\s+|\s*\/\s*)\d+[a-d]?){2,}\s*$/i.test(bodyNoMeta);
      if (isColNumberHeader) continue;
      if (hasMatrixHeader && chunks.length > 1) {
        const tokens = bodyNoMeta ? bodyNoMeta.split(/[\s,;|\/]+/).filter(Boolean) : [];
        const isMatrixCells = tokens.length > 0 && bodyNoMeta.length < 120
          && tokens.every((t) => /^(?:[a-dA-DxX✓✔×BHTV]|[Nn][Bb]|[Tt][Hh]|[Vv][Dd][Cc]?|D\d+|\d+(?:[.,]\d+)?|câu|tổng|số|điểm|tỉ|lệ|%)$/i.test(t));
        const isMatrixSummary = /\b(?:tổng\s+số\s+câu|tổng\s+số\s+điểm|tỉ\s*lệ\s*(?:%|chung))\b/i.test(bodyNoMeta)
          || /^\s*(?:câu(?:\s*\/\s*\d+|\s+\d+)|tổng\s+số|bản[g]?\s*đặc\s*tả|xây\s*dựng\s+ma\s*trận)\b/i.test(bodyNoMeta)
          || (!/^\s*(?:câu|bài|question)\s*\d+/i.test(rawChunk) && (
            /(?:ma\s*trận\s+đề\s+kiểm\s*tra|đơn\s*vị\s+kiến\s*thức[\s\S]{0,80}mức\s*độ|\b\d{1,2}(?:[.,]\d+)?%\s*(?:\(\s*\d+[.,]\d+\s*điểm\s*\)|(?:\n|$)))/i.test(bodyNoMeta)
            || (out.length === 0 && !/[?？]/.test(bodyNoMeta))
          ));
        if (/^ma\s*trận\b/i.test(bodyNoMeta) || isMatrixCells || isMatrixSummary) {
          continue;
        }
      }
    }

    // Loại bỏ các đoạn tiêu đề/đề cương/thông tin trường lớp bị trôi qua nếu không có phương án/đáp án
    const hasAnyOpt = Boolean(q.opt_a || q.opt_b || q.opt_c || q.opt_d);
    const hasOrd = rawOrd != null;
    const isOutlineHeaderChunk = !hasAnyOpt && !q.expected_answer && chunks.length > 1 && (
      /^\s*(?:tài\s*liệu(?:\s*tham\s*khảo)?|mục\s*tiêu|yêu\s*cầu\s*cần\s*đạt|nội\s*dung\s*(?:ôn\s*tập|kiểm\s*tra)|hình\s*thức\s*kiểm\s*tra|kiến\s*thức(?:\s*(?:trọng\s*tâm|cần\s*nhớ))?|k[ỹĩ]\s*năng)\s*[:.]/i.test(q.content)
      || (/^\s*(?:chương|phần|chủ\s*đề)\s+(?:\d+|[IVX]+)\b/i.test(q.content) && /\b(?:YÊU\s*CẦU\s*CẦN\s*ĐẠT|MỤC\s*TIÊU|KIẾN\s*THỨC|BẢNG\s*ĐẶC\s*TẢ|KHUNG\s*MA\s*TRẬN)\b/i.test(q.content))
      || (/^\s*câu\s*hỏi\s*minh\s*họa\b/i.test(q.content) && !/[?？]/.test(q.content))
      || /^\s*(?:(?:\d{1,2}\s+)?(?:họ\s*(?:và\s*)?tên\s*(?:thí\s*sinh)?|số\s*báo\s*danh|phòng\s*thi|giám\s*thị)\s*:|(?:[A-D]\.|[IVX]+\.)\s*(?:language\s+focus|reading|writing|listening|speaking|phonetics|vocabulary|grammar|use\s+of\s+english)\b)/i.test(q.content)
    );
    if (isOutlineHeaderChunk) {
      continue;
    }
    if (!hasAnyOpt && !hasOrd && !q.expected_answer && chunks.length > 1) {
      continue;
    }

    if (rawOrd != null) q.ord = rawOrd;
    // Nếu đề có nhiều phần (Phần I, II, III, IV) đánh số lại từ Câu 1, gắn nhãn phần để khớp 1:1 với file gốc
    if (hasMultiSections && qSection?.label && rawOrd != null && qSection.label !== "Phần I") {
      q.content = `[${qSection.label} - Câu ${rawOrd}] ${q.content}`;
    }

    out.push(q);
    keptBlocks.push(origChunk);
    if (rawOrd != null) {
      const ordKey = hasMultiSections && qSection?.label ? `${qSection.label}:${rawOrd}` : rawOrd;
      if (seenOrd.has(ordKey)) warnings.push(`Trùng số câu ${rawOrd} (câu ${seenOrd.get(ordKey)} và câu ${out.length}).`);
      else seenOrd.set(ordKey, out.length);
    }
  }

  // phát hiện nhảy số (chỉ khi đề 1 phần liên tục; bỏ qua dạng 1.1, 1.2)
  if (!hasMultiSections) {
    const ords = [...seenOrd.keys()].filter(Number.isInteger).sort((a, b) => a - b);
    for (let i = 1; i < ords.length; i++) {
      if (ords[i] !== ords[i - 1] + 1) {
        warnings.push(`Đánh số nhảy từ câu ${ords[i - 1]} sang câu ${ords[i]} — kiểm tra thiếu câu.`);
        break;
      }
    }
  }
  out.warnings = warnings;
  return { questions: out, blocks: keptBlocks };
}

export function parseExamText(text = "") {
  return parseExamInternal(text).questions;
}

export function extractContentBlocks(text = "") {
  return parseExamInternal(text).blocks;
}

// Tách text thô thành block theo mốc Câu/Bài/N. Dùng chung cho validator để block khớp 1:1 với questions.
export function splitQuestionBlocks(text = "") {
  const normalized = stripExamRubricFooter(text);
  // Tách trước các mốc đầu dòng (PHẦN I/II/..., Câu N, Bài N, Question N, 1.1, 1.) VÀ các mốc X.Y inline sau phương án D (vd "...vật lý 1.2 A. Là...")
  // Lưu ý: dùng \p{Lu} (strict uppercase) để không khớp chữ thường 'đ' trong "(5.0 điểm)", và bỏ 0.xx / đơn vị điểm / SI / IT / tiền tệ.
  const inlineDecRe = new RegExp(`([^\\n,])[ \\t]+([1-9]\\d*\\.\\d+[ \\t]+(?!${SCORE_UNIT_RE})(?=\\p{Lu}))`, "gu");
  const withInlineBreaks = normalized.replace(inlineDecRe, (m, prevCh, rest, offset, str) => {
    const before = str.slice(Math.max(0, offset - 30), offset + 1);
    if (/(?:phiên\s*bản|windows|version|python|usb|html|http|ieee|iso|cấp|loại|bước|mục|điều|khoản|trang|bằng|là|có|đạt|khoảng|từ|đến|tới|với|nặng|cao|dài|rộng|dòng\s*điện|hiệu\s*điện\s*thế|điện\s*áp|công\s*suất|áp\s*suất|nhiệt\s*độ|khối\s*lượng|dung\s*lượng|tốc\s*độ|vận\s*tốc|lực|[=+\-*/<>≤≥])\s*$/iu.test(before)) {
      return m;
    }
    const afterStart = offset + m.length;
    let afterPreview = str.slice(afterStart, afterStart + 600);
    const nextExplicitQ = afterPreview.search(/(?:^|\n)\s*(?:Câu|Bài|Question)\s*\d+/i);
    if (nextExplicitQ >= 0) afterPreview = afterPreview.slice(0, nextExplicitQ);

    // Nếu ngay sau X.Y là 1 chữ cái HOA đơn (vd "2.5 A. Hỏi...", "2.5 R cắt...") không phải nhãn phương án "A. ... B. ..." -> không tách
    if (/^[A-Z](?![\p{L}\d])/u.test(afterPreview)) {
      const mB = afterPreview.match(/(?:^|\s)B[.)]\s+\S/);
      const isOptAStart = /^A[.)]\s+\S/.test(afterPreview)
        && Boolean(mB)
        && !/(?:^|\s)A[.)]\s+\S/.test(afterPreview.slice(1, mB.index));
      if (!isOptAStart) return m;
    }

    // Chỉ tách mốc X.Y inline khi nằm trong ngữ cảnh câu hỏi hợp lệ:
    // từ đầu câu hiện tại trước đó đã có phương án B./C./D., và sau X.Y có cặp phương án A. ... B.
    let prevContext = str.slice(Math.max(0, offset - 1500), offset + 1);
    const explicitQMatches = [...prevContext.matchAll(/(?:^|\n)\s*(?:Câu|Bài|Question)\s*\d+/gi)];
    if (explicitQMatches.length) {
      prevContext = prevContext.slice(explicitQMatches[explicitQMatches.length - 1].index);
    }
    const hasPrevOpts = /(?:^|\s)[B-D][.)]\s+\S/m.test(prevContext);
    const hasNextOpts = /(?:^|\s)A[.)]\s+\S[\s\S]{0,500}(?:^|\s)B[.)]\s+\S/m.test(afterPreview);
    if (!hasPrevOpts || !hasNextOpts) return m;
    return `${prevCh}\n${rest}`;
  });
  // Dùng \p{Lu} ở ngoài /i để không tách nhầm "0.25 điểm)" hay "3.0 ĐIỂM)", cho phép X.Y có chữ thường nếu ngay dưới có phương án A. (vd "3.9 ổ đĩa CDROM...")
  const splitRe = new RegExp(`(?=^(?:\\s*(?:(?:[AB]\\.[ \\t]*)?[pP][hH][ầẦaA][nN][ \\t]+(?:[ivxIVX]+\\b|\\d+\\b|(?:trắc[ \\t]*nghiệm|tự[ \\t]*luận|đúng[ \\t]*[-–/]?[ \\t]*sai|trả[ \\t]*lời[ \\t]*ngắn)\\b)|[ivxIVX]+\\.[ \\t]*(?:[pP][hH][ầẦaA][nN][ \\t]+)?(?:trắc[ \\t]*nghiệm|tự[ \\t]*luận|đúng[ \\t]*[-–/]?[ \\t]*sai|trả[ \\t]*lời[ \\t]*ngắn)|[cC][âÂaA][uU]\\s*\\d+|[bB][àÀaA][iI]\\s*(?:\\d+|[IVX]+\\b)|[qQ][uU][eE][sS][tT][iI][oO][nN]\\s*\\d+)|\\s*[1-9]\\d*\\.\\d+(?![ \\t]*${SCORE_UNIT_RE})(?:[.):](?:[ \\t]+|[ \\t]*(?=\\n|$))|[ \\t]+(?=\\p{Lu}|[^\\n]{5,220}\\n\\s*A[.)])|[ \\t]*(?=\\n[ \\t]*[^\\s\\p{Ll}]))|\\s*\\d{1,3}[ \\t]*[.)](?:[ \\t]+(?=\\S)|(?=\\p{Lu}))))`, "gmu");
  const parts = withInlineBreaks.split(splitRe)
    .map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return [normalized].map((s) => s.trim()).filter(Boolean);

  const isBareNumberedSubItem = (p) => /^\s*\d+\s*[.)]\s/.test(p) && !/^\s*(?:câu|bài)\s*\d+/i.test(p) && !hasOptions(p);
  const isSequentialListCont = (prev, p) => {
    const mCur = p.match(/^\s*(\d+)\s*([.)])\s/);
    if (!mCur) return false;
    const n = Number(mCur[1]);
    if (mCur[2] === ")") return n >= 2 && new RegExp(`(?:^|\\n)\\s*${n - 1}\\)\\s`).test(prev);
    return n >= 2 && n <= 6 && /^\s*(?:câu|bài)\s*\d+/i.test(prev) && !hasOptions(prev) && new RegExp(`(?:^|\\n|\\s)${n - 1}\\.\\s`).test(prev);
  };
  const isRosterSubItem = (p) =>
    /(số\s*tt|stt)\s+họ\s*(và\s*)?tên/i.test(p)
    || /họ\s*(và\s*)?tên.*(chức\s*vụ|ghi\s*chú|điện\s*thoại|sđt)/i.test(p)
    || /(phó\s*trưởng|trưởng\s*điểm\s*thi|thư\s*ký\s*điểm\s*thi|cán\s*bộ\s*giám\s*sát)/i.test(p);

  const merged = [];
  let hasExplicitCauBaiInSection = false;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (NUMBERED_SECTION_RE.test(p) && !/\bnào\s+sau\s+đây\b/i.test(p) && !/[?？]/.test(p)) {
      // Mục tiêu đề dạng "1. Trắc nghiệm (4 điểm)", "1. Tự luận (6 điểm)", "1. Kiến thức." -> không phải câu hỏi
      hasExplicitCauBaiInSection = false;
      if (hasOptions(p)) merged.push(p);
      continue;
    }
    const pLines = p.split("\n");
    const startsWithSection = detectSectionMeta(pLines[0]) !== null;
    if (startsWithSection) hasExplicitCauBaiInSection = false;
    const isQStart = QUESTION_START_RE.test(p) || startsWithSection;
    // Nếu block trước chỉ là số thứ tự trơ (vd "6.3" hoặc "6.4") và block sau là số cũ "21. Ngôn ngữ..." -> gộp chung
    const prevIsBareDecimalId = merged.length > 0 && /^\s*[1-9]\d*\.\d+\s*$/.test(merged[merged.length - 1])
      && /^\s*\d{1,3}\s*[.)]\s+\S/.test(p);
    // Khôi phục phương án A bị Word tự đánh số thành "1. ... B. ... C. ..." (không có A.) ngay dưới câu dẫn
    const isWordAutoOptA = isQStart && merged.length > 0 && /^\s*1\.\s+/.test(p)
      && /\bB[\.\)]\s+[\s\S]*\bC[\.\)]\s+/.test(p) && !/\bA[\.\)]\s+/.test(p) && !hasOptions(merged[merged.length - 1]);
    if (prevIsBareDecimalId) {
      merged[merged.length - 1] += "\n" + p;
    } else if (isWordAutoOptA) {
      merged[merged.length - 1] += "\n" + p.replace(/^\s*1\.\s+/, "A. ");
    } else if (isQStart && merged.length > 0 && ((isBareNumberedSubItem(p) && (isRosterSubItem(p) || hasExplicitCauBaiInSection)) || isSequentialListCont(merged[merged.length - 1], p))) {
      // Mục con đánh số (1., 2., ... hoặc mục cuối 6) ngay sau 5)) nằm trong Câu/Bài trước đó -> gộp vào câu trước
      merged[merged.length - 1] += "\n" + p;
    } else if (isQStart) {
      merged.push(p);
      if (/^\s*(?:câu|bài)\s*\d+/i.test(p)) hasExplicitCauBaiInSection = true;
      if (pLines.slice(1).some((ln) => detectSectionMeta(ln) !== null)) hasExplicitCauBaiInSection = false;
    } else if (merged.length > 0) {
      // Bỏ qua dòng footer đề thi dạng '--- HẾT ---' hoặc 'Cán bộ coi thi...'
      if (!/^(?:[-=_~*]{3,}|\s*hết\s*|\s*cán bộ coi thi\b)/i.test(p)) {
        merged[merged.length - 1] += "\n" + p;
        if (pLines.some((ln) => detectSectionMeta(ln) !== null)) hasExplicitCauBaiInSection = false;
      }
    } else {
      // Phần đầu tiên không bắt đầu bằng "Câu N":
      // Nếu có các câu phía sau mà phần này KHÔNG có phương án A/B/C/D (hoặc A..D thực ra là mục đề cương A. MỤC TIÊU...) thì bỏ qua!
      if (hasOptions(p) || parts.length === 1) {
        // Lọc bỏ các dòng hành chính/tiêu đề đề thi đứng trước câu dẫn đầu tiên (VD: TRƯỜNG THPT..., PHẦN I..., Thời gian:...),
        // nhưng GIỮ lại dòng trống giữa các câu không đánh số (gộp nhiều dòng trống liên tiếp thành 1) để bộ tách không số hoạt động.
        const cleanedLines = [];
        let blankRun = 0;
        for (const ln of p.split("\n")) {
          const t = ln.trim();
          if (!t) {
            blankRun++;
            if (cleanedLines.length > 0 && blankRun === 1) cleanedLines.push("");
            continue;
          }
          if (/^(?:TRƯỜNG\s+|SỞ\s+GD|UBND\s+|PHÒNG\s+GD|TỔ\s+|NĂM\s+HỌC\b|ĐỀ\s+KIỂM\s+TRA|ĐỀ\s+THI|ĐỀ\s+CHÍNH\s+THỨC|MÔN\s*[:\-]|Thời\s+gian\s*[:\-]|PHẦN\s+[IVX0-9]+[.\s:]|Thí\s+sinh\s+trả\s+lời|Mỗi\s+câu\s+thí\s+sinh|Họ\s+và\s+tên|Số\s+báo\s+danh|Mã\s+đề)/i.test(t)) {
            continue;
          }
          blankRun = 0;
          cleanedLines.push(ln);
        }
        while (cleanedLines.length && cleanedLines[cleanedLines.length - 1] === "") cleanedLines.pop();
        let cleaned = cleanedLines.join("\n").trim();
        // Nếu tiêu đề bị dính trên cùng 1 dòng với câu dẫn (do mammoth/XML gộp dòng)
        cleaned = cleaned
          .replace(/^[\s\S]*?(?:Mỗi\s+câu\s+(?:thí\s+sinh|học\s+sinh)\s+chỉ\s+chọn\s+một\s+phương\s+án\.?|Thí\s+sinh\s+trả\s+lời\s+từ\s+câu\s+\d+\s+đến\s+câu\s+\d+\.?|Thời\s+gian\s*:\s*\d+\s*phút(?:\s*\([^)]*\))?)\s*/i, "")
          .replace(/^[\s\S]*?\(Đề\s+thi\s+có[^)]*trang\)\s*/i, "")
          .replace(/^NĂM\s+HỌC\s+\d{4}\s*[–\-]\s*\d{4}[^\n]*?(?:Lớp\s+\d{1,2}|\(Đề\s+thi[^)]*\))\s*/i, "")
          .trim();
        merged.push(cleaned || p);
      }
    }
  }
  const baseChunks = merged.length ? merged : [normalized];
  // Tách tiếp các câu trắc nghiệm KHÔNG đánh số nằm kế tiếp sau phương án C./D. (ngăn cách bởi dòng trống hoặc stem mới trước A./B./C.)
  const finalChunks = [];
  for (const ch of baseChunks) {
    const aStarts = [...ch.matchAll(/^\s*A[\.\)]\s+\S/gm)];
    if (aStarts.length < 2) {
      finalChunks.push(ch);
      continue;
    }
    const chLines = ch.split("\n");
    let sawB = false;
    let sawCD = false;
    let curStart = 0;
    const subParts = [];
    for (let li = 0; li < chLines.length; li++) {
      const t = chLines[li].trim();
      if (/(?:^|\s)B[\.\)]\s+\S/.test(t)) sawB = true;
      if (/(?:^|\s)[CD][\.\)]\s+\S/.test(t) && sawB) sawCD = true;
      // Nếu đã qua B và C/D, gặp dòng trống hoặc kết thúc câu rồi thấy một đoạn văn dẫn mới (không phải D./Đáp án/Lời giải)
      // mà phía trước dòng 'A. ' tiếp theo chỉ là stem mới -> tách ra!
      if (sawCD && t === "") {
        // Tìm dòng khác rỗng đầu tiên sau khoảng trống
        let nextNonEmpty = li + 1;
        while (nextNonEmpty < chLines.length && chLines[nextNonEmpty].trim() === "") nextNonEmpty++;
        if (nextNonEmpty < chLines.length) {
          const nt = chLines[nextNonEmpty].trim();
          const rest = chLines.slice(nextNonEmpty).join("\n");
          const isContinuationOpt = /^[D][\.\)]\s+/i.test(nt) || /^(?:đáp\s*án|lời\s*giải|giải\s*thích|hướng\s*dẫn)\b/i.test(nt);
          // Đảm bảo phần còn lại thực sự chứa ít nhất 1 cặp A. ... B. ... mới (B có thể cùng dòng A)
          const hasNextAB = /^\s*A[\.\)]\s+\S[\s\S]*(?:^|\s)B[\.\)]\s+\S/m.test(rest);
          if (!isContinuationOpt && hasNextAB && !/^\s*[A-D][\.\)]\s+/.test(nt)) {
            subParts.push(chLines.slice(curStart, li).join("\n").trim());
            curStart = nextNonEmpty;
            sawB = false;
            sawCD = false;
            li = nextNonEmpty - 1;
          }
        }
      }
    }
    subParts.push(chLines.slice(curStart).join("\n").trim());
    for (const sp of subParts) if (sp) finalChunks.push(sp);
  }
  return finalChunks;
}

function splitChunks(text) {
  // Tách theo Câu/Bài/N. khi ở đầu dòng (hoặc đầu chuỗi)
  return splitQuestionBlocks(text);
}

const BARE_DEC_ORD_RE = new RegExp(`^\\s*([1-9]\\d*)\\.(\\d+)(?![ \\t]*${SCORE_UNIT_RE})(?:\\s*[.):]|\\s|$)`, "u");
const Q_PREFIX_RE = new RegExp(
  `^(?:(?:Câu\\s*\\d+(?:\\.\\d+)?|Bài\\s*(?:\\d+|[IVX]+\\b)|Question\\s*\\d+)(?:\\s*[:.)]\\s*|\\s+-\\s+|\\s+|$)|[1-9]\\d*\\.\\d+(?![ \\t]*${SCORE_UNIT_RE})(?:\\s*[:.)]\\s*|\\s+-\\s+|\\s+|$)|\\d+\\s*(?:[:.)](?!\\d)\\s*|\\s+-\\s+))`,
  "iu"
);

export function extractOrd(chunk) {
  const s = String(chunk);
  let m = s.match(/^\s*(?:Câu|Bài|Question)\s*(\d+)(?:\.(\d+))?(?:\s*[.):]|\s|$)/i);
  if (m) return m[2] ? `${m[1]}.${m[2]}` : Number(m[1]);
  m = s.match(BARE_DEC_ORD_RE);
  if (m) return `${m[1]}.${m[2]}`;
  m = s.match(/^\s*(\d+)\s*[.):](?!\d)/);
  if (m) return Number(m[1]);
  return null;
}

// Dùng (?![\p{L}\d]) + /u thay cho \b để tránh khớp nhầm chữ cái đầu từ tiếng Việt có dấu ("Chọn câu..." -> 'c' trước 'â')!
// Với từ "Chọn", bắt buộc có ":" / "-" hoặc chữ HOA đứng độc lập A-D để không bắt nhầm câu đề bài ("Chọn câu đúng...").
const ANS_KW_PART = "(?:[đĐ][áÁaA][pP]\\s*[áÁaA][nN](?:\\s*(?:[đĐ][úÚuU][nN][gG]|[cC][hH][íÍiI][nN][hH]\\s*[xX][áÁaA][cC]))?(?:\\s*[lL][àÀaA])?|[dD][aA][pP]\\s*[aA][nN](?:\\s*(?:[dD][uU][nN][gG]|[cC][hH][iI][nN][hH]\\s*[xX][aA][cC]))?(?:\\s*[lL][aA])?|(?:[đĐ]\\/[aA]|[đĐ]\\.[aA]|[đĐ][aA]|[dD][aA])\\s*[:\\-]|[aA][nN][sS][wW][eE][rR]|[kK][eE][yY])";
const CHON_KW_PART = "(?:[cC][hH][ọỌoO][nN]|[cC][hH][oO][nN])(?:\\s+(?:[đĐ][áÁaA][pP]\\s*[áÁaA][nN]|[dD][aA][pP]\\s*[aA][nN]))?";
const TRAILING_ANS_RE = new RegExp(
  `(?:[-*•>→⇒–—~=]*\\s*(?:\\[|\\()?\\s*)?(?:${ANS_KW_PART}\\s*[:\\-]?\\s*([A-Da-d])(?!\\s*(?:và|&|,|hoặc|hay)(?![\\p{L}\\d]))|${CHON_KW_PART}(?:\\s*[:\\-]\\s*([A-Da-d])|\\s+([A-D]))(?!\\s*(?:và|&|,|hoặc|hay)(?![\\p{L}\\d])))(?![\\p{L}\\d])(?:\\s*[.)\\]]|\\s+[^\\n]*)?$`,
  "u"
);

function stripTrailingAnswer(optText, q) {
  let s = String(optText || "").trim();
  const m = s.match(TRAILING_ANS_RE);
  if (m && !(m.index === 0 && /^(?:đáp\s*án|chọn)\s+[A-Da-d]\s+(?:và|&|,|hoặc|hay|đều|là|đúng|sai)(?![\p{L}\d])/iu.test(s))) {
    const ans = m[1] || m[2] || m[3];
    if (ans && !q.expected_answer) q.expected_answer = ans.toUpperCase();
    s = s.slice(0, m.index).trim();
  }
  // Dọn sạch các ký tự mũi tên/dấu gạch/dấu bằng sót lại ở cuối đáp án
  s = s.replace(/[-*•>→⇒–—~=]+\s*$/, "").trim();
  return s;
}

export function parseOne(block, { sectionKind = null } = {}) {
  let text = String(block || "").trim();
  if (!text) return null;
  const q = { content: "", opt_a: "", opt_b: "", opt_c: "", opt_d: "", expected_answer: "", explanation: "" };
  if (sectionKind) q.question_kind = sectionKind;

  // 1. Lời giải / đáp án ở cuối block (neo đầu dòng, yêu cầu ':' hoặc dòng tiêu đề riêng; không ăn nhầm phương án hoặc câu dẫn còn A..D)
  let m = text.match(/(?:^|\n)[ \t]*(lời giải|loi giai|bài giải|bai giai|giải thích|giai thich|hướng dẫn(?:\s*giải)?|huong dan(?:\s*giai)?)[ \t]*(?::[ \t]*|\.?[ \t]*\n)([\s\S]*)$/i);
  const expTail = m ? (m[2] || "") : "";
  const tailHasOpts = Boolean(m) && (
    /(?:^|\s)(?:[\(\[（]A[\)\]）]|A[\.\)])\s+\S[\s\S]*(?:^|\s)(?:[\(\[（]B[\)\]）]|B[\.\)])\s+\S/m.test(expTail)
    || /(?:^|\n)\s*(?:[\(\[（][CD][\)\]）]|[CD][\.\)])\s+\S/m.test(expTail)
  );
  if (m && !tailHasOpts) {
    q.explanation = expTail.trim();
    text = text.slice(0, m.index).trim();
  }

  // 1b. Tách "Đáp số: ..." (thường dùng cho câu trả lời ngắn / tự luận)
  const dapSoM = text.match(/(?:^|\n|\s)đáp\s*số\s*[:\-]\s*([^\n]+)/i);
  if (dapSoM) {
    if (!q.expected_answer) q.expected_answer = dapSoM[1].trim();
    text = (text.slice(0, dapSoM.index) + "\n" + text.slice(dapSoM.index + dapSoM[0].length)).trim();
  }

  // 2. Dòng đáp án riêng biệt (dùng ranh giới Unicode (?![\p{L}\d]) để 'Chọn câu...' KHÔNG khớp 'c')
  const ansFullLineRe = new RegExp(
    `(?:^|\\n)\\s*(?:[-*•>→⇒–—~=]+\\s*|\\[|\\()?\\s*(?:${ANS_KW_PART}\\s*[:\\-]?\\s*([A-Da-d])(?!\\s*(?:và|&|,|hoặc|hay)(?![\\p{L}\\d]))|${CHON_KW_PART}(?:\\s*[:\\-]\\s*([A-Da-d])|\\s+([A-D]))(?!\\s*(?:và|&|,|hoặc|hay)(?![\\p{L}\\d])))(?![\\p{L}\\d])[^\\n]*`,
    "mu"
  );
  m = text.match(ansFullLineRe);
  if (m) {
    const ans = m[1] || m[2] || m[3];
    if (ans) q.expected_answer = ans.toUpperCase();
    text = (text.slice(0, m.index) + "\n" + text.slice(m.index + m[0].length)).trim();
  }

  // 2b. Loại bỏ dòng footer (--- HẾT ---, ĐÁP ÁN:), số trang (Trang 1/2) và tiêu đề phần kế tiếp ở cuối block
  const cleanLines = [];
  for (const rawLn of text.split("\n")) {
    const ln = rawLn.trim();
    if (!ln) { cleanLines.push(""); continue; }
    if (/^(?:[-=_~*]{1,}\s*(?:hết(?:\s+(?:đề|phần|bài)(?:\s+\S+){0,2})?|end)\s*[-=_~*]+|hết\s*!?|(?:bảng\s*)?đáp\s*án\s*[:.]?|hướng\s*dẫn\s*chấm\s*[:.]?|cán\s*bộ\s*coi\s*thi\s+không\s+giải\s+thích.*)$/i.test(ln)) {
      break;
    }
    if (/^(?:(?:trang|page)\s*\d+(?:\s*\/\s*\d+|\s+of\s+\d+)?(?:\s*[-–—|]\s*(?:mã\s*đề(?:\s*thi)?|đề\s*số)\s*[:.]?\s*\S+.*)?|(?:mã\s*đề(?:\s*thi)?\s*[:.]?\s*[A-Za-z0-9\-]+|đề\s*chính\s*thức)\s*)$/i.test(ln)) {
      continue;
    }
    if (cleanLines.length > 0 && /^(?:phần\s+[IVX0-9]+|chương\s+[IVX0-9]+|[A-D]\.\s*(?:trắc\s*nghiệm|tự\s*luận|language\s+focus|reading|writing|listening|speaking|phonetics|vocabulary|grammar|use\s+of\s+english)\b|[IVX]+\.\s*(?:trắc\s*nghiệm|tự\s*luận|đọc\s*[- ]?hiểu|làm\s*văn|câu\s*(?:hỏi|trắc\s*nghiệm)|do\s+as\s+directed|language\s+focus|reading|writing|listening|speaking|phonetics|vocabulary|grammar)\b)/i.test(ln)) {
      break;
    }
    cleanLines.push(rawLn);
  }
  text = cleanLines.join("\n").trim();
  if (!text) return null;

  // Nếu là Tự luận (essay) hoặc Trả lời ngắn (short_answer): KHÔNG tách ý a), b), c) thành phương án trắc nghiệm!
  if (sectionKind === "essay" || sectionKind === "short_answer") {
    q.content = text.replace(Q_PREFIX_RE, "").trim();
    return cleanup(q);
  }

  // 3. Thử tách inline 1 dòng: A. xxx B. yyy C. zzz D. www
  const inline = splitInlineOptions(text);
  if (inline) {
    q.content = inline.content;
    q.opt_a = inline.a; q.opt_b = inline.b; q.opt_c = inline.c; q.opt_d = inline.d;
    if (inline._ans && !q.expected_answer) q.expected_answer = inline._ans;
    if (inline._exp && !q.explanation) q.explanation = inline._exp;
    return cleanup(q);
  }

  // 4. Các dòng phương án thông thường: chỉ bắt chữ HOA A/B/C/D cho trắc nghiệm, hoặc a/b/c/d khi không có A..D viết hoa mà có đủ 4 ý a..d hoặc section Đúng-Sai
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const allowLowerBySection = sectionKind === "true_false" || /(?:đúng\s*[-–/]\s*sai|đúng\s+hay\s+sai)/i.test(text);
  const hasUpperOptA = lines.some((l) => /^(?:[-*•+–—]\s*)?(?:[\(\[（]A[\)\]）]|\*\*A\.\*\*|<b>A\.?<\/b>|A[:\/\-]\s+|A[\.\)]\s*)/.test(l));
  const lowerSubCount = ["a", "b", "c", "d"].filter((ch) =>
    lines.some((l) => new RegExp(`^(?:[-*•+–—]\\s*)?(?:[\\(\\[（]${ch}[\\)\\]）]|${ch}[\\)\\.])\\s+`).test(l))
  ).length;
  const allowLowerOpts = !hasUpperOptA && (allowLowerBySection || lowerSubCount === 4);
  const optRe = (letter) => new RegExp(
    `^(?:[-*•+–—]\\s*)?(?:(?:[\\(\\[（]${letter}[\\)\\]）]|\\*\\*${letter}\\.\\*\\*|<b>${letter}\\.?<\\/b>|${letter}[\\.\\)])\\s*|${letter}[:\\/\\-]\\s+)(.+)`,
    allowLowerOpts ? "i" : ""
  );

  const FOOTER_STOP_RE = /^(?:[-=_~*]{1,}\s*(?:hết(?:\s+(?:đề|phần|bài)(?:\s+\S+){0,2})?|end)\s*[-=_~*]+|hết\s*!?|(?:bảng\s*)?đáp\s*án\s*[:.]?|hướng\s*dẫn\s*chấm\s*[:.]?|cán\s*bộ\s*coi\s*thi\s+không\s+giải\s+thích.*)$/i;
  const PAGE_NUM_RE = /^(?:(?:trang|page)\s*\d+(?:\s*\/\s*\d+|\s+of\s+\d+)?(?:\s*[-–—|]\s*(?:mã\s*đề(?:\s*thi)?|đề\s*số)\s*[:.]?\s*\S+.*)?|(?:mã\s*đề(?:\s*thi)?\s*[:.]?\s*[A-Za-z0-9\-]+|đề\s*chính\s*thức)\s*)$/i;
  const SECTION_HEAD_RE = /^(?:phần\s+[IVX0-9]+|chương\s+[IVX0-9]+|[A-D]\.\s*(?:trắc\s*nghiệm|tự\s*luận|language\s+focus|reading|writing|listening|speaking|phonetics|vocabulary|grammar|use\s+of\s+english)\b|[IVX]+\.\s*(?:trắc\s*nghiệm|tự\s*luận|đọc\s*[- ]?hiểu|làm\s*văn|câu\s*(?:hỏi|trắc\s*nghiệm)|do\s+as\s+directed|language\s+focus|reading|writing|listening|speaking|phonetics|vocabulary|grammar)\b|(?:mark\s+the\s+letter|read\s+the\s+following\s+(?:sign|notice|leaflet|flyer|letter|email|blog|text|passage|announcement|advertisement)|choose\s+the\s+(?:word|best|correct)|complete\s+the\s+(?:following|sentences?)|circle\s+the\s+letter)\b)/i;

  let currentOpt = null;
  let prevLn = "";
  const sawEmptyOpt = new Set();

  for (const ln of lines) {
    if (FOOTER_STOP_RE.test(ln)) break;
    if (PAGE_NUM_RE.test(ln)) continue;
    if (currentOpt && SECTION_HEAD_RE.test(ln)) break;
    // Bỏ qua dòng chỉ chứa nhãn phương án rỗng ("A. B.", "C. D.", "A.") khi hình ảnh/công thức bị lược,
    // nhưng không nuốt chữ "C)" rớt dòng từ ký hiệu độ C "(Đơn vị:\n0\nC)" trong bảng số liệu.
    if (/^(?:[-*•–—]\s*)?(?:[A-D][\.\):]\s*){1,4}$/.test(ln)) {
      const firstLet = ln.match(/([A-D])/)[1];
      const isBrokenCelsius = firstLet === "C" && /(?:^|\s|\()0$|°$|o$|đơn\s*vị\s*:?\s*0?$/i.test(prevLn);
      const validSeq = !isBrokenCelsius && (
        firstLet === "A"
        || (firstLet === "B" && Boolean(q.opt_a || sawEmptyOpt.has("A")))
        || (firstLet === "C" && Boolean(q.opt_a || q.opt_b || sawEmptyOpt.has("A") || sawEmptyOpt.has("B")))
        || (firstLet === "D" && Boolean(q.opt_a || q.opt_b || q.opt_c || sawEmptyOpt.has("A") || sawEmptyOpt.has("B") || sawEmptyOpt.has("C")))
      );
      if (validSeq) {
        for (const mChar of ln.matchAll(/([A-D])[\.\):]/g)) sawEmptyOpt.add(mChar[1]);
        const mLast = ln.match(/([A-D])[\.\):]\s*$/);
        if (mLast) currentOpt = `opt_${mLast[1].toLowerCase()}`;
        prevLn = ln;
        continue;
      }
    }

    const isLowerLn = /^[\(\[（\-*•+–—\s]*[a-d][\)\].]/.test(ln.trim());
    let mm = ln.match(optRe("A"));
    if (mm && !q.opt_a && (allowLowerOpts || !isLowerLn)) {
      const hasOptB = lines.some((l) => optRe("B").test(l));
      const isAllCapsHeadingA = !hasOptB && /^[A-ZÀ-ỸĐ0-9\s:.,\-()%\/]{4,}$/.test(mm[1].replace(/\(\s*[\d.,]+\s*(?:điểm|đ|points?|pts?)\s*\)/gi, "").trim()) && /[A-ZÀ-ỸĐ]{2,}/.test(mm[1]);
      if (!isAllCapsHeadingA) {
        q.opt_a = stripTrailingAnswer(mm[1], q); currentOpt = "opt_a"; prevLn = ln; continue;
      }
    }
    mm = ln.match(optRe("B"));
    if (mm && !q.opt_b && (q.opt_a || sawEmptyOpt.has("A")) && (allowLowerOpts || !isLowerLn)) { q.opt_b = stripTrailingAnswer(mm[1], q); currentOpt = "opt_b"; prevLn = ln; continue; }
    mm = ln.match(optRe("C"));
    // Không bắt nhầm "(C)" (đường tròn/đồ thị C) thành phương án C nếu chưa có A hoặc B
    if (mm && !q.opt_c && (q.opt_a || q.opt_b || sawEmptyOpt.has("A") || sawEmptyOpt.has("B")) && (allowLowerOpts || !isLowerLn)) { q.opt_c = stripTrailingAnswer(mm[1], q); currentOpt = "opt_c"; prevLn = ln; continue; }
    mm = ln.match(optRe("D"));
    if (mm && !q.opt_d && (q.opt_a || q.opt_b || q.opt_c || sawEmptyOpt.size > 0) && (allowLowerOpts || !isLowerLn)) { q.opt_d = stripTrailingAnswer(mm[1], q); currentOpt = "opt_d"; prevLn = ln; continue; }

    // Dòng đáp án chưa bắt được ở trên
    mm = ln.match(TRAILING_ANS_RE);
    if (mm) {
      const ans = mm[1] || mm[2] || mm[3];
      if (ans && !q.expected_answer) q.expected_answer = ans.toUpperCase();
      prevLn = ln;
      continue;
    }

    if (currentOpt) {
      // Dòng nối tiếp của phương án hiện tại
      q[currentOpt] += " " + stripTrailingAnswer(ln, q);
    } else {
      // Nội dung câu hỏi (chỉ bỏ tiền tố Câu N / Question N / N. / N.M ở dòng đầu tiên, giữ dấu âm '-' trước số và giữ nguyên xuống dòng)
      const cleanLn = q.content ? ln : ln.replace(Q_PREFIX_RE, "").trim();
      if (!q.content) q.content = cleanLn;
      else q.content += "\n" + cleanLn;
    }
    prevLn = ln;
  }

  // Nếu chỉ bắt nhầm 1 mục tiêu đề IN HOA dạng "A. HÌNH THỨC KIỂM TRA..." mà không có B/C/D -> trả lại vào content
  if (q.opt_a && !q.opt_b && !q.opt_c && !q.opt_d && /^[A-ZÀ-ỸĐ0-9\s:.,\-()%\/]{4,}$/.test(q.opt_a.split("\n")[0].replace(/\(\s*[\d.,]+\s*(?:điểm|đ|points?|pts?)\s*\)/gi, "").trim())) {
    q.content = (q.content ? q.content + "\n" : "") + "A. " + q.opt_a.trim();
    q.opt_a = "";
  }
  // Nếu A/B/C/D thực chất là các mục cấu trúc tài liệu (MỤC TIÊU, HÌNH THỨC, MA TRẬN, ĐỀ THI) hoặc ý tự luận (Chứng minh..., Bài 1 A./B.) -> trả lại content
  if (isStructuralSectionOptions([q.opt_a, q.opt_b, q.opt_c, q.opt_d], block)) {
    const restored = [
      q.opt_a ? `A. ${q.opt_a}` : "",
      q.opt_b ? `B. ${q.opt_b}` : "",
      q.opt_c ? `C. ${q.opt_c}` : "",
      q.opt_d ? `D. ${q.opt_d}` : "",
    ].filter(Boolean).join("\n");
    q.content = (q.content ? q.content + "\n" : "") + restored;
    q.opt_a = q.opt_b = q.opt_c = q.opt_d = "";
  }

  return cleanup(q);
}

function splitInlineOptions(text) {
  // Tìm vị trí A/B/C/D dạng "A. ", "(A)", hoặc dính sau dấu câu/chữ thường ("?A. ", ".B. ", "bằngA. ");
  // yêu cầu khoảng trắng sau ':' / '/' / '-' để không bắt nhầm A-B, B-C, C-D, A/B trong thân câu;
  // riêng chữ thường "a) " chỉ bắt đầu sau ranh giới tách từ (khoảng trắng/dấu câu), không bắt "(nghìn ha) 2807".
  const re = /(?:(?<=^|[\s?.!:;)\]\u00A0])([a-d])\)\s+|(?<=^|[\s?.!:;)\]\u00A0a-zà-ỹ0-9])(?:[\(（\[]([A-Da-d])[\)）\]]\s+|([A-D])[:\/\-][\s\u00A0]+|([A-D])[\.\)](?:[\s\u00A0]+|(?=[0-9\\$(\[{'"“‘′A-ZÀ-ỸĐ+\-−\u20D0-\u20FF√∫∑∆π∞∅|]|[a-zà-ỹ]{2,}|[a-z](?=[=<>≤≥≠∈·+\-−*\/^(:])))))/g;
  const marks = [];
  let mm;
  while ((mm = re.exec(text)) !== null) {
    const letter = (mm[1] || mm[2] || mm[3] || mm[4]).toUpperCase();
    const isLower = Boolean(mm[1]) || Boolean(mm[2] && mm[2] === mm[2].toLowerCase());
    const markerIdx = mm.index;
    // Bỏ qua chữ "C." / "C)" thuộc đơn vị nhiệt độ bị rớt dòng "367 \n0\nC." hoặc "(Đơn vị:\n0\nC)"
    const beforeMark = text.slice(Math.max(0, markerIdx - 24), markerIdx);
    if (letter === "C" && (/\d\s*[0°]\s*$/.test(beforeMark) || /(?:đơn\s*vị\s*:?|nhiệt\s*độ\s*:?|\()\s*\n?\s*[0°o]\s*\n?\s*$/i.test(beforeMark))) {
      continue;
    }
    // Bỏ qua "+C." / "-C." trong công thức tích phân ("e^x +C.")
    if (letter === "C" && /[+\-−]\s*$/.test(beforeMark)) {
      continue;
    }
    marks.push({ letter, isLower, index: markerIdx, len: mm[0].length });
  }
  // Fallback cho PDF LaTeX rơi dấu chấm ở ĐÚNG 1 nhãn phương án (vd "A(1;9).B.(...).C(...).D.(...)" hay "D\n−→AB" hay "By=1/2" hay "C9"):
  // chỉ bật khi trong block ĐÃ có tối thiểu 2 mốc chuẩn [A-D]. để không bắt nhầm chữ cái công thức hình học ABCD / Hóa học.
  const dottedLetters = new Set(marks.filter((m) => !m.isLower).map((m) => m.letter));
  if (dottedLetters.size >= 2 && dottedLetters.size < 4) {
    const firstAIdx = marks.find((m) => m.letter === "A")?.index ?? -1;
    const dotlessRe = /(?<=^|[.\n?!)\]:;])[ \t]*([A-D])(?=\(|−|\n|[0-9]|[A-Za-z]\s*=|e(?:\^|\s*\n?\s*)x)/g;
    let dm;
    while ((dm = dotlessRe.exec(text)) !== null) {
      const letUp = dm[1];
      if (dottedLetters.has(letUp)) continue;
      const letIdx = dm.index + dm[0].length - 1;
      if (letUp !== "A" && firstAIdx >= 0 && letIdx <= firstAIdx) continue;
      const prevTxt = text.slice(Math.max(0, letIdx - 6), letIdx);
      if (/[+\-−]/.test(prevTxt.slice(-1))) continue;
      const afterSlice = text.slice(letIdx + 1, letIdx + 5);
      if (/^\s*′|^\n[A-D](?:\n|$)/.test(afterSlice)) continue;
      if (!marks.some((m) => Math.abs(m.index - letIdx) <= 1)) {
        marks.push({ letter: letUp, isLower: false, index: letIdx, len: 1 });
      }
    }
    marks.sort((x, y) => x.index - y.index);
  }
  // Tìm chuỗi tuần tự A -> B -> C -> (D), ưu tiên nhóm A..D hợp lệ CUỐI CÙNG để bỏ qua mốc giả (vd "vuông tại A.") nằm trong thân câu.
  const pickNext = (letter, afterIdx, isLower) => {
    const cands = marks.filter((m) => m.letter === letter && m.isLower === isLower && m.index > afterIdx);
    for (let k = 0; k < cands.length; k++) {
      const m = cands[k];
      // Bỏ qua nếu ngay sau marker này là 1 marker khác (tức đoạn text giữa 2 marker rỗng, vd "527 0 C. C. 327 0 C")
      const nextAny = marks.find((x) => x.index > m.index && x.isLower === isLower);
      if (nextAny && text.slice(m.index + m.len, nextAny.index).trim() === "") continue;
      return m;
    }
    return cands[0] || null;
  };
  const buildGroup = (mA) => {
    const mB = pickNext("B", mA.index, mA.isLower);
    if (!mB) return null;
    let slice = [mA, mB];
    let isColumnMajor = false;
    const mC = pickNext("C", mB.index, mA.isLower);
    if (mC) {
      slice.push(mC);
      const mD = pickNext("D", mC.index, mA.isLower);
      if (mD) slice.push(mD);
    } else {
      // Phương án xếp 2 cột theo chiều dọc (dòng 1: A. ... C. ... / dòng 2: B. ... D. ...)
      const mCBeforeB = marks.find((m) => m.letter === "C" && m.isLower === mA.isLower && m.index > mA.index && m.index < mB.index);
      const mDAfterB = pickNext("D", mB.index, mA.isLower);
      if (mCBeforeB && mDAfterB) {
        slice = [mA, mCBeforeB, mB, mDAfterB];
        isColumnMajor = true;
      }
    }
    const letters = slice.map((x) => x.letter).join("");
    // Nếu dùng chữ thường a) b) c) mà không có d) -> đây là các ý tự luận (a, b, c), không tách thành A/B/C thiếu D
    if (mA.isLower && letters !== "ABCD") return null;
    if (letters.length < 3 || (!"ABCD".startsWith(letters) && !isColumnMajor)) return null;
    const parts = slice.map((mk, i) => {
      const start = mk.index + mk.len;
      const end = i < slice.length - 1 ? slice[i + 1].index : text.length;
      return text.slice(start, end).trim();
    });
    if (parts.some((p) => !p)) return null;
    return { slice, parts, isColumnMajor, count: slice.length };
  };
  const allAs = marks.filter((x) => x.letter === "A");
  let chosen = null;
  for (let ai = allAs.length - 1; ai >= 0; ai--) {
    const g = buildGroup(allAs[ai]);
    if (!g) continue;
    if (g.count === 4) { chosen = g; break; }
    if (!chosen) chosen = g;
  }
  if (!chosen) return null;
  const { slice, parts, isColumnMajor } = chosen;
  const content = text.slice(0, slice[0].index).replace(Q_PREFIX_RE, "").trim();
  // Tách đáp án đứng riêng 1 dòng (vd bảng Word: "...\nB\nGiải thích...") và lời giải đi sau phương án cuối
  const q = { expected_answer: "", explanation: "" };
  const lastIdx = parts.length - 1;
  // Loại bỏ chỉ dẫn mục mới của đề Tiếng Anh dính ngay sau phương án D (vd "D. eat\nMark the letter A...")
  parts[lastIdx] = parts[lastIdx]
    .replace(/\n+\s*(?:mark\s+the\s+letter|read\s+the\s+following\s+(?:sign|notice|leaflet|flyer|letter|email|blog|text|passage|announcement|advertisement)|choose\s+the\s+(?:word|best|correct)|complete\s+the\s+(?:following|sentences?)|circle\s+the\s+letter)\b[\s\S]*$/i, "")
    .trim();
  const ansStandalone = parts.length === 4
    ? parts[lastIdx].match(/\n+\s*([A-D])\s*(?:\n+(?!(?:[A-D]\s*(?:\n|$)|′|[−+\-*/=<>→]))([\s\S]*))?$/)
    : null;
  if (ansStandalone) {
    q.expected_answer = ansStandalone[1].toUpperCase();
    if (ansStandalone[2]) q.explanation = ansStandalone[2].trim();
    parts[lastIdx] = parts[lastIdx].slice(0, ansStandalone.index).trim();
  } else {
    parts[lastIdx] = stripTrailingAnswer(parts[lastIdx], q);
  }
  const mapped = isColumnMajor
    ? { a: parts[0], b: parts[2], c: parts[1], d: parts[3] }
    : { a: parts[0] || "", b: parts[1] || "", c: parts[2] || "", d: parts[3] || "" };
  if (isStructuralSectionOptions([mapped.a, mapped.b, mapped.c, mapped.d])) return null;
  return { content, ...mapped, _ans: q.expected_answer, _exp: q.explanation };
}

function reflowPdfLines(text) {
  const rawLines = String(text || "")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim());
  const out = [];
  let inDashGroup = false;

  for (let i = 0; i < rawLines.length; i++) {
    let cur = rawLines[i];
    if (!cur) {
      if (out.length && out[out.length - 1] !== "") out.push("");
      inDashGroup = false;
      continue;
    }

    const isBulletDash = /^[-–—•+]\s+/.test(cur);
    const isBulletSub = /^o\s+/.test(cur);
    const isNumbered = /^\d+\s*[.)]\s+/.test(cur);
    const isAllCapsHeading = /^[A-ZÀ-Ỹ0-9\s:\/.,–\-()]{4,}$/.test(cur) && /[A-ZÀ-Ỹ]{2,}/.test(cur);

    if (isBulletDash) inDashGroup = true;
    else if (isNumbered || isAllCapsHeading) inDashGroup = false;

    if (out.length > 0 && out[out.length - 1] !== "" && !isBulletDash && !isBulletSub && !isNumbered) {
      const prev = out[out.length - 1];
      // 1. Ngắt ngay sau dấu mở ngoặc / mở ngoặc kép: “\nĐẠI HỌC” -> “ĐẠI HỌC”
      if (/[“"(\[]$/.test(prev)) {
        out[out.length - 1] = prev + cur;
        continue;
      }
      // 2. Vỡ giữa âm tiết tiếng Việt do pdf-parse: "Phầ" + "n nội dung", "N" + "guyễn"
      // Chỉ ghép coda tiếng Việt (c, ch, m, n, ng, nh, p, t) hoặc chữ cái đầu đơn tạo thành âm đầu tiếng Việt hợp lệ
      // (tránh ghép nhầm ký hiệu hình học/biến ở cuối dòng như "vuông tại A\nbiết" -> "Abiết").
      const brokenVowel = /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]$/i.test(prev)
        && /^(?:c|ch|m|n|ng|nh|p|t)(?:\s|$|[.,;:!?])/i.test(cur);
      const isBrokenInitial = (() => {
        const lm = prev.match(/(?:^|\s)([BCDĐGHKLMNPQRSTVX])$/);
        if (!lm) return false;
        if (/(?<![\p{L}\d])(?:điểm|đỉnh|góc|cạnh|tia|đường|tập|nhóm|hệ|cột|bảng|hình|chất|nguyên\s*tố|vitamin|tại|qua|từ|đến|tới|với|của|bằng|là|có|cho|gọi|đặt|lấy|xét|và|hoặc|hay|tâm|cực|đầu|mặt|trục|vật|xe|bạn|lớp|mẫu|bình|mạch|nguồn|biểu\s*thức|hàm|đa\s*thức|phản\s*ứng|dung\s*dịch|kim\s*loại|hợp\s*chất)\s+[A-ZĐ]$/iu.test(prev)) {
          return false;
        }
        const L = lm[1];
        const VN_VOWEL_ACC = "[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵ]";
        // Phần còn lại bắt đầu bằng vần nguyên âm tiếng Việt (vd H+oàng, D+ương, V+ũ, Đ+ặng, B+ùi, L+ê)
        if (new RegExp(`^[aeiouy]?${VN_VOWEL_ACC}`, "i").test(cur)) return true;
        // Chỉ ghép cụm phụ âm đầu tiếng Việt hợp lệ (Ng/Ngh/Nh, Tr/Th, Ph, Ch, Kh, Gh/Gi, Qu), không ghép từ h-độc lập phổ biến
        const STANDALONE_H = /^(?:hay|hoặc|hãy|hơn|hết|hình|hàm|hệ|hai|hỏi|học|hợp|hiện|hiệu|hướng|hàng|hoạt|hóa|hoá)(?![\p{L}])/iu;
        if (L === "N" && /^(?:gh?|h)[a-zà-ỹ]/i.test(cur) && !STANDALONE_H.test(cur)) {
          return new RegExp(`^(?:gh?|h)[aeiouy]?${VN_VOWEL_ACC}|^(?:guyễn|gô)`, "i").test(cur);
        }
        if (L === "T" && /^[rh][a-zà-ỹ]/i.test(cur) && !STANDALONE_H.test(cur)) {
          return new RegExp(`^[rh][aeiouy]?${VN_VOWEL_ACC}`, "i").test(cur);
        }
        if ((L === "P" || L === "C" || L === "K") && /^h[a-zà-ỹ]/i.test(cur) && !STANDALONE_H.test(cur)) {
          return new RegExp(`^h[aeiouy]?${VN_VOWEL_ACC}`, "i").test(cur);
        }
        if (L === "G" && /^[hi][a-zà-ỹ]/i.test(cur) && !STANDALONE_H.test(cur)) {
          return new RegExp(`^[hi][aeiouy]?${VN_VOWEL_ACC}`, "i").test(cur);
        }
        if (L === "Q" && /^u[a-zà-ỹ]/i.test(cur)) {
          return new RegExp(`^u[aeiouy]?${VN_VOWEL_ACC}`, "i").test(cur);
        }
        return false;
      })();
      if (brokenVowel || isBrokenInitial) {
        out[out.length - 1] = prev + cur;
        continue;
      }
      // 3. Ngắt dòng mềm giữa câu (dòng trước chưa kết thúc câu, dòng sau bắt đầu chữ thường hoặc số đơn vị như "11;", "0pt.")
      const prevIncomplete = !/[.:;?!…\]\)]$/.test(prev) && !/^[A-ZÀ-Ỹ0-9\s:\/.,–\-()]{4,}$/.test(prev);
      const curContinues = /^[a-zà-ỹ]/.test(cur) || /^\d+\s*(?:;|pt|cm|mm|px|%|\.)/i.test(cur);
      if (prevIncomplete && curContinues && !isAllCapsHeading) {
        out[out.length - 1] = prev + " " + cur;
        continue;
      }
    }

    if (isBulletSub && inDashGroup) {
      cur = "  " + cur;
    }
    out.push(cur);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Phân loại dạng thức câu hỏi theo CV 7991/BGDĐT-GDTrH:
 * mcq (nhiều lựa chọn) | true_false (đúng-sai 4 ý) | short_answer (trả lời ngắn) | essay (tự luận).
 */
export function detectQuestionKind(q = {}) {
  const content = String(q.content || "");
  const opts = [q.opt_a, q.opt_b, q.opt_c, q.opt_d].filter((o) => String(o ?? "").trim() !== "");
  const hasMcqSelectCue = /(?<![\p{L}])(?:chọn(?!\s+đúng\s*(?:hoặc|hay|[-–/])\s*sai)|đáp\s*án|phương\s*án)(?![\p{L}])/iu.test(content);
  if (opts.length >= 2) {
    if (
      /(?:ý\s*a\s*\)\s*,?\s*b\s*\)\s*,?\s*c\s*\)\s*,?\s*d\s*\)|đúng\s*[-–/]\s*sai|đúng\s+hoặc\s+sai|xác\s+định\s+tính\s+đúng\s*(?:[-–/]|hoặc|hay)?\s*sai)/iu.test(content)
      && !hasMcqSelectCue
    ) {
      return "true_false";
    }
    return "mcq";
  }
  if (/(?:ý\s*a\s*\)\s*,?\s*b\s*\)\s*,?\s*c\s*\)\s*,?\s*d\s*\)|đúng\s*[-–/]\s*sai|đúng\s+(?:hay|hoặc)\s+sai|xác\s+định\s+tính\s+đúng\s*(?:[-–/]|hoặc|hay)?\s*sai)/iu.test(content)) {
    return "true_false";
  }
  if (/(?:trả\s+lời\s+ngắn|điền\s+(?:số|từ|vào\s+chỗ\s+trống)|kết\s+quả\s+là|___+)/i.test(content)) {
    return "short_answer";
  }
  return "essay";
}

function cleanup(q) {
  if (!q.expected_answer && q._ans) q.expected_answer = q._ans;
  delete q._ans;
  q.content = reflowPdfLines(q.content || "");
  for (const k of ["opt_a", "opt_b", "opt_c", "opt_d", "explanation"]) {
    q[k] = (q[k] || "").replace(/\s+/g, " ").trim();
  }
  if (!q.question_kind) q.question_kind = detectQuestionKind(q);
  return q;
}

import { syllabusFor } from "../knowledge/syllabus.js";

// Rules lõi chung + theo nhóm môn (không tốn token). Nhóm H chỉ gợi ý.
// Từ ngữ MƠ HỒ — tách 2 mức vì mức độ báo oàn khác nhau rất xa.
// Nguyên nhân tách: regex cũ gộp "có thể" vào danh sách chặn nhưng "có thể dẫn đến
// hiện tượng nhật thực" là cách diễn đạt khoa học HOÀN TOÀN HỢP LỆ -> báo oàn hàng loạt.
// STRICT: phương án "tất cả đều đúng" / "tất cả các phương án đều đúng" — lỗi thật, phải chặn (review);
// KHÔNG chặn các lượng từ danh từ bình thường ("tất cả các tuyến đường", "tất cả các chất").
const VAGUE_STRICT = [
  /tất cả\s+đều(?:\s+(?:đúng|sai|hợp\s*lệ))?(?![\p{L}\d])/iu,
  /tất cả\s+(?:các\s+)?(?:phương\s*án|đáp\s*án|lựa\s*chọn)(?:\s+trên)?(?:\s+đều(?:\s+(?:đúng|sai))?)?(?![\p{L}\d])/iu,
];
// SOFT: dùng cách nói phép nhuần — chỉ nhắc ở mức gợi ý (hint), không chặn GV.
// KHÔNG dùng \b ở cuối pattern: \b dựa trên [A-Za-z0-9_] nên "thể" (có dấu) không tạo
// được word boundary với dấu cách -> pattern không bao giờ khớp.
const VAGUE_SOFT = [/có thể/i, /một số/i, /hầu hết/i];
// Phủ định kép: chỉ nhận khi 2 từ phủ định CÁCH NHAU TỐI ĐA 2 TỪ;
// tránh bắt danh từ ghép hợp lệ như "không khí", "không gian", "chân không", "không trung" ở CẢ hai vế.
const DOUBLE_NEG = [/(?<![\p{L}])(?<!chân\s+)(?:chưa|không(?!\s*(?:khí|gian|trung|lưu|ảnh|tải)(?![\p{L}])))\s+(?:[^\s0-9?!.,;:()]{1,20}\s+){0,2}(?:chưa|không(?!\s*(?:khí|gian|trung|lưu|ảnh|tải)(?![\p{L}])))(?![\p{L}])/iu];
const MISSING_MEDIA = [
  /hình (vẽ|dưới|trên|bên)/i,
  /(?:đồ\s*thị\s*(?:hình\s*)?(?:bên|dưới|trên|sau|kèm\s*theo)|(?:dựa\s*vào|từ|quan\s*sát|cho)\s+đồ\s*thị(?:\s+(?:nêu|trên|dưới|sau|bên|biểu\s*diễn))?)(?!\s*(?:của\s+)?hàm\s*số)/i,
  /bảng số liệu/i, /đoạn trích/i, /hình vẽ kèm theo/i, /như hình/i,
];
const MISSING_CTX_H = [/năm nào/i, /năm\s+\d{3,4}(?!\d)/i, /thế\s*k[ỉỷ](?![\p{L}])/iu, /thời (gian|kì|kỳ)/i, /ở đâu/i, /tác giả/i, /nguồn/i];
const EN_TENSE = [/\b(is|are|was|were|has|have|had)\b/i];

function norm(s = "") {
  return String(s).toLowerCase().replace(/đ/g, "d").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}
function cosineTokens(a, b) {
  const ta = norm(a).split(" ").filter(Boolean), tb = norm(b).split(" ").filter(Boolean);
  if (!ta.length || !tb.length) return 0;
  const fa = Object.create(null), fb = Object.create(null);
  for (const w of ta) fa[w] = (fa[w] || 0) + 1;
  for (const w of tb) fb[w] = (fb[w] || 0) + 1;
  let dot = 0;
  for (const w in fa) if (fb[w]) dot += fa[w] * fb[w];
  const na = Math.sqrt(Object.values(fa).reduce((s, x) => s + x * x, 0));
  const nb = Math.sqrt(Object.values(fb).reduce((s, x) => s + x * x, 0));
  return na && nb ? dot / (na * nb) : 0;
}

// Từ khóa nháp / dummy / thử nghiệm
// - test/sample/demo chỉ bắt khi câu ngắn (<80 ký tự) để không bắt nhầm "Turing test", "sample size" trong đề thật
// - abcd chỉ bắt chữ thường khi câu ngắn để không bắt nhầm hình vuông ABCD / 4 ý a,b,c,d
const DUMMY_KEYWORDS_STRICT = /\b(?:testing|asdf|qwerty|dummy|placeholder)\b/i;
const DUMMY_KEYWORDS_SHORT = /\b(?:test|sample|demo)\b/i;
const DUMMY_KEYWORDS_CS = /\babcd\b/;

// Phương án dummy phổ biến (lặp âm, placeholder vô nghĩa như HI, HA, HO, HU, aaa, bbb)
const DUMMY_OPTS_PATTERN = /^(hi|ha|ho|hu|bla|xxx|aaa|bbb|ccc|ddd|test|abcd)$/i;

// Dấu hỏi đặt ở đầu câu
const QUESTION_MARK_LEADING = /^\s*[\?？]/;

// Từ nghi vấn đặc trưng tiếng Việt:
// - dùng ranh giới từ để không bắt nhầm "hai" -> "ai"
// - không bắt "AI" viết hoa (Trí tuệ nhân tạo AI) là từ nghi vấn "ai"
const INTERROGATIVE_PHRASE = /(?:^|[^a-zA-Zà-ỹÀ-ỸđĐ])(là gì|ở đâu|khi nào|bao nhiêu|tại sao|vì sao|thế nào|như thế nào|phải không|mấy|nào)(?=$|[^a-zA-Zà-ỹÀ-ỸđĐ])/i;
const NEGATIVE_ANY_NAO = /(?:không|chưa|chẳng|chả|bất\s*k[ìỳ])[^\n,.?!;:]{1,35}\bnào\s*\.(?:\s|$)/i;
// Loại trừ "ai" dùng làm đại từ phiếm chỉ ("không cần ai nhắc nhở", "bất kì ai", "hơn ai hết", "dù bạn là ai thì...")
const INTERROGATIVE_WHO = /(?:^|[^a-zA-Zà-ỹÀ-ỸđĐ])(?<!(?:cần|có|chẳng|không|nhờ|giúp|với|cho|mọi|một|hơn|bất\s*k[ìỳ])\s+)(?:ai|Ai)(?=$|[^a-zA-Zà-ỹÀ-ỸđĐ])(?!\s+(?:cũng|nấy|đó|nào|làm|nhắc|biết|muốn|phải|cần|đều|thì|hết))/;
const INTERROGATIVE_WORDS = {
  test: (s) => {
    if (INTERROGATIVE_WHO.test(s)) return true;
    // Loại bỏ đại từ phiếm chỉ "nào đó", "nào đây", "nào cũng", "nào nấy" trước khi bắt từ nghi vấn "nào"
    const cleaned = String(s || "").replace(/(?:^|[^a-zA-Zà-ỹÀ-ỸđĐ])(?:nào\s+(?:đó|đây|cũng|nấy))(?=$|[^a-zA-Zà-ỹÀ-ỸđĐ])/gi, " ");
    const m = cleaned.match(INTERROGATIVE_PHRASE);
    if (!m) return false;
    if (m[1].toLowerCase() === "nào" && NEGATIVE_ANY_NAO.test(cleaned) && !/(?:^|[^a-zA-Zà-ỹÀ-ỸđĐ])(là gì|ở đâu|khi nào|bao nhiêu|tại sao|vì sao|thế nào|như thế nào|phải không|mấy)(?=$|[^a-zA-Zà-ỹÀ-ỸđĐ])/i.test(cleaned)) {
      return false;
    }
    return true;
  },
};

export function shannonEntropy(str = "") {
  const s = String(str || "").replace(/\s+/g, "").toLowerCase();
  if (!s.length) return 0;
  const freq = {};
  for (const c of s) freq[c] = (freq[c] || 0) + 1;
  let ent = 0;
  for (const c in freq) {
    const p = freq[c] / s.length;
    ent -= p * Math.log2(p);
  }
  return ent;
}

export function dupSimilarity(a, b) { return cosineTokens(a, b); }

export const CATEGORY_TITLES = {
  noi_dung_chua_du: "Nội dung chưa đủ để đánh giá",
  khong_phai_cau_hoi: "Không phải câu hỏi đề thi",
  thieu_thanh_phan: "Thiếu phương án A/B/C/D",
  thieu_dap_an: "Chưa nhập đáp án dự kiến",
  khong_kem_dap_an: "Đề không kèm đáp án",
  dau_hoi_sai_vi_tri: "Dấu hỏi sai vị trí cú pháp",
  thieu_dau_hoi: "Thiếu dấu hỏi cuối câu nghi vấn",
  cau_chu: "Chưa có dấu hỏi hoặc yêu cầu rõ ràng",
  cau_qua_ngan: "Nghi vấn văn bản nháp chưa hoàn chỉnh",
  tu_khoa_test: "Chứa từ khóa nháp / thử nghiệm",
  entropy_thap: "Nội dung lặp ký tự hoặc văn bản vô nghĩa",
  phuong_an_dummy: "Phương án có dấu hiệu gõ thử / placeholder",
  phuong_an_qua_ngan: "Phương án quá ngắn / chưa hoàn thiện",
  phu_dinh_kep: "Nghi vấn phủ định kép gây khó hiểu",
  mo_ho: "Từ ngữ có thể gây mơ hồ",
  mo_ho_soft: "Diễn đạt chưa dứt khoát (nên cân nhắc)",
  thieu_du_kien: "Thiếu hình ảnh hoặc dữ kiện kèm theo",
  cau_dai: "Câu hỏi dài bất thường",
  lech_do_dai: "Độ dài các phương án chênh lệch bất thường",
  thieu_don_vi: "Thiếu đơn vị đo lường trong bài toán",
  trung_lap: "Nghi ngờ trùng lặp nội dung đề",
  en_article: "Lặp mạo từ tiếng Anh",
  en_agreement: "Nghi vấn hòa hợp chủ-vị tiếng Anh",
  thieu_ngu_canh: "Gợi ý bổ sung ngữ cảnh thời gian / địa điểm",
  thuat_ngu_khong_chuan_sgk: "Định nghĩa không khớp với SGK",
  dap_an_khong_chuan_sgk: "Đáp án không khớp định nghĩa SGK",
  dap_an_sai: "Máy tính lại khác đáp án GV",
  goi_y_dap_an: "Gợi ý đáp án từ máy tính",
  solver_khong_khop: "Kết quả tính không khớp các phương án",
  ai_ambiguous: "Câu hỏi có thể mơ hồ (AI góp ý)",
  ai_multiple_true: "Nghi vấn nhiều đáp án đúng (AI góp ý)",
  ai_no_true: "Nghi vấn không có đáp án đúng (AI góp ý)",
  ai_typo: "Nghi ngờ lỗi chính tả / thuật ngữ (AI góp ý)",
  ai_factual: "Nghi vấn kiến thức thực tế (AI góp ý)",
  ai_cross_mismatch: "2 AI cùng chỉ ra đáp án khác đáp án GV",
  ai_cross_disagree: "2 AI cho kết quả khác nhau — cần GV xem lại",
  ai_cross_partial: "1 AI giải khác đáp án GV — cần đối chiếu thêm",
  ai_cross_suggest: "Gợi ý đáp án từ đối chiếu 2 AI",
  ai_cross_model_error: "Lỗi kết nối mô hình AI khi đối chiếu chéo",
  ai_cross_needs_review: "Đối chiếu 2 AI chưa đủ chắc chắn — cần GV xem lại",
  ai_cross_essay_ok: "2 AI đã xác nhận câu tự luận hợp lệ",
  ai_solution_mismatch: "Lời giải độc lập khác đáp án dự kiến",
  ai_solution_needs_review: "Lời giải độc lập cần giáo viên xem lại",
  ai_solution_suggest: "Gợi ý đáp án từ lời giải độc lập",
  ai_missing_data: "Nghi vấn câu hỏi thiếu dữ kiện (AI góp ý)",
  ai_multi_valid: "Nghi vấn có nhiều đáp án hợp lệ (AI góp ý)",
  ai_mismatch_options: "Kết quả giải không khớp các phương án (AI góp ý)",
  ai_wrong_key: "Nghi vấn đáp án dự kiến chưa đúng (AI góp ý)",
  ai_out_of_scope: "Nghi vấn nội dung ngoài phạm vi chương trình (AI góp ý)",
  ai_contradiction: "Nghi vấn dữ kiện mâu thuẫn trong đề (AI góp ý)",
  ngoai_pham_vi_sgk: "Nội dung nằm ngoài chương trình môn học",
  mat_cong_thuc_hoac_anh: "Công thức hoặc hình ảnh bị khuyết khi đọc tệp",
  on: "Đạt chuẩn",
  ok: "Đạt chuẩn",
};

export function runRules(q, check = {}, siblings = []) {
  const out = [];
  const push = (severity, category, evidence, fix_suggestion, verification_method = "rule", confidence = "cao", customTitle = null) =>
    out.push({
      severity,
      category,
      title: customTitle || CATEGORY_TITLES[category] || "Vấn đề cần kiểm tra",
      evidence,
      fix_suggestion,
      verification_method,
      confidence,
      expected_answer: q.expected_answer,
      suggested_answer: "",
    });

  // Chỉ kiểm tra thiếu A-D khi xác định là trắc nghiệm.
  // Nếu đề ở dạng "mixed" (hỗn hợp) hoặc "auto", tự nhận diện theo từng câu hỏi.
  const fmt = check.question_format ?? "choice";
  const isEnglish = /tiếng anh|tieng anh|english/i.test(check.subject || "");
  const content = String(q.content || "").normalize("NFC");
  const trimmed = content.trim();
  const optCount = [q.opt_a, q.opt_b, q.opt_c, q.opt_d].filter((o) => String(o ?? "").normalize("NFC").trim() !== "").length;
  const isChoice = fmt === "essay"
    ? false
    : (fmt === "mixed" || fmt === "auto"
      ? (optCount > 0 || /\b(chọn đáp án|khoanh tròn|phương án nào|câu nào sau đây)\b/i.test(content))
      : true);

  // Bảng danh sách nhân sự / phân công coi thi / văn bản hành chính bị parser tách nhầm theo STT
  const isAdminRoster = optCount === 0 && !q.expected_answer && (
    /(số\s*tt|stt)\s+họ\s*(và\s*)?tên/i.test(content)
    || (/họ\s*(và\s*)?tên/i.test(content) && /chức\s*vụ|ghi\s*chú|điện\s*thoại|sđt/i.test(content))
    || (/(phó\s*trưởng|trưởng\s*điểm\s*thi|thư\s*ký\s*điểm\s*thi|cán\s*bộ\s*giám\s*sát|giám\s*thị|coi\s*thi)/i.test(content) && /\b0\d{7,10}\b/.test(content))
  );
  if (isAdminRoster) {
    push("warning", "khong_phai_cau_hoi",
      "Nội dung này là dòng danh sách / bảng phân công hành chính, không phải câu hỏi đề thi.",
      "Bỏ qua mục này hoặc xóa khỏi danh sách câu hỏi trước khi kiểm tra.",
      "rule", "cao", "Không phải câu hỏi đề thi");
    return out;
  }

  // Nội dung chưa đủ để đánh giá: không phương án + không đáp án + thiếu dấu hiệu câu hỏi
  // (không "?", không từ nghi vấn, không phép tính — nên "2+2=?" vẫn qua, "ashasjdad" dính).
  // Khi dính rule này thì CHỈ trả 1 finding duy nhất với mức warning/info, không kết luận đáp án sai.
  const hasFillBlankPrompt = /(?:_{3,}|\.{4,}|…)/.test(content) && trimmed.replace(/[._…\s]/g, "").length >= 10;
  const enNorm = trimmed.replace(/[’‘`]/g, "'").replace(/[()[\]]/g, " ");
  const enWords = enNorm.match(/\b[A-Za-z]+(?:'[A-Za-z]+)?\b/g) || [];
  const hasEnglishVerbBracket = isEnglish && /\(\s*(?:not\s+)?[a-z]{2,}(?:\s+[a-z]{2,})?\s*\)/.test(trimmed);
  const hasEnglishSentence = isEnglish && (
    /\b(?:choose|complete|rewrite|mark|read|fill|circle|find|correct|combine|arrange|put|use|give|make|write|decide|select|match|identify)\b/i.test(content)
    || (trimmed.length >= 15 && enWords.length >= 4)
    || hasEnglishVerbBracket
  );
  const hasQuestionSignal = /[?？]/.test(content)
    || INTERROGATIVE_WORDS.test(content)
    || /\d\s*[+\-*/=^%√]\s*\d/.test(content)
    || /[+=^√]/.test(content)
    || hasFillBlankPrompt
    || hasEnglishSentence
    || /(chọn|điền|tính|tìm|nào sau đây|đúng|sai|hãy|viết|trình bày|giải thích|chứng minh|giải|phân biệt|nêu|mô tả|so sánh|phân tích|vẽ|lập|xác định|cho biết|kể|tóm tắt|liệt kê|làm rõ|chỉ ra|nhận xét|đánh giá|chứng tỏ|rút gọn|thực\s*hành|cập\s*nhật|sao\s*lưu|hoàn\s*thiện|sắp\s*xếp|ghép\s*nối)/i.test(content)
    || /(?:^|\b(?:hãy|em\s*hãy)\s+)nối\b|\bnối\s+(?:nội\s*dung|cột|hai\s*cột|các\s*(?:cột|ý|câu|hình|từ|thông\s*tin)|ý|mỗi)\b/i.test(content);
  if (optCount === 0 && !q.expected_answer && !hasQuestionSignal) {
    push("warning", "noi_dung_chua_du",
      "Nội dung chưa đủ để đánh giá (câu quá ngắn/vô nghĩa, chưa thấy phương án hay đáp án).",
      "Bổ sung đề bài đầy đủ; nếu là trắc nghiệm thì thêm các phương án A/B/C/D; nếu đã có đáp án thì nhập đáp án.",
      "rule", "vừa", "Nội dung chưa đủ để đánh giá");
    return out;
  }

  const qKind = q.question_kind || "";
  const isNonMcqKind = qKind === "essay" || qKind === "short_answer" || qKind === "true_false";
  const hasMcqKey = /^[A-D]$/i.test(String(q.expected_answer || "").trim());
  // Chỉ báo thiếu A/B/C/D khi câu thực sự là trắc nghiệm 4 lựa chọn (đã có 1..3 PA hoặc có đáp án A-D),
  // tránh báo oan cho câu tự luận / trả lời ngắn / Đúng-Sai hoặc đề không kèm A-D.
  if (isChoice && !isNonMcqKind && (optCount > 0 || hasMcqKey) && (!q.opt_a || !q.opt_b || !q.opt_c || !q.opt_d))
    push("blocker", "thieu_thanh_phan", "Thiếu một hoặc nhiều phương án A/B/C/D.", "Bổ sung đủ 4 phương án trước khi kiểm tiếp.");
  // Đề không kèm đáp án (check.has_answer === 0) hoặc câu tự luận / Đúng-Sai: không báo thiếu đáp án A/B/C/D
  const wantAnswer = check.has_answer == null || Number(check.has_answer) !== 0;
  if (!q.expected_answer) {
    if (wantAnswer && isChoice && !isNonMcqKind)
      push("review", "thieu_dap_an", "Chưa nhập đáp án dự kiến nên không đối chiếu được.", "Nhập đáp án A/B/C/D dự kiến.", "rule", "vừa");
    else
      push("info", "khong_kem_dap_an", (isChoice && !isNonMcqKind) ? "Đề không kèm đáp án (chế độ chỉ soi cấu trúc & gợi ý đáp án)." : "Câu tự luận không bắt buộc đáp án A/B/C/D.", "", "rule", "thấp");
  }
  // 1. Kiểm tra cú pháp dấu hỏi '?'
  // Nhận diện câu dẫn lửng / khuyết chuẩn trắc nghiệm (kết thúc bằng ':', '...', '…', '___', hoặc từ nối câu dẫn 'là', 'bằng'...)
  const stemNoScore = content.replace(/(?:\s*[\(\[]\s*\d+(?:[.,]\d+)?\s*(?:đ|điểm|diem|pts?|marks?)?\s*[\)\]])+\s*$/i, "").trimEnd();
  const isIncompleteStem = /[:：…]\s*$/.test(stemNoScore)
    || /\.{3,}\s*$/.test(stemNoScore)
    || /(___|_{3,})/.test(content)
    || (isChoice && /(?:^|\s)(?:là|bằng|gồm|thuộc|nằm|của|với|khi|để|luôn|sẽ|sau đây|dưới đây)\s*$/i.test(stemNoScore));
  const ESSAY_ACTION_VERBS = /(chọn|điền|tính|tìm|nào sau đây|đúng|sai|hãy|viết|trình bày|giải thích|chứng minh|phân tích|nêu|so sánh|kể|lập|vẽ|thiết kế|mô tả|đánh giá|nhận xét|làm rõ|chỉ ra|xác định|tạo|xây dựng|chuyển|đổi|rút gọn|giải|cho biết|trả lời|tóm tắt|liệt kê|khai báo|cài đặt|thực\s*hành|cập\s*nhật|sao\s*lưu|hoàn\s*thiện|sắp\s*xếp|ghép\s*nối|(?:^|\b(?:hãy|em\s*hãy)\s+)nối\b|\bnối\s+(?:nội\s*dung|cột|hai\s*cột|các\s*(?:cột|ý|câu|hình|từ|thông\s*tin)|ý|mỗi)\b)/i;
  const EN_ACTION_VERBS = /\b(?:choose|complete|rewrite|mark|read|fill|circle|find|correct|combine|arrange|put|use|give|make|write|select|match|identify|answer|explain|describe)\b/i;
  const isIndirectCommand = (
    /(?:(?<![\p{L}])(?:hãy|em\s+hãy)(?:\s+[^\n]{1,70})?\s+(?:cho\s+biết|nêu|kể|tính|tìm|xác\s+định|giải\s+thích|phân\s+tích|trình\s+bày|chứng\s+minh|nhận\s+xét|so\s+sánh|mô\s+tả)(?![\p{L}])|^\s*(?:-\s*)?(?:giải\s+thích|phân\s+tích|trình\s+bày|chứng\s+minh|nhận\s+xét|so\s+sánh|mô\s+tả|nêu\s*được|hiểu\s*được|trình\s*bày\s*được|nắm\s*được|phân\s*tích\s*được|giải\s*thích\s*được)(?![\p{L}]))/imu.test(content)
    && /\.\s*(?:\n|$)/.test(trimmed)
  );
  if (QUESTION_MARK_LEADING.test(content)) {
    push("review", "dau_hoi_sai_vi_tri", "Dấu hỏi '?' bị đặt ở đầu câu hoặc sai vị trí cú pháp.", "Di chuyển dấu hỏi '?' về cuối câu hỏi.", "rule", "cao");
  } else if (!isIncompleteStem && !isIndirectCommand && INTERROGATIVE_WORDS.test(content) && !/[\?？]/.test(content)) {
    push("review", "thieu_dau_hoi", "Câu chứa từ nghi vấn nhưng cuối câu thiếu dấu '?'.", "Thêm dấu hỏi chấm '?' vào cuối câu hỏi.", "rule", "cao");
  } else if (!isIncompleteStem && !isChoice && !/[\?？]/.test(content) && !ESSAY_ACTION_VERBS.test(content) && !(isEnglish && (EN_ACTION_VERBS.test(content) || hasEnglishVerbBracket))) {
    push("hint", "cau_chu", "Câu hỏi chưa có dấu hỏi hoặc động từ yêu cầu rõ ràng.", "Thêm yêu cầu: '... là gì? / Chọn đáp án đúng.'", "rule", "vừa");
  }

  // 2. Kiểm tra độ dài câu hỏi & nội dung quá ngắn
  // Miễn trừ nếu câu CÓ phép tính ở bất kỳ đâu — "Tính 2+2?" là câu hợp lệ 9 ký tự,
  // trước đây chỉ được miễn trừ khi chuỗi BẮT ĐẦU bằng số-phép tính nên vẫn bị báo oàn.
  const hasCalc = /\d\s*[+\-*/]\s*\d/.test(trimmed);
  const minLen = isChoice && optCount === 4 && /\s/.test(trimmed) ? 4 : 10;
  if (trimmed.length > 0 && trimmed.length < minLen && !hasCalc) {
    push("review", "cau_qua_ngan", `Câu hỏi quá ngắn (${trimmed.length} ký tự), nghi ngờ là văn bản nháp chưa hoàn thiện.`, "Bổ sung đầy đủ nội dung câu dẫn và câu hỏi.", "rule", "cao");
  }

  // 3. Kiểm tra từ khóa nháp / test placeholder
  if (DUMMY_KEYWORDS_STRICT.test(content) || (trimmed.length < 80 && ((!isEnglish && DUMMY_KEYWORDS_SHORT.test(content)) || DUMMY_KEYWORDS_CS.test(content)))) {
    push("review", "tu_khoa_test", "Nội dung câu hỏi chứa từ khóa nháp / thử nghiệm ('test', 'dummy', 'abcd'...).", "Thay thế bằng nội dung đề thi chính thức.", "rule", "cao");
  }

  // 4. Thuật toán Shannon Entropy (phát hiện chuỗi lặp / spam / vô nghĩa)
  // Bỏ chỗ trống điền từ ('_____', '.......') trước khi tính entropy để không báo oan đề điền khuyết
  const entInput = trimmed.replace(/[._…\-–—\s]{3,}/g, " ").trim();
  if (entInput.length >= 12) {
    const ent = shannonEntropy(entInput);
    if (ent < 1.8) {
      push("review", "entropy_thap", `Độ hỗn loạn thông tin cực thấp (Shannon Entropy = ${ent.toFixed(2)}) — nghi ngờ gõ lặp ký tự hoặc văn bản vô nghĩa.`, "Viết lại nội dung câu hỏi có nghĩa.", "rule", "cao");
    }
  }

  // 5. Kiểm tra phương án dummy / quá ngắn
  const rawOpts = [q.opt_a, q.opt_b, q.opt_c, q.opt_d].map((s) => String(s || "").trim());
  // Phát hiện mất công thức/ảnh từ DOCX (phương án chỉ còn dấu '.', hoặc câu dẫn khuyết chỗ công thức)
  const punctOnlyOpts = rawOpts.filter((s) => s.length > 0 && /^[.\s,;:\-_=()\[\]{}]+$/.test(s)).length;
  const hasMissingFormulaStem = /(?:tập hợp|cho|bằng|chia hết cho|giá trị|biểu thức|hàm số|phương trình|bất phương trình|và)\s+[.]\s*(?:$|Khẳng định|Chọn|Tìm|Tính)/i.test(content)
    || /\s+\.\s*$/.test(rawOpts[0] || "") && rawOpts.some((s) => s === ".");
  if (punctOnlyOpts >= 2 || hasMissingFormulaStem) {
    push(
      "review",
      "mat_cong_thuc_hoac_anh",
      "Nội dung câu hỏi hoặc phương án chỉ còn dấu chấm / bị khuyết chỗ công thức (thường do file Word dùng MathType hoặc ảnh công thức).",
      "Kiểm tra lại bản gốc; nếu đề dùng MathType hoặc ảnh công thức, nên chuyển sang Word Equation (OMML) hoặc dán nội dung văn bản đầy đủ.",
      "rule",
      "cao"
    );
  }
  const dummyOptsCount = rawOpts.filter((s) => DUMMY_OPTS_PATTERN.test(s)).length;
  const EN_SHORT_FUNCTION_WORDS = /^(?:a|an|in|on|at|to|of|by|or|as|is|be|do|go|he|me|we|it|my|am|us|no|if|so|up|oh|Ø)$/i;
  if (dummyOptsCount >= 3) {
    push("review", "phuong_an_dummy", "Các phương án có dấu hiệu gõ thử / placeholder (ví dụ: HI, HA, HO, HU, test...).", "Nhập các phương án câu hỏi thực tế.", "rule", "cao");
  } else {
    const nonNumShort = rawOpts.filter((s) => s.length > 0 && s.length <= 2 && /^[a-zA-Z\u00C0-\u024F\u1E00-\u1EFF]+$/.test(s) && !/^\d+$/.test(s) && !(isEnglish && EN_SHORT_FUNCTION_WORDS.test(s)));
    if (nonNumShort.length === 4) {
      push("hint", "phuong_an_qua_ngan", "Các phương án đều rất ngắn (1-2 chữ cái), nghi ngờ chưa hoàn thiện nội dung.", "Bổ sung nội dung chi tiết cho các phương án.", "rule", "vừa");
    }
  }

  for (const re of DOUBLE_NEG) {
    const m = content.match(re);
    if (m) { push("review", "phu_dinh_kep", `Câu có thể chứa phủ định kép ("${m[0].slice(0, 60)}") — HS dễ hiểu nhầm.`, "Viết lại khẳng định hoặc chỉ giữ 1 phủ định.", "rule", "vừa"); break; }
  }
for (const re of VAGUE_STRICT) {
    const mc = content.match(re);
    const mo = mc ? null : [q.opt_a, q.opt_b, q.opt_c, q.opt_d].filter(Boolean).join(" | ").match(re);
    const m = mc || mo;
    if (m) {
      push("review", "mo_ho",
        `Phát hiện cụm "${m[0]}" ${mo ? "trong phương án" : "trong câu hỏi"} — kiểu diễn đạt này khiến HS đoán mẹo.`,
        "Bỏ cách trả lời chung chung, thay bằng nội dung cụ thể.", "rule", "cao");
      break;
    }
  }
  // Mơ hồ MỨC GỢI Ý: "có thể"/"một số" là cách nói phép nhuần trong câu khoa học
  // (vd "Nguyên nhân nào có thể dẫn đến hiện tượng nhật thực?") — chỉ nhắc ở hint.
  for (const re of VAGUE_SOFT) {
    const m = content.match(re);
    if (m) { push("hint", "mo_ho_soft", `Câu dùng cụm "${m[0]}" — nên viết cụ thể hơn để tránh hiểu nhiều nghĩa.`, "Cân nhắc thay bằng cách diễn đạt dứt khoát.", "rule", "thấp"); break; }
  }
  const hasInlineDataTable = /\n/.test(content) && (content.match(/\d+(?:[.,]\d+)?/g) || []).length >= 6;
  if (!/\[Hình ảnh/i.test(content)) {
    for (const re of MISSING_MEDIA) {
      if (/bảng\s*số\s*liệu/i.test(re.source) && hasInlineDataTable) continue;
      if (re.test(content)) { push("review", "thieu_du_kien", "Câu nhắc tới hình/đồ thị/bảng nhưng đề dán thiếu dữ kiện kèm theo.", "Bổ sung hình hoặc mô tả dữ kiện đầy đủ."); break; }
    }
  }
  // dài câu bất thường: trắc nghiệm cần ngắn gọn (> 400), tự luận cho phép ngữ liệu dài hơn (> 1500)
  const maxLen = isChoice ? 400 : 1500;
  if (content.length > maxLen)
    push("hint", "cau_dai", `Câu hỏi dài ${content.length} ký tự — HS dễ nản, nguy cơ thừa dữ kiện.`, "Tách ý hoặc rút gọn đề.", "rule", "vừa");
  const lens = [q.opt_a, q.opt_b, q.opt_c, q.opt_d].map((s) => (s || "").trim().length);
  const nonZeroLens = lens.filter(Boolean);
  const maxOptLen = nonZeroLens.length ? Math.max(...nonZeroLens) : 0;
  const minOptLen = nonZeroLens.length ? Math.min(...nonZeroLens) : 0;
  if (maxOptLen >= 20 && maxOptLen - minOptLen >= 15 && maxOptLen > 3 * (minOptLen || 1))
    push("hint", "lech_do_dai", "Một phương án dài bất thường — HS dễ đoán mẹo.", "Cân bằng độ dài các phương án.", "rule", "vừa");
  const allTxt = [q.opt_a, q.opt_b, q.opt_c, q.opt_d].join(" ") + " " + content;
  const asksAboutUnit = /(?:(?<![\p{L}])đơn\s*vị(?:\s+(?:của|đo|nào))?.*(?:là\s*gì|sau\s*đây|trong\s*hệ)|(?<![\p{L}])(?:là|không\s*phải\s*là)\s+đơn\s*vị(?:\s*đo)?|hệ\s*SI(?![\p{L}])|(?:theo|cùng|đổi\s*ra)\s+đơn\s*vị)/iu.test(content);
  const hasKnownUnit = /\d\s*(?:m|km|dm|cm|mm|nm|kg|g|mg|tấn|s|giây|phút|giờ|mol|lít|ml|km\/h|m\/s|m\/s2|m\/s²|cm²|m²|cm³|m³|kJ|kW|MW|Wh|kWh|kV|mV|mA|kHz|MHz|Hz|Pa|kPa|atm|bar|mmHg|ohm|rad|bit|byte|KB|MB|GB|TB|N|J|W|V|A|Ω|K|°C|°F|%)(?![\p{L}])/iu.test(allTxt)
    || /(?<![\p{L}\d])(?:km|dm|cm|mm|nm|kg|mg|tấn|giây|phút|giờ|mol|lít|ml|km\/h|m\/s|kJ|kW|MW|Wh|kWh|kV|mV|mA|kHz|MHz|Hz|Pa|kPa|atm|bar|mmHg|ohm|rad|bit|byte|KB|MB|GB|TB|newton|kilogram|gram|joule|watt|pascal|volt|ampere|hertz|kelvin|dyne)(?![\p{L}])/iu.test(allTxt)
    || /(?:\((?:N|J|W|V|A|K|m|s|kg)\)|Ω|°C|°F|%)/u.test(allTxt);
  const hasPhysicalCalc = /\d/.test(content)
    && /(?<![\p{L}])(?:tính|xác\s*định|tìm)(?![\p{L}]|\s+(?:chất|tan|khử|oxi|axit|acid|bazơ|base|kiềm|dẫn|cứng|dẻo|vật|hóa|hoá|tuần|đối|chẵn|đơn|liên|toán|năng|hiệu|bền|ổn|pháp|nhân|chính|khách|cách))/iu.test(content)
    && /(?<![\p{L}])(?:vận\s*tốc|gia\s*tốc|quãng\s*đường|khối\s*lượng|trọng\s*lượng|lực|công\s*suất|công\s*cơ\s*học|động\s*năng|thế\s*năng|cơ\s*năng|nhiệt\s*lượng|nhiệt\s*độ|áp\s*suất|thể\s*tích|diện\s*tích|chu\s*vi|chiều\s*(?:dài|rộng|cao)|độ\s*cao|cường\s*độ\s*dòng\s*điện|hiệu\s*điện\s*thế|điện\s*trở|điện\s*năng|tần\s*số|bước\s*sóng|chu\s*k[ìỳ]|tốc\s*độ|mật\s*độ|nồng\s*độ)(?![\p{L}])/iu.test(content);
  const asksMissingUnit = /(?<![\p{L}])đơn\s*vị(?![\p{L}])/iu.test(content) || hasPhysicalCalc;
  if (asksMissingUnit && !asksAboutUnit && !hasKnownUnit)
    push("review", "thieu_don_vi", "Câu tính toán nhưng chưa thấy đơn vị rõ ràng.", "Bổ sung đơn vị cho số liệu và đáp án.", "rule", "vừa");
  // Độ phủ chương trình: câu nhắc TƯỜNG MINH "Bài N" / "Chủ đề N" vượt quá chương trình.
  // Cố ý hẹp: chỉ bắt khi chắc chắn sai. Tự phân loại câu vào bài nào thì KHÔNG làm —
  // khớp từ khóa với 34 bài là bằng chứng quá yếu, báo oàn sẽ làm mất niềm tin.
  const syl = syllabusFor(check.subject, check.grade, check.book_series);
  if (syl) {
    const mCh = content.match(/(?<![\p{L}])chủ\s*đề\s*(\d{1,2})(?![\p{L}\d])/iu);
    const mLr = content.match(/(?<![\p{L}])bài\s*(\d{1,2})(?![\p{L}\d])(?!\s*(?:phút|giây|giờ|điểm|câu|tập)(?![\p{L}]))/iu);
    if (mCh && syl.maxChapter > 0 && Number(mCh[1]) > syl.maxChapter) {
      push("review", "ngoai_pham_vi_sgk",
        `Câu hỏi nhắc "Chủ đề ${mCh[1]}" nhưng chương trình ${check.subject} ${check.grade} chỉ có ${syl.maxChapter} chủ đề.`,
        `Kiểm tra lại phạm vi: nội dung có thể nằm ngoài chương trình đã học, hoặc nhập nhầm số chủ đề.`, "rule", "cao");
    } else if (mLr && syl.maxLesson > 0 && Number(mLr[1]) > syl.maxLesson) {
      push("review", "ngoai_pham_vi_sgk",
        `Câu hỏi nhắc "Bài ${mLr[1]}" nhưng chương trình ${check.subject} ${check.grade} chỉ có ${syl.maxLesson} bài.`,
        `Kiểm tra lại phạm vi: nội dung có thể nằm ngoài chương trình đã học, hoặc nhập nhầm số bài.`, "rule", "cao");
    }
  }

  // trùng lặp trong cùng lần kiểm tra (cosine >= 0.88)
  // Với câu đọc hiểu tiếng Anh lặp mẫu câu ("The word 'it' in paragraph 2...", "Which of the following is NOT true...") ở 2 bài đọc khác nhau,
  // chỉ coi là trùng nếu phương án A/B/C/D cũng giống nhau đáng kể (>= 0.35).
  const isReadingTemplate = /(?:according to the passage|in paragraph \d+|main idea|best title|word\s+[“"'`]?[a-z]+[”"'`]?\s+in\s+paragraph|closest in meaning|opposite in meaning|following statements? is (?:NOT )?true|what does the passage)/i.test(content);
  const myOptsStr = [q.opt_a, q.opt_b, q.opt_c, q.opt_d].filter(Boolean).join(" ");
  for (const s of siblings) {
    if (!s || s === q) continue;
    if (s.id && q.id && s.id === q.id) continue;
    const sim = cosineTokens(content, s.content || "");
    if (sim >= 0.88) {
      const sibOptsStr = [s.opt_a, s.opt_b, s.opt_c, s.opt_d].filter(Boolean).join(" ");
      if (isReadingTemplate && myOptsStr && sibOptsStr && cosineTokens(myOptsStr, sibOptsStr) < 0.35) continue;
      push("review", "trung_lap", `Câu gần giống câu khác (độ giống ~${Math.round(sim * 100)}%) — nguy cơ trùng đề.`, "Giữ 1 câu, viết lại hoặc bỏ câu còn lại.", "rule", "vừa");
      break;
    }
  }

  const group = check.group_kind || "H";
  if (group === "N") {
    // Anh/Tin cơ bản: mạo từ + hòa hợp số ít/nhiều/ip (dùng ranh giới Unicode để 'giữa A' không thành lặp 'a A')
    if (/tiếng anh|tieng anh|english/i.test(check.subject || "") || EN_TENSE.some((re) => re.test(content + " " + [q.opt_a, q.opt_b, q.opt_c, q.opt_d].join(" ")))) {
      if (/(?<!\p{L})(a|an|the)\s+\1(?!\p{L})/iu.test(content)) push("review", "en_article", "Lặp mạo từ a/an/the — kiểm tra lại ngữ pháp.", "Sửa mạo từ cho đúng.", "rule", "vừa");
    }
    if (/\b(?:is|was)\s+(?!always\b|sometimes\b|perhaps\b|already\b|its\b|his\b|this\b|thus\b|less\b|plus\b|yes\b|us\b|across\b|besides\b|true\b|false\b)(?![a-z]*(?:ous|ss|is|us|ics)\b)[a-z]{2,}s\b(?!')/i.test(content)) push("hint", "en_agreement", "Nghi ngờ hòa hợp chủ-vị số ít/nhiều.", "Kiểm tra lại thì và số.", "rule", "thấp");
  }
  if (group === "H") {
    // chỉ báo thiếu ngữ cảnh ở mức gợi ý (ranh giới Unicode để không bắt 'hai'/'sai'/'bài' thành 'ai', miễn trừ khi đã có năm/thế kỉ)
    if (
      !MISSING_CTX_H.some((re) => re.test(content))
      && (/(?<![\p{L}])(?:năm|thời|ở\s+đâu|tác\s+phẩm|trận|triều)(?![\p{L}])/iu.test(content) || /(?<![\p{L}])(?:ai|Ai)(?![\p{L}])/u.test(content))
    )
      push("hint", "thieu_ngu_canh", "Câu nhận định thiếu mốc thời gian/địa điểm/nguồn trích rõ ràng.", "Bổ sung ngữ cảnh: thời gian, địa điểm, nguồn.", "rule", "thấp");
  }
  if (out.length === 0) push("ok", "on", "Chưa phát hiện vấn đề trong phạm vi rules lõi chung.", "", "rule", "vừa");
  return out;
}


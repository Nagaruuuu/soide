import { syllabusFor } from "../knowledge/syllabus.js";

// Rules lõi chung + theo nhóm môn (không tốn token). Nhóm H chỉ gợi ý.
// Từ ngữ MƠ HỒ — tách 2 mức vì mức độ báo oàn khác nhau rất xa.
// Nguyên nhân tách: regex cũ gộp "có thể" vào danh sách chặn nhưng "có thể dẫn đến
// hiện tượng nhật thực" là cách diễn đạt khoa học HOÀN TOÀN HỢP LỆ -> báo oàn hàng loạt.
// STRICT: phương án "tất cả đều đúng" — lỗi thật, phải chặn (review).
const VAGUE_STRICT = [/tất cả\s+(?:đều|các|phương\s+án)/i];
// SOFT: dùng cách nói phép nhuần — chỉ nhắc ở mức gợi ý (hint), không chặn GV.
// KHÔNG dùng \b ở cuối pattern: \b dựa trên [A-Za-z0-9_] nên "thể" (có dấu) không tạo
// được word boundary với dấu cách -> pattern không bao giờ khớp.
const VAGUE_SOFT = [/có thể/i, /một số/i, /hầu hết/i];
// Phủ định kép: chỉ nhận khi 2 từ phủ định CÁCH NHAU TỐI ĐA 2 TỪ.
// Regex cũ `/không\s+.*\bkhông\b/` tham lam -> bắt nhầm câu hợp lệ
// "không đúng về quy luật không khí" (rất phổ biến ở Lý/Hóa/Sử/Địa).
const DOUBLE_NEG = [/\b(?:không|chưa)\s+(?:[^\s0-9?!.,;:()]{1,20}\s+){0,2}(?:không|chưa)\b/i];
const MISSING_MEDIA = [/hình (vẽ|dưới|trên|bên)/i, /đồ thị/i, /bảng số liệu/i, /đoạn trích/i, /hình vẽ kèm theo/i, /như hình/i];
const MISSING_CTX_H = [/năm nào/i, /thời (gian|kì|kỳ)/i, /ở đâu/i, /tác giả/i, /nguồn/i];
const EN_TENSE = [/\b(is|are|was|were|has|have|had)\b/i];

function norm(s = "") {
  return String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}
function cosineTokens(a, b) {
  const ta = norm(a).split(" ").filter(Boolean), tb = norm(b).split(" ").filter(Boolean);
  if (!ta.length || !tb.length) return 0;
  const fa = {}, fb = {};
  for (const w of ta) fa[w] = (fa[w] || 0) + 1;
  for (const w of tb) fb[w] = (fb[w] || 0) + 1;
  let dot = 0;
  for (const w in fa) if (fb[w]) dot += fa[w] * fb[w];
  const na = Math.sqrt(Object.values(fa).reduce((s, x) => s + x * x, 0));
  const nb = Math.sqrt(Object.values(fb).reduce((s, x) => s + x * x, 0));
  return na && nb ? dot / (na * nb) : 0;
}

// Từ khóa nháp / dummy / thử nghiệm
const DUMMY_KEYWORDS = /\b(test|testing|asdf|qwerty|dummy|placeholder|sample|demo)\b/i;
const DUMMY_LOWER_ONLY = /\babcd\b/;

// Phương án dummy phổ biến (lặp âm, placeholder vô nghĩa như HI, HA, HO, HU, aaa, bbb)
const DUMMY_OPTS_PATTERN = /^(hi|ha|ho|hu|bla|xxx|aaa|bbb|ccc|ddd|test|abcd)$/i;

// Dấu hỏi đặt ở đầu câu
const QUESTION_MARK_LEADING = /^\s*[\?？]/;

// Từ nghi vấn đặc trưng tiếng Việt
const INTERROGATIVE_WORDS = /(là gì|ở đâu|khi nào|bao nhiêu|ai|tại sao|vì sao|thế nào|như thế nào|phải không|mấy|nào)/i;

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
  thieu_du_kien: "Thiếu hình ảnh hoặc dữ kiện kèm theo",
  cau_dai: "Câu hỏi dài bất thường",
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

  // Chỉ kiểm tra thiếu A-D khi xác định là trắc nghiệm (không mặc định mọi câu đều là trắc nghiệm)
  const isChoice = (check.question_format ?? "choice") !== "essay";
  const content = q.content || "";
  const trimmed = content.trim();
  const optCount = [q.opt_a, q.opt_b, q.opt_c, q.opt_d].filter((o) => String(o ?? "").trim() !== "").length;

  // Nội dung chưa đủ để đánh giá: không phương án + không đáp án + thiếu dấu hiệu câu hỏi
  // (không "?", không từ nghi vấn, không số/phép tính — nên "2+2=?" vẫn qua, "ashasjdad" dính).
  // Khi dính rule này thì CHỈ trả 1 finding duy nhất với mức warning/info, không kết luận đáp án sai.
  const hasQuestionSignal = /[?？]/.test(content)
    || INTERROGATIVE_WORDS.test(content)
    || /\d/.test(content)
    || /[+\-*/=^%√]/.test(content)
    || /(chọn|điền|tính|tìm|nào sau đây|đúng|sai|hãy|viết|trình bày|giải thích|chứng minh)/i.test(content);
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
  // Đề không kèm đáp án (check.has_answer === 0): không báo thiếu, chỉ ghi nhận info
  const wantAnswer = check.has_answer == null || Number(check.has_answer) !== 0;
  if (!q.expected_answer) {
    if (wantAnswer)
      push("review", "thieu_dap_an", "Chưa nhập đáp án dự kiến nên không đối chiếu được.", "Nhập đáp án A/B/C/D dự kiến.", "rule", "vừa");
    else
      push("info", "khong_kem_dap_an", "Đề không kèm đáp án (chế độ chỉ soi cấu trúc & gợi ý đáp án).", "", "rule", "thấp");
  }
  // 1. Kiểm tra cú pháp dấu hỏi '?'
  // Nhận diện câu dẫn lửng / khuyết chuẩn trắc nghiệm (kết thúc bằng ':', '...', '…', '___')
  const isIncompleteStem = /[:：…]\s*$/.test(content) || /\.{3,}\s*$/.test(content) || /(___|_{3,})/.test(content);
  const contentWithoutTrailingNote = content.replace(/\s*(?:\([^)]{1,80}\)|\[[^\]]{1,80}\])\s*$/, "");
  if (QUESTION_MARK_LEADING.test(content)) {
    push("review", "dau_hoi_sai_vi_tri", "Dấu hỏi '?' bị đặt ở đầu câu hoặc sai vị trí cú pháp.", "Di chuyển dấu hỏi '?' về cuối câu hỏi.", "rule", "cao");
  } else if (!isIncompleteStem && INTERROGATIVE_WORDS.test(content) && !/[\?？]\s*$/.test(contentWithoutTrailingNote)) {
    push("review", "thieu_dau_hoi", "Câu chứa từ nghi vấn nhưng cuối câu thiếu dấu '?'.", "Thêm dấu hỏi chấm '?' vào cuối câu hỏi.", "rule", "cao");
  } else if (!isIncompleteStem && !isChoice && !/[\?？]\s*$/.test(contentWithoutTrailingNote) && !/(chọn|điền|tính|tìm|nào sau đây|đúng|sai)/i.test(content)) {
    push("hint", "cau_chu", "Câu hỏi chưa có dấu hỏi hoặc động từ yêu cầu rõ ràng.", "Thêm yêu cầu: '... là gì? / Chọn đáp án đúng.'", "rule", "vừa");
  }

  // 2. Kiểm tra độ dài câu hỏi & nội dung quá ngắn
  // Miễn trừ nếu câu CÓ phép tính ở bất kỳ đâu — "Tính 2+2?" là câu hợp lệ 9 ký tự,
  // trước đây chỉ được miễn trừ khi chuỗi BẮT ĐẦU bằng số-phép tính nên vẫn bị báo oàn.
  const hasCalc = /\d\s*[+\-*/]\s*\d/.test(trimmed);
  if (trimmed.length > 0 && trimmed.length < 10 && !hasCalc) {
    push("review", "cau_qua_ngan", `Câu hỏi quá ngắn (${trimmed.length} ký tự), nghi ngờ là văn bản nháp chưa hoàn thiện.`, "Bổ sung đầy đủ nội dung câu dẫn và câu hỏi.", "rule", "cao");
  }

  // 3. Kiểm tra từ khóa nháp / test placeholder (không bắt nhầm 'ABCD' trong hình học)
  if (DUMMY_KEYWORDS.test(content) || DUMMY_LOWER_ONLY.test(content)) {
    push("review", "tu_khoa_test", "Nội dung câu hỏi chứa từ khóa nháp / thử nghiệm ('test', 'dummy', 'abcd'...).", "Thay thế bằng nội dung đề thi chính thức.", "rule", "cao");
  }

  // 4. Thuật toán Shannon Entropy (phát hiện chuỗi lặp / spam / vô nghĩa)
  if (trimmed.length >= 12) {
    const ent = shannonEntropy(trimmed);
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
  if (dummyOptsCount >= 3) {
    push("review", "phuong_an_dummy", "Các phương án có dấu hiệu gõ thử / placeholder (ví dụ: HI, HA, HO, HU, test...).", "Nhập các phương án câu hỏi thực tế.", "rule", "cao");
  } else {
    const nonNumShort = rawOpts.filter((s) => s.length > 0 && s.length <= 2 && /^[a-zA-Z\u00C0-\u024F\u1E00-\u1EFF]+$/.test(s) && !/^\d+$/.test(s));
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
  if (!/\[Hình ảnh/i.test(content)) {
    for (const re of MISSING_MEDIA) {
      if (re.test(content)) { push("review", "thieu_du_kien", "Câu nhắc tới hình/đồ thị/bảng nhưng đề dán thiếu dữ kiện kèm theo.", "Bổ sung hình hoặc mô tả dữ kiện đầy đủ."); break; }
    }
  }
  // dài câu bất thường
  if (content.length > 400)
    push("hint", "cau_dai", `Câu hỏi dài ${content.length} ký tự — HS dễ nản, nguy cơ thừa dữ kiện.`, "Tách ý hoặc rút gọn đề.", "rule", "vừa");
  if (/đơn vị|tính .* (m|kg|s|mol|lít)/i.test(content) && !/(m|kg|s|mol|cm|km\/h)\b/i.test([q.opt_a, q.opt_b, q.opt_c, q.opt_d].join(" ") + " " + content))
    push("review", "thieu_don_vi", "Câu tính toán nhưng chưa thấy đơn vị rõ ràng.", "Bổ sung đơn vị cho số liệu và đáp án.", "rule", "vừa");
  // Độ phủ chương trình: câu nhắc TƯỜNG MINH "Bài N" / "Chủ đề N" vượt quá chương trình.
  // Cố ý hẹp: chỉ bắt khi chắc chắn sai. Tự phân loại câu vào bài nào thì KHÔNG làm —
  // khớp từ khóa với 34 bài là bằng chứng quá yếu, báo oàn sẽ làm mất niềm tin.
  const syl = syllabusFor(check.subject, check.grade, check.book_series);
  if (syl) {
    const mCh = content.match(/chủ\s*đề\s*(\d{1,2})/i);
    const mLr = content.match(/\bbài\s*(\d{1,2})\b/i);
    if (mCh && Number(mCh[1]) > syl.maxChapter) {
      push("review", "ngoai_pham_vi_sgk",
        `Câu hỏi nhắc "Chủ đề ${mCh[1]}" nhưng chương trình ${check.subject} ${check.grade} chỉ có ${syl.maxChapter} chủ đề.`,
        `Kiểm tra lại phạm vi: nội dung có thể nằm ngoài chương trình đã học, hoặc nhập nhầm số chủ đề.`, "rule", "cao");
    } else if (mLr && Number(mLr[1]) > syl.maxLesson) {
      push("review", "ngoai_pham_vi_sgk",
        `Câu hỏi nhắc "Bài ${mLr[1]}" nhưng chương trình ${check.subject} ${check.grade} chỉ có ${syl.maxLesson} bài.`,
        `Kiểm tra lại phạm vi: nội dung có thể nằm ngoài chương trình đã học, hoặc nhập nhầm số bài.`, "rule", "cao");
    }
  }

  // trùng lặp trong cùng lần kiểm tra (cosine >= 0.88)
  for (const s of siblings) {
    if (!s || s === q) continue;
    if (s.id && q.id && s.id === q.id) continue;
    const sim = cosineTokens(content, s.content || "");
    if (sim >= 0.88) { push("review", "trung_lap", `Câu gần giống câu khác (độ giống ~${Math.round(sim * 100)}%) — nguy cơ trùng đề.`, "Giữ 1 câu, viết lại hoặc bỏ câu còn lại.", "rule", "vừa"); break; }
  }

  const group = check.group_kind || "H";
  if (group === "N") {
    // Anh/Tin cơ bản: mạo từ + hòa hợp số ít/nhiều/ip
    if (/tiếng anh|tieng anh|english/i.test(check.subject || "") || EN_TENSE.some((re) => re.test(content + " " + [q.opt_a, q.opt_b, q.opt_c, q.opt_d].join(" ")))) {
      if (/\b(a|an|the)\s+\1\b/i.test(content)) push("review", "en_article", "Lặp mạo từ a/an/the — kiểm tra lại ngữ pháp.", "Sửa mạo từ cho đúng.", "rule", "vừa");
    }
    if (/(is|was|has)\s+\w*s\b/i.test(content + " " + q.content)) push("hint", "en_agreement", "Nghi ngờ hòa hợp chủ-vị số ít/nhiều.", "Kiểm tra lại thì và số.", "rule", "thấp");
  }
  if (group === "H") {
    // chỉ báo thiếu ngữ cảnh ở mức gợi ý
    if (!MISSING_CTX_H.some((re) => re.test(content)) && /(năm|thời|ở đâu|ai|tác phẩm|trận|triều)/i.test(content))
      push("hint", "thieu_ngu_canh", "Câu nhận định thiếu mốc thời gian/địa điểm/nguồn trích rõ ràng.", "Bổ sung ngữ cảnh: thời gian, địa điểm, nguồn.", "rule", "thấp");
  }
  if (out.length === 0) push("ok", "on", "Chưa phát hiện vấn đề trong phạm vi rules lõi chung.", "", "rule", "vừa");
  return out;
}


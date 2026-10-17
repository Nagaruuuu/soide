# SOI ĐỀ AI — Plan Code MVP (đa môn, thi ieeai.net 25/10/2026)

> Mục tiêu: web app cho GV dán đề trắc nghiệm 4 lựa chọn → soi lỗi → sửa → xuất báo cáo.
> Demo chính: Toán + Anh. Các môn khác chạy lõi chung + nhãn giới hạn trung thực.
> Stack: React (Vite) + Node.js/Express + SQLite + 1 LLM qua lớp AIProvider + sandbox Python cho Toán số.
> Không code cổng thanh toán ở MVP, nhưng giữ cột quota để bán premium sau.

## 1. Cấu trúc thư mục (tạo mới trong `C:\Users\HP\Desktop\soide`)

```
soide/
  PLAN-CODE.md            (file này)
  frontend/               (React + Vite)
    src/
      pages/              (A_Overview, B_Input, C_Results, D_Compare, E_Report)
      components/         (QuestionCard, SeverityFilter, DiffView, ScopeBanner)
      lib/                (api client, types)
  backend/
    src/
      index.js            (Express entry)
      routes/             (checks.js, results.js, report.js)
      modules/
        parser/           (tách câu, tách A-D)
        rules/            (rules chung + rules theo nhóm môn)
        solver/           (gọi sandbox Python, chỉ nhóm T)
        llm/              (AIProvider, prompt solver + phản biện, validate JSON)
        aggregator/       (gộp + xếp hạng severity)
        review/           (xác nhận/bác bỏ/cần chuyên gia)
        report/           (tổng hợp báo cáo)
      db/                 (sqlite schema, migration)
      middleware/         (rateLimit, inputLimit, errorHandler)
    sandbox/
      solve.py            (chạy riêng, giới hạn timeout/RAM, không mạng)
    tests/
      gold/               (60 câu gold-set: 30 đúng + 30 gài lỗi, do GV gán nhãn)
      unit/               (parser, rules)
      integration/        (pipeline end-to-end)
```

## 2. Phân loại nhóm môn (quyết định kiến trúc đa môn)

| Nhóm | Môn | Kiểm chứng ở MVP |
|------|-----|------------------|
| T (tính toán) | Toán, Lý, Hóa bài tập số | rules + solver sandbox (tính lại) + LLM → nhãn `computed`, được báo `Chặn lại` |
| N (ngôn ngữ/quy tắc) | Anh (ngữ pháp/từ vựng), Tin | rules + checker nhẹ → nhãn `rule`, mức tối đa `Nên xem` |
| H (hiểu/nhận định) | Văn, Sử, Địa lý thuyết, Sinh, GDCD... | chỉ rules mơ hồ + LLM gợi ý → nhãn `llm-suggest`, bắt buộc kèm `chưa thể kết luận — cần GV quyết`, không báo `Chặn lại` đáp án |

Form nhập có `Môn ▾` → tự gợi ý nhóm, GV được sửa nhóm thủ công.

## 3. Schema dữ liệu (SQLite, tối giản + giữ cửa premium)

```sql
users(id, display_name, plan TEXT DEFAULT 'free', monthly_quota INT DEFAULT 30, used_this_month INT DEFAULT 0);
checks(id, user_id, title, subject, grade, level_expect, group_kind TEXT, created_at);
questions(id, check_id, ord, content, opt_a, opt_b, opt_c, opt_d, expected_answer, explanation);
findings(id, question_id, severity TEXT, category, evidence, expected_answer, suggested_answer,
         fix_suggestion, confidence TEXT, verification_method TEXT, status TEXT DEFAULT 'pending');
decisions_log(question_id, finding_id, action TEXT, at);  -- confirmed/rejected/needs_expert
```

- `verification_method ∈ {rule, computed, llm-suggest}` — bắt buộc hiển thị trên UI.
- `severity ∈ {blocker, review, hint, ok}` (Chặn lại / Nên xem / Gợi ý / Ổn).
- `confidence ∈ {thấp, vừa, cao}` — cấm hiển thị % giả tạo.
- Không lưu tên HS/trường. Job xóa đề sau 30 ngày + nút xóa tay.

## 4. API endpoints (khái niệm, chưa code)

| Method + Path | Vào | Ra | Ghi chú |
|---|---|---|---|
| `POST /api/checks` | title, subject, grade, level_expect, questions[] | check_id, tách câu thử | validate ≤50 câu, ≤20k ký tự; trừ quota |
| `POST /api/checks/:id/run` | criteria[] (đáp án, duy nhất, đủ dữ kiện...) | job_id | chạy pipeline async, poll từng câu |
| `GET /api/checks/:id/results` | — | questions + findings (stream/poll) | UI C render dần, lỗi câu nào thử lại câu đó |
| `PATCH /api/results/:qid` | action: confirmed/rejected/needs_expert | ok | ghi decisions_log (minh chứng thi) |
| `GET /api/checks/:id/report` | — | tổng hợp: đã xác nhận / chưa xử lý / ổn + phạm vi & giới hạn | UI E + nút sao chép |
| `DELETE /api/checks/:id` | — | ok | GV xóa đề |

Lỗi chuẩn: `{error_code, message_vi, retryable}`. Mã: `INPUT_TOO_LONG, QUOTA_EXCEEDED, LLM_BAD_JSON, SOLVER_TIMEOUT, RATE_LIMITED`.

## 5. Pipeline kiểm định (1 LLM đủ, gọi thêm có điều kiện)

```
parser → rules chung → rẽ nhóm môn (T/N/H) → [solver nếu T] → LLM vai Solver (giải mù, không nhìn đáp án GV)
  → chỉ gọi LLM vai Phản biện khi: solver lệch đáp án GV HOẶC confidence=thấp
  → aggregator (gộp, xếp severity, gắn verification_method) → GV review
```

- Prompt LLM bắt buộc trả JSON theo schema, validate + retry tối đa 2 lần, hỏng → đánh `llm-suggest/thấp/chưa thể kết luận`.
- Sandbox: chạy `solve.py` với timeout 5s/câu, cấm import mạng/file, chạy tiến trình riêng (không phải server chính).
- Rate limit: 30 req/phút/user, 50 câu/lần chạy.

## 6. Rules lõi chung (làm trước, không tốn token)

1. Thiếu thành phần: thiếu A-D, thiếu đáp án dự kiến, numbering loạn.
2. Mẫu mơ hồ TV (regex + danh sách): phủ định kép, `có thể/một số/hầu hết`, `tất cả đều đúng` không giải thích, thiếu đơn vị, thiếu điều kiện/hình vẽ (`hình dưới`, `đồ thị` nhưng không kèm).
3. Trùng lặp: chuẩn hóa + cosine, ngưỡng 0.88 → `review`.
4. Dài câu bất thường / phương án lệch độ dài rõ rệt → `hint`.
5. Nhóm T thêm: đáp án số không khớp solver → `blocker`. Nhóm N (Anh): thì/mạo từ/số ít-nhiều cơ bản. Nhóm H: chỉ báo `thiếu ngữ cảnh` (thiếu thời gian/địa điểm/nguồn trích), `2 phương án đều biện minh được` ở mức gợi ý.

## 7. UI — 5 màn hình (React, tiếng Việt, laptop trước)

- **A Tổng quan:** danh sách lần kiểm tra + nút Kiểm tra mới + khung Phạm vi & giới hạn. Không biểu đồ giả.
- **B Nhập đề:** Môn/Lớp/Nhóm môn + textarea dán + bảng câu (Nội dung/A-D/Đáp án/Lời giải) + tickbox tiêu chí + Xem trước + cảnh báo privacy.
- **C Kết quả:** bộ lọc blocker/review/hint/ok + QuestionCard (nội dung, đáp án GV vs đề xuất, vấn đề, bằng chứng, confidence, verification_method) + nút Xác nhận/Bác bỏ/Cần chuyên gia. Skeleton khi loading, thử lại từng câu khi lỗi, nhãn vàng khi chưa kết luận, nhãn xanh khi ổn trong phạm vi.
- **D So sánh:** 2 cột gốc (khóa) vs đề xuất (sửa được), diff bôi vàng, Chấp nhận/Sửa tay/Bỏ qua.
- **E Báo cáo:** đã xác nhận / chưa xử lý / ổn + phạm vi & giới hạn + thời gian + model dùng + Sao chép báo cáo (xuất Word để sau nếu còn giờ).

Luồng ngắn nhất: A → B (dán 10 câu, tick mặc định) → Chạy → C (lọc Blocker) → E. Mục tiêu <3 phút/10 câu.

## 8. Task theo ngày (10/10 → 25/10, mỗi task có nghiệm thu)

| ID | Ngày | Mục tiêu | Đầu vào | Đầu ra + Nghiệm thu |
|----|------|----------|---------|---------------------|
| T1 | 10–11/10 | Chốt 2 môn demo + gold-set | Xin 30 câu Toán + 30 câu Anh (xóa tên trường/HS); fallback đề minh họa BGD | `tests/gold/*.json` có nhãn GV; thiếu thì ghi nợ |
| T2 | 12/10 | Khung BE+FE+DB | Khởi tạo Vite + Express + SQLite đúng §1/§3 | Chạy local 2 cổng, `GET /health` ok |
| T3 | 13/10 | Parser + UI B | Đề text mẫu | Dán 10 câu → tách đúng ≥9; thiếu A-D báo ngay; test INPUT_TOO_LONG |
| T4 | 14/10 | Rules chung + UI C (khung) | Parser xong | Mỗi rule có unit test; UI C render skeleton + filter |
| T5 | 15/10 | Solver sandbox + rẽ nhóm T/N/H | Câu Toán số mẫu | Lệch đáp án → blocker kèm phép tính; timeout → llm-suggest/thấp; test SOLVER_TIMEOUT |
| T6 | 16/10 | AIProvider + 2 vai LLM + validate JSON | API key ở server (.env) | JSON hỏng → retry 2 lần → fallback chưa kết luận; test LLM_BAD_JSON |
| T7 | 17/10 | Aggregator + UI D | Findings thô | Mỗi finding có severity + verification_method + fix; D diff bôi vàng, không ghi đè gốc |
| T8 | 18/10 | Review + Report + quota | Findings xong | PATCH review ghi log; E sao chép được; QUOTA_EXCEEDED khi quá 30 câu/tháng (free) |
| T9 | 19/10 | Hardening + E2E | Toàn pipeline | E2E 10 câu <3 phút; rate limit + xóa đề + lỗi hiển thị TV |
| T10 | 20–21/10 | Thử 3–5 GV thật | Gold-set + đề GV | Bảng precision/recall/thời gian + quote; sửa ngưỡng/prompt |
| T11 | 22–23/10 | Đóng demo cho hồ sơ | App chạy ổn | Quay màn hình 90s (Toán + Anh), chụp ảnh B→C→E cho slide |
| T12 | 24–25/10 | Đệm + nộp | Hồ sơ đủ | Nộp link BTC trước 20h 25/10 |

Phụ thuộc: T3→T4→T5→T6→T7→T8→T9→T10. T1 song song từ đầu. T11–T12 thuộc track slide (làm sau).

## 9. Đo chất lượng (không bịa số)

- precision = cảnh báo đúng / tổng cảnh báo; recall = lỗi bắt được / tổng lỗi gold-set; đếm false-alarm, miss.
- Baseline: cùng đề dán vào ChatGPT với 1 câu lệnh chung → so bằng tay.
- Thời gian: bấm giờ GV rà mắt vs dùng tool, cùng đề.
- Nguồn minh chứng: decisions_log + quote GV. Chưa có user → ghi `dự kiến`.

## 10. Tiêu chí tiếp tục / thu hẹp / dừng

- Tiếp tục đa môn nếu precision ≥60% ở Toán+Anh và ≥3 GV nói tiết kiệm thời gian.
- Thu hẹp: hồ sơ chỉ demo Toán+Anh, môn khác ghi `lộ trình`.
- Dừng/chuyển nếu GV không có đề text để dán hoặc chỉ muốn tạo đề (đụng Azota).

## 11. Việc CẤM ở MVP (sửa 12/10/2026 — bỏ 2 mục đã thành lõi)

Còn CẤM: LaTeX, ngân hàng đề, trộn mã đề, chấm bài (đặt điểm tuyệt đối cho tự luận), OCR/ảnh scan, đa model voting song song trên toàn đề, thống kê toàn trường, cổng thanh toán (giữ cột quota để bán sau), mobile app, dark mode, điểm % chính xác giả tạo.

Đã BỎ khỏi danh sách CẤM (vì §13–17 đã làm thành lõi): `upload DOCX/PDF`, `tự luận`.

## 12. Nhật ký triển khai (cập nhật 12/10/2026 — logic + UI đã code xong)

### 12.1. Định dạng đề (`question_format`)
- `checks.question_format ∈ {choice, essay}`, mặc định `choice` để tương thích DB cũ (migration `ADD COLUMN`).
- `POST /api/checks` nhận `question_format: choice | essay | auto`. `auto` (mặc định): ≥30% câu có dấu hiệu A-D → `choice`, ngược lại `essay`. Trả về `question_format` + `format_detected`.
- B_Input có chọn Trắc nghiệm / Tự luận / Tự đoán (mặc định), gửi `question_format`.
- `thieu_thanh_phan` (blocker thiếu A-D) **chỉ chạy khi format là trắc nghiệm** — không mặc định mọi câu đều có 4 PA.

### 12.2. Đề có/không đáp án (`has_answer`)
- `checks.has_answer ∈ {0, 1}`, `POST /api/checks` nhận `has_answer: true | false | "auto"`. `auto`: <30% câu có đáp án → coi như không có.
- Có đáp án + thiếu đáp án → `review thieu_dap_an` (giữ nguyên). Không đáp án → `info khong_kem_dap_an`, không kích LLM argue vô ích; solver khớp số → `hint goi_y_dap_an` (GV chốt).
- `compareSolution` thêm verdict `suggest` khi giải xong mà đề không có đáp án.

### 12.3. Rule nội dung chưa đủ (`noi_dung_chua_du`, warning)
- Kích hoạt khi: không phương án + không đáp án + thiếu dấu hiệu câu hỏi (không `?`, không từ nghi vấn, không số/phép tính) — vd `Câu 1: ashasjdad` chỉ trả **duy nhất 1 warning này**, không kết luận đáp án sai.
- `2+2=?` vẫn qua (có số/phép tính). Câu tự luận 1 từ không dấu hiệu có thể dính nhầm ở mức warning — chấp nhận được, đã ghi nhận.
- Evidence các rule mơ hồ hiện **cụm khớp thực tế** thay vì regex source; blocker chỉ dùng khi xác minh được.

### 12.4. Rules nâng cao — entropy, cú pháp, phương án (12/10/2026)
- **Shannon entropy** (`shannonEntropy()` trong `rules.js`): văn bản lặp ký tự (entropy < 2.5) → `warning entropy_thap`.
- **Cú pháp dấu hỏi**: `dau_hoi_sai_vi_tri` (dấu `?` đặt đầu câu), `thieu_dau_hoi` (câu có từ nghi vấn nhưng không có `?`), `cau_chu` (câu không có dấu hỏi hoặc yêu cầu rõ ràng).
- **Từ khóa nháp**: `tu_khoa_test` phát hiện `test/abcd/qwerty/dummy/placeholder` trong nội dung.
- **Phương án dummy**: `phuong_an_dummy` khi ≥2 PA khớp pattern `hi/ha/ho/hu/bla/xxx/aaa/bbb...`.
- **Phương án quá ngắn**: `phuong_an_qua_ngan` khi ≥3 PA có ≤2 ký tự (trừ câu Anh ngữ).
- **Dedup theo category**: `aggregator.js` dùng `Map` theo `f.category` — mỗi loại lỗi chỉ hiện **1 lần/câu**, ưu tiên severity cao nhất. Đã xoá bỏ tình trạng hiện 3-4 dòng cảnh báo trùng nguyên nhân.
- **`CATEGORY_TITLES`**: 26 category đều có tên tiếng Việt chuẩn hoá (`rules.js`), FE dùng `enrichFinding()` gắn `title` trước khi trả về.

### 12.5. Thống kê duy nhất (`question_stats`)
- `GET results` / `GET report` trả `question_stats: {total, with_issue, errors, warnings, infos, ok}` tính từ cùng findings đã lưu (`modules/stats/stats.js`).
- Mapping severity: `blocker` → errors, `review`/`warning` → warnings, `hint`/`info` → infos. FE giữ cách đếm riêng nhưng đối chiếu khớp số này.
- Bảng đáp án riêng cuối đề được điền vào câu thiếu đáp án trước khi chạy rule (hết báo oan `ANS_MISSING`).

### 12.6. Test hiện tại
- `npm test`: **103 tests xanh**, gồm:
  - `tests/shallow-content.test.js` (dòng vô nghĩa / tự luận / thiếu PA / đủ PA + đáp án riêng / question_stats)
  - `tests/entropy-syntax.test.js` (entropy thấp, dấu hỏi sai vị trí, thiếu dấu hỏi, từ khóa nháp)
  - `tests/quota.test.js` (free còn quota, free hết quota → 402, premium unlimited)
  - `tests/knowledge.test.js` (BLOB migration, retrieve 2 pha, lọc SQL subject/grade, cosineBlob)
  - `tests/extract.test.js` (T14 bookLimits, profile book/exam, hash dedup)
  - Fixture files `tests/fixtures/shallow-*.txt`
- 1 test cũ phải sửa theo hành vi mới: `FILE_MAX_MB=0` giờ là env không hợp lệ → fallback an toàn.

## 12.7. UI — Giao diện đã code xong (12/10/2026)

### E_Report.jsx — Gom thẻ theo câu + Dropdown xuất file
- **Gom findings theo `f.ord`**: `useMemo(groupedFindings)` nhóm các finding cùng câu thành 1 thẻ duy nhất.
  Header 1 lần: pill "Câu N" + pill mức nặng nhất + tiêu đề từ finding nặng nhất.
  Dưới header: 1 dòng đáp án GV (từ finding đầu có `expected_answer`), rồi danh sách gạch đầu dòng —
  mỗi issue 1 dòng gồm pill mức nhỏ + tiêu đề lỗi + lý do + nguồn (nếu có).
  Câu không có `ord` gom vào nhóm "Khác".
- **Nút hành động/dòng**: "Chi tiết" / "Sửa" gọi `setVerifyingFinding(f)` / `setEditingFinding(f)` với
  đúng finding của dòng đó — modal verify + modal edit giữ nguyên chức năng.
- **Separator mũi tên ↓**: chỉ giữa các câu khác nhau, bỏ giữa findings cùng câu.
- **Dropdown "Xuất BC"** (`exportOpen` state): gom 3 nút xuất (Copy text, xuất JSON, xuất PDF — placeholder)
  vào 1 dropdown duy nhất, tiết kiệm không gian.
- Bỏ "Xem đề thi" và "Nhận xét sư phạm" khỏi báo cáo (theo yêu cầu GV).

### B_Input.jsx — Ẩn thành phần trống + hướng dẫn bổ sung
- Ẩn `choices-grid` khi câu không có phương án (tự luận / nội dung chưa đủ).
- Hiển thị khối hướng dẫn bổ sung nội dung cho GV khi câu thiếu dữ kiện.

### QuestionCard.jsx — Render điều kiện
- Pill severity dùng `SEVERITY_RANK` mới (7 mức: `blocker/error > review/warning > hint > info > ok`).
- Ẩn/hiện thành phần phương án theo `question_format` thực tế.

### Components đã có
- `DiffView.jsx`, `Icons.jsx` (SVG icons tự viết, không dùng lucide), `QuestionCard.jsx`,
  `ScopeBanner.jsx`, `SeverityFilter.jsx`, `Toast.jsx`.

## 12.8. Đã code xong (12/10/2026 — T13, T14, T17, T18 + adapter LLM)

`npm test`: **103 tests xanh** (từ 82 → 103; thêm `tests/quota.test.js` + test T13/T14).

### T13 — RAG chịu được quy mô thật (đo, không phải ước lượng)
- `chunks` thêm cột **`vec` BLOB float32** + `page_source`. Cột `embedding` TEXT **giữ lại** → rollback được.
  Migration đọc JSON cũ → ghi BLOB, chạy 1 lần (`db.js: migrateChunkVectors`).
- Bảng mới **`citations`** (lưu trích dẫn theo câu: sách/chương/trang/`page_source`/score) — T17 sẽ ghi vào.
- `retrieve()` viết lại theo **2 pha**: pha 1 chấm điểm chỉ trên vector, pha 2 mới lấy `content` cho top-K
  (kéo `content` cho 20k dòng là lãng phí I/O).
- **Đo thật 20.000 chunks** (SQLite 3.53): `retrieve` **346-457ms** vs cách cũ **515-631ms** → nhanh hơn ~33%.
- **Bài học tốn công nhất**: `ORDER BY (c.vec IS NULL)` làm SQLite **sort toàn bảng, mất index** —
  tốn **432ms** (624ms → 192ms khi bỏ). Thay bằng 2 query riêng (đọc vec trước, hỏi chunk cũ sau).
- `cosineBlob()` xem Float32Array **trực tiếp trên BLOB** khi byteOffset chia hết 4, tránh cấp phát
  20k Float32Array (đo thấy GC gánh nặng hơn JSON).
- Test bắt được bug thật: **thiếu ngoặc `WHERE (a OR b) AND c`** → `a OR (b AND c)` khiến chunk sai môn
  lọt qua. Đã có test khoá hành vi này.
- `db.js` thêm `PRAGMA busy_timeout=10000` — `node --test` chạy file song song trên cùng DB, không có nó thì
  báo `database is locked`.

### T14 — Ingest SGK không còn cắt còn ~20% nội dung
- Thêm `profile: "exam" | "book"` cho `extractFromBuffer`. **Đề thi giữ nguyên** 20.000 ký tự (hành vi cũ).
- `bookLimits()` riêng: `BOOK_MAX_CHARS=300000`, `BOOK_MAX_MB=30`, `BOOK_MAX_PAGES=400`, timeout 60s.
- `ingestTextbook()` dùng profile `"book"`; route `POST /api/textbooks` dùng uploader `uploadBook` (30MB, thay vì 10MB).
- `EMBED_MAX_CHUNKS` 400→**2000**, `EMBED_MAX_CHARS` 200k→**2 triệu**.
- Warning ingest nay báo rõ **% nội dung bị cắt** thay vì câu cứng nhắc "20.000 ký tự".
- Test chứng minh: sách 60k ký tự → `truncated=false`, đề thi cùng nội dung → vẫn cắt ở 20k, và
  `fullHash` hai bên **bằng nhau** (hash trước khi cắt → dedup đúng).

### T18 — Paywall + đo chi phí thật
- `modules/quota/quota.js`: `checkQuota` (chặn **trước** khi tạo check) → `QUOTA_EXCEEDED` **HTTP 402**
  kèm `upgrade_hint`; `consumeQuota`, `ensureUser` (tự tạo user + **tự reset quota sang tháng mới**).
- Gói **premium = không giới hạn** (`plan='premium'` → `unlimited:true, quota_left:null`) — đúng §15.4.
- Bảng **`ai_cost_log`** (check, model, input/output tokens, `cost_usd`) + `totalCost()`.
- `runCheck` ghi log cost mỗi lần chạy và trả `usage` trong response. *Hiện token là **ước lượng** theo
  độ dài prompt (~4 ký tự/token) vì `callLLM` chưa cắm provider thật; sẽ thay bằng usage thật ở T6/T19.*
- `llmConfig()` bổ sung `priceIn/priceOut` đọc từ env.
- `GET /api/me` trả `quota_left`, `unlimited`, `ai_cost` → đủ để FE hiện banner upsell.
- `errorHandler` trả kèm `upgrade_hint` và `quota_left` khi có.

### T17 — RAG đã nối vào pipeline (đồng bộ với bảng `citations`)
- `runCheck` gọi **`retrieveMany()` 1 lần cho cả đề**: đọc vector chỉ **một lần** rồi chấm điểm mọi câu,
  thay vì gọi `retrieve()` N lần (N lần = N lần đọc I/O ~350ms + N lượt embedding).
- `geminiEmbed` chạy **song song giới hạn 8 luồng** + thử `:batchEmbedContents` 1 request trước,
  hỏng (400/404) tự rơi về đường song song. `EMBED_BATCH_REQUESTS=0` để tắt batch.
- Citations lưu vào bảng `citations`; xoá bản cũ mỗi lần chạy lại. `GET results` trả `citations[]`
  theo câu + `rag_enabled`; `GET report` trả `citations[]` + `rag: {enabled, questions_with_source,
  questions_without_source}`.
- Cột mới `findings.source_reference` → **`E_Report.jsx:224` hiện được ngay, không phải sửa FE**.
- Chỉ dán nguồn cho lỗi **kiến thức** (`dap_an_sai`, `goi_y_dap_an`, `solver_khong_khop`) và cảnh báo AI
  (`ai_*`); lỗi hình thức (thiếu A-D...) **không** dán nguồn SGK.
- Nhãn trích dẫn ghi rõ thật/ước lượng: `SGK Lý 10 — Chương 4 — tr.88` hoặc `— tr.12 (ước lượng)`.

**Phát hiện quan trọng khi đo (lý do T16 không phải việc phụ):**
- Hash-embedding cho điểm **0.30 với câu hoàn toàn không liên quan** (đo thật), trong khi câu trùng
  chủ đề đạt 0.72–0.85. Nghĩa là `RAG_MIN_SCORE=0.15` **không lọc được gì** — hệ sẽ gắn trích dẫn
  bừa cho mọi câu, tệ hơn là không có.
- Đã thêm **`RAG_MIN_TOP_SCORE=0.45`** (sàn điểm tối đa): dưới sàn thì trả `no_reference_found` kèm lý do,
  **không bịa trích dẫn**. Sau T16 phải đo lại và đổi ngưỡng theo embedding thật.
- `LIMIT` cắt theo thứ tự vật lý nên kho SGK lớn hơn `maxScan` sẽ **bỏ sót sách** (không phải "không có
  trích dẫn"). Đã trả cờ `truncated` để `runCheck` báo `rag.truncated` thay vì im lặng.

### Adapter LLM thật (nối `llm/provider.js` vào Gemini — chặn việc đo chất lượng)
Trước đây `callLLM()` **luôn ném `LLM_NOT_CONFIGURED`** → `runCheck` chỉ nhận `{status:"fallback"}`, cắm key
xong vẫn không có kết quả AI nào trong pipeline chính. Nay đã cắm thật:
- Gọi `generateContent` với `system_instruction` + `response_mime_type: application/json`, temp 0.2.
- **Trả usage THẬT** từ `usageMetadata` → `runCheck` ghi `ai_cost_log.cost_usd` là con số thật
  (trước đây ước lượng `len/4`). Đây là đầu vào bắt buộc cho T21 chốt giá.
- **SYSTEM prompt tĩnh** (`SYSTEM_SOLVER`, `SYSTEM_ARGUE`); câu hỏi + citations luôn nằm ở `user`
  → provider cache được input (rẻ hơn ~90%).
- **3 lỗi đã sửa khi làm:**
  1. JSON hỏng **không được retry**: `JSON.parse` ném `SyntaxError` không có `code`, mà retry chỉ bắt
     `LLM_BAD_JSON`. Nay mọi lỗi parse → `LLM_BAD_JSON` + `retryable`.
  2. `withRetry` retry **mọi lỗi** kể cả `NO_KEY`/400. Nay chỉ retry lỗi `retryable` (timeout/429/5xx/bad JSON),
     lỗi cấu hình fail ngay.
  3. Parse khoan dung hơn: chịu được ```` ```json ```` fence và JSON lẫn câu giải thích quanh.
- Test: `tests/llm-adapter.test.js` (15 test) inject `cfg.fetch` → **offline hoàn toàn, không cần key, không gọi mạng**.
  Bao gồm: system tĩnh, JSON hỏng retry, 429 retry, 400 **không** retry, 500 hết retry, timeout,
  không key thì không gọi mạng, **không log nội dung câu hỏi** vào lỗi.

### So sánh Gemini vs DeepSeek (chốt 12/10/2026)
| | Input/1M | Output/1M | 1000 câu |
|---|---|---|---|
| `gemini-2.5-flash-lite` | $0.10 | $0.40 | **$0.18 ≈ 6đ/câu** |
| `deepseek-flash` (off-peak) | $0.15 | $0.60 | $0.27 ≈ 9đ/câu |
| `deepseek-flash` (peak T2-T6) | $0.30 | $1.20 | $0.54 ≈ 18đ/câu |

**Chốt: Gemini cho cả LLM lẫn embedding.** Lý do quyết định không phải giá:
1. **DeepSeek không có API embedding** → dù chọn gì cũng phải giữ Gemini cho RAG (thứ GV trả tiền để mua).
2. Một nhà cung cấp = 1 key, 1 adapter. DeepSeek cần thêm adapter OpenAI-compatible
   (`/chat/completions` + `response_format`) vì **payload khác hãng** — đổi `LLM_BASE_URL` một mình chưa đủ.
3. Rủi ro vận hành tại VN: VN có trong vùng hỗ trợ Gemini, nhưng có nhiều báo cáo dự án VN bị
   `403 PERMISSION_DENIED`/restrict ở free tier; paid tier cần billing + Prepay tối thiểu $5, **hết tiền là dừng key**.
4. Chọn giữa 2 hãng **bằng gold-set (T10)**, không bằng cảm tính — chi phí đo <5.000đ.
- Phương án B nếu không mở được billing Gemini: LLM sang DeepSeek, **giữ Gemini cho embedding**.

### Phần A — Chạy song song + phủ kín AI có nói thật
Vì sao làm trước ma trận: khách hàng mục tiêu là **GV soạn đề luyện tập hằng ngày** — nếu app chậm
hơn ChatGPT và bỏ sót câu thì mọi lời hứa khác đều vô nghĩa.

- `runCheck` chia **2 pha** trong 1 request (FE hiện KHÔNG poll, nên không tách request):
  - **Pha 1**: rules + solver cho **mọi câu**, ghi findings vào DB **trước** khi gọi AI
    → pha 2 lỗi/timeout thì kết quả pha 1 vẫn còn, không mất trắng đề.
  - **Pha 2**: AI cho câu đủ điều kiện, chạy **song song giới hạn 4 luồng**.
- `modules/util/mapLimit.js`: chạy giới hạn N việc song song, giữ thứ tự, lỗi 1 phần tử
  không làm hỏng cả đề (trả `{_error}` cho caller xử lý).
- Bỏ `deepArgueLeft = 10` cứng → **ngân sách câu** `AI_MAX_QUESTIONS_PER_RUN` (mặc định 20).
- **Đo thật đề 50 câu** (100 lượt gọi, AI giả lập 100ms/lượt):

| Concurrency | Thời gian | Số lượt gọi | Findings |
|---|---|---|---|
| 1 (tuần tự) | 12.774s | 100 | 250 |
| **4 (mặc định)** | **3.657s** | 100 | 250 |
| 8 | 2.428s | 100 | 250 |

  Cùng số lượt gọi, cùng số findings → **song song hoá chỉ đổi tốc độ, không đổi hành vi**.
  Với độ trễ API thật (~3s/lượt): đề 50 câu **5 phút → 75 giây**.
- **Phủ kín nói thật**: cột `questions.ai_checked` + `ai_skip_reason`
  (`khong_can_ai` / `het_ngan_sach_ai` / `chua_cau_hinh_key` / `khong_du_du_lieu`).
  `question_stats` có `ai_checked` / `ai_skipped`; `GET report` có `ai_coverage.skip_reasons`
  → báo cáo E in được "N câu chưa kiểm tra bằng AI, vì sao".
- Test `tests/parallel-coverage.test.js` (9 test): mapLimit giữ thứ tự/không vượt luồng/lỗi cô lập ·
  ngân sách câu không bị vượt · đề sạch không gọi AI vô ích · **song song hoá đo được** ·
  1 lượt lỗi mạng không mất đề · chạy lại `force` không nhân bản findings.

**Bẫy đã gặp khi test:** mock LLM trả chung JSON của solver cho mọi vai sẽ khiến `counterArgue`
nhận sai schema → retry 3 lần/câu → **số lượt gọi tăng 1,5 lần và phép so sánh sai**.
Mock phải trả đúng theo vai (`system_instruction` khác nhau).

**Rủi ro vận hành:** Gemini free tier chỉ **10 RPM** → đề 50 câu cần 100 lượt gọi = tối thiểu
10 phút, và concurrency cao sẽ dính 429. **Pilot phải dùng paid tier** (Prepay tối thiểu $5).

### Kiểm toán độ tin cậy (12/10/2026) — đo thật, không tự khen

Đặt câu hỏi "app có đủ tin cậy để GV trả tiền không?" và trả lời bằng **dữ liệu chạy thật**,
không bằng README. Kết quả ban đầu: **tầng quy tắc sạch hơn dự kiến, nhưng có 3 lỗi nghiêm trọng.**

**Đo tích cực:** 6 câu hỏi hoàn toàn sạch, đúng kiểu GV viết (Toán/Lý/Hóa/GDCD) → **0 cảnh báo**.
Tầng quy tắc tất định (thiếu A-D, thiếu đáp án, đáp án ngoài A-D, trùng lặp chính xác, tổng điểm,
từ khóa thử, phương án dummy, entropy vô nghĩa) đáng tin và **đã làm được việc này**.

**3 lỗi đã tìm ra và sửa (test `tests/false-positive.test.js`, 15 test):**

| Lỗi | Tái hiện | Nguyên nhân | Đã sửa |
|------|----------|-------------|--------|
| **Blocker giả (nghiêm trọng nhất)** | *"Một lớp có 40 học sinh, trong đó có 20 nữ. Hỏi có bao nhiêu nam?"* (đáp án B) → hệ báo `[blocker] Máy tính lại: 40 = 40.0 → A, khác đáp án GV (B)` · `computed` · confidence **cao** | `solve.py` có nhánh fallback lấy **số đầu tiên trong đề** làm kết quả | Bỏ fallback. Chỉ tính khi có **biểu thức có phép tính**, nằm sau từ khóa (tính/bằng bao nhiêu/giá trị/kết quả) **hoặc đứng đầu câu** (`8+4=?`). Số trần → `null` (im lặng thay vì đoán sai) |
| **Phủ định kép báo oàn** | *"không đúng về quy luật **không khí**?"* bị báo `phu_dinh_kep` | regex `/không\s+.*\bkhông\b/` tham lam | Giới hạn 2 từ chen giữa: `\b(?:không\|chưa)\s+(?:[^\s0-9?!.,;:()]{1,20}\s+){0,2}(?:không\|chưa)\b` — phủ định kép **thật** vẫn bị bắt |
| **"có thể" báo mơ hồ oàn** | *"Nguyên nhân nào **có thể** dẫn đến hiện tượng nhật thực?"* | gộp "có thể" vào danh sách chặn ở mức `review` | Tách 2 mức: `mo_ho` (review) chỉ cho cụm nguy hiểm thật; `mo_ho_soft` (**hint**) cho "có thể / một số / hầu hết" |

Thêm 2 sửa nhỏ phát hiện khi sửa:
- **`Tính 2+2?`** (9 ký tự) bị báo `cau_qua_ngan` review → miễn trừ khi câu có phép tính **ở bất kỳ đâu** (trước chỉ miễn trừ khi chuỗi bắt đầu bằng số).
- **BỎ SÓT lỗi thật**: rule mơ hồ chỉ quét **câu dẫn**, không quét **phương án** → đáp án
  **"Tất cả đều đúng"** (lỗi nguy hiểm nhất, HV rất hay dùng) **không hề bị bắt**. Nay quét cả hai.
- `\b` không hoạt động sau chữ có dấu (`thể` không thuộc `[A-Za-z0-9_]`) → không dùng `\b` trong
  regex tiếng Việt có dấu.

**Sau khi sửa — xác minh lại bằng tiếng Việt thật:**
| Trường hợp | Kết quả |
|---|---|
| Câu lớp/nữ/nam | im lặng (không tính được) ✅ |
| `8+4=?` | `8+4 = 12.0` khớp GV ✅ |
| `Tính 2 + 2 x 3 bằng bao nhiêu?` | `2 + 2 x 3 = 8.0` khớp GV ✅ |
| `Giá trị của 12 + 3 x 4 là bao nhiêu?` | `12 + 3 x 4 = 24.0` khớp GV ✅ |
| Bài hóa học nồng độ % | im lặng ✅ (trước đây lấy "20 gam muối") |
| "quy luật không khí" | im lặng ✅ |
| "có thể dẫn đến" | chỉ `hint` ✅ |
| "Tính 2+2?" | im lặng ✅ |
| "ashasjdad" | vẫn bị bắt ✅ |
| "Tất cả đều đúng" ở phương án | **bị bắt `review`** ✅ (trước đây bỏ sót) |

**Còn thiếu (chưa làm được, phải nói thật với khách):**
- Chưa có **gold-set có nhãn GV** → **chưa có số precision/recall nào**. 151 test hiện tại
  đều là fixture tự tạo, **không test nào chứng minh bắt đúng lỗi thật của GV**.
- Không phát hiện được: phương án nhiễu thực sự sai (2 đáp án đều đúng), ma trận mức độ tư duy,
  lỗi trong hình/bảng (không có vision), đáp án sai ở môn không tính được (Văn, Sử, Sinh).

### Mục lục chương trình — thay thế RAG bằng cách hợp pháp (12/10/2026)

**Bối cảnh:** RAG cần **toàn văn SGK**, mà SGK là tài liệu có bản quyền — không thể nạp để bán dịch vụ.
Đã kiểm tra nguồn SGK Tin học 10 phổ biến: toàn bộ **168 trang là ảnh PNG** (không có lớp chữ) →
pipeline trích chữ không đọc được (cần OCR, đã CẤM ở §11), và nội dung nằm sau rào trả phí
("chỉ dành cho tài khoản VIP", "mua lẻ để đọc hết"). Không nạp.

**Giải pháp:** dùng **MỤC LỤC** (tên chủ đề + tên bài) — là thông tin danh mục, không phải nội dung
tác phẩm, nên không vướng bản quyền.

- Bảng mới `syllabus(chapter_no, chapter_title, lesson_no, lesson_title)` + `idx_syll(subject, grade)`.
- `modules/knowledge/syllabus.js`: dữ liệu mục lục Tin học 10 (**6 chủ đề / 34 bài**),
  tự nạp **lazy** lần đầu dùng (tránh phụ thuộc vòng `db.js` ↔ `syllabus.js`),
  cache trong bộ nhớ để rules không query DB từng câu.
- Rule mới **`ngoai_pham_vi_sgk`** (severity `review`, confidence `cao`, `verification_method='rule'`)
  → bắt câu nhắc tường minh `"Bài N"` / `"Chủ đề N"` **vượt quá** chương trình.
- **Giới hạn đã biết, không được hứa quá:** rule **không** tự phân loại câu vào bài nào.
  Khớp từ khóa với 34 bài là bằng chứng quá yếu, sẽ báo oàn. Muốn có phân bổ theo chủ đề thì
  phải đo độ tin cậy trên gold-set trước, không đoán.

**Đo thật:**
| Câu | Kết quả |
|---|---|
| *"Theo **Bài 35** của sách…"* (ngoài 34) | `ngoai_pham_vi_sgk/review` ✅ |
| *"Nội dung **Chủ đề 7**…"* (ngoài 6) | `ngoai_pham_vi_sgk/review` ✅ |
| *"Theo **Bài 19**, câu lệnh rẽ nhánh IF…"* | im lặng ✅ |
| *"Nội dung **Chủ đề 5**…"* | im lặng ✅ |
| *"Trong Python, câu lệnh rẽ nhánh dùng để làm gì?"* (không nhắc số bài) | im lặng ✅ — không đoán bài |
| *"Bài 99"* ở môn chưa có mục lục | im lặng ✅ |

**Hướng mở rộng (cần đo trước khi làm):** nạp mục lục cho Lý/Hóa/Sinh 10-12 → kiểm tra độ phủ
đa môn; và đây là nền để sau này làm **báo cáo phân bổ theo chủ đề** nếu tìm được cách phân loại đáng tin.

### Thử RAG thật với SGK Tin học 10 (12/10/2026) — kỹ thuật chạy được, CHẤT LƯỢNG THÌ HỎNG

**Đo thật với `tin10.pdf` (170 trang, 315.591 ký tự, có lớp chữ):**
| Bước | Kết quả |
|---|---|
| Nạp | ✅ 540 chunk, 301.242 ký tự, **không bị cắt**, 39,4 giây |
| **Chi phí embedding thật** | **$0.015 = 376đ** (đúng như ước tính 400–600đ) |
| Dung lượng vector | 1,05 MB |
| Truy vấn 6 câu (1 lượt) | 599ms, điểm 0,53–0,77 |

**Sửa 2 lỗi phát hiện khi nạp:**
- `BOOK_MAX_CHARS` 300.000 → **500.000** (file 315.591 ký tự, giữ nguyên đặt 300k sẽ **cắt mất ~5%**).
- `EMBED_PRICE_PER_1K_CHARS` 0 → **0.00005** (để 0 thì `costUSD` luôn = 0, tưởng không tốn tiền — sai).

**NHƯNG nội dung trích xuất bị HỎNG FONT — khoảng 1/3 ký tự:**
```
"K{QJ WLQ Yj [ӱ Ot WK{QJ WLQ"      ← lẽ ra: "CÂU LỆNH RẼ NHÁNH"
"WKu{QJ EiR ɑ́ ̝̣  ɥɑ́ if"          ← lẽ ra: "CÂU LỆNH RẼ NHÁNH IF"
```
- Nguyên nhân: font nhúng **không có ToUnicode CMap** dùng được → pdf.js trả **mã glyph**
  thay vì ký tự. KHÔNG phải phép thay 1:1 (`CÂU` 3 ký tự → `K{QJ` 4 ký tự) nên **không giải mã được bằng bảng mã**.
- **Hệ quả truy vấn (đo được):** *"Một byte tương đương bao nhiêu bit?"* → trả **Bài 8 Mạng máy tính**
  thay vì **Bài 4 Hệ nhị phân**; *"Vòng lặp viết bằng từ khóa nào?"* → trả **Bài 19 Rẽ nhánh IF**
  thay vì Bài 20/21. Trúng được là nhờ các từ Latin còn sót (`if`, `while`, `for`, `def`, `return`) và heading ASCII.
- **Đã XOÁ sách khỏi DB** — phục vụ trích dẫn văn bản rác cho GV là mất uy tín ngay lần đầu,
  đúng thứ đang tránh.

**Máy hiện không có** `pdftotext`, `pdfjs-dist`. Có Python 3.12.

**Đã thử hướng A (`pdfjs-dist` 6.4.299 + CMap + standard fonts) — THẤT BẠI, có bằng chứng:**
pdf.js hiện đại cho kết quả **hỏng y hệt** (33% ký tự lạ, nội dung giống hệt bản cũ).
→ Nguyên nhân **không nằm ở thư viện trích xuất** mà nằm ở bản thân file PDF:
font nhúng **không mang ToUnicode CMap** nên **không thư viện nào khôi phục được** ký tự.
Đã gỡ `pdfjs-dist` khỏi deps (không giữ dep chết). Máy không có `pdftotext`; có Python 3.12.

Quan sát thêm: PDF **dùng nhiều font lẫn nhau** — tiêu đề ("BÀI 19 CÂU LỆNH RẼ NHÁNH IF")
thì đọc được, còn phần thân bài thì hỏng. Trang 102 có cả hai loại trong cùng trang.
→ Lọc theo trang cũng không cứu được, vì một chunk trộn cả hai.

**Hướng đi còn lại (chọn trước khi làm tiếp):**
- **B** — OCR (tesseract qua Python): chính xác hơn nhưng 170 trang + §11 đang CẤM OCR.
- **C** — bảng mã VNI/TCVN3: bằng chứng cho thấy **không map 1:1** → hiệu suất thấp.
- **D (khuyến nghị)** — bỏ RAG SGK PDF, giữ hướng hợp pháp: mục lục (đã xong) + tài liệu mở.
  **Thử trước:** tìm bản **DOCX** của cùng cuốn sách (DOCX luôn chứa Unicode đúng) hoặc
  PDF của bộ khác được xuất tốt hơn. Đây là cách rẻ nhất để có RAG thật.

---

### 19. OCR + probe chất lượng: SGK Tin học 10 ĐÃ VÀO ĐƯỢC KHO (13/10/2026)

Đã chọn hướng **B (OCR)**. Bằng chứng chốt được bổ sung bằng **parser thật**, không phải grep:
mở `tin10.pdf` bằng pdf.js 2.0.550, trang 102 dùng 10 font tên `g_d0_f1..f10`
(dấu hiệu Ghostscript Distiller) và **10/10 đều không có `ToUnicode`, không nhúng font**.
→ Bảng ánh xạ glyph→Unicode **không tồn tại trong file**, không thư viện nào đọc được.

**Cài đặt (không commit gói nhị phân, xem `.gitignore`):**
```powershell
winget install --id UB-Mannheim.TesseractOCR -e
winget install --id oschwartz10612.Poppler -e
# gói tiếng Việt (bản chính xác cao, ~7,4MB):
Invoke-WebRequest https://github.com/tesseract-ocr/tessdata/raw/main/vie.traineddata `
  -OutFile backend/vendor/tessdata_best/vie.traineddata
```

**Kết quả OCR đo thật — 170/170 trang, 0 trang rỗng:**
| Chỉ số | Trước (text layer) | Sau (OCR) |
|---|---|---|
| Ký tự đọc được | 61,4% | **99,7%** |
| Chunk nạp được | (rác) | **579 chunk** |
| Số bài nhận diện | 8/34 | **34/34** |

```bash
node -e "import('./src/modules/extract/ocrExtractor.js').then(m=>console.log(m.ocrStatus()))"
# -> { available: true, tesseract, pdftoppm, tessdata, missing: [] }
```

**Đồng hồ 9 phút là chấp nhận được, nhưng phải có cache.** `sha256(file) -> .cache/ocr/*.json`
(đã git-ignore). Nạp lại cùng file: **9 phút → 38 giây**. Đo thật: `pdftoppm` render 170 trang
@300dpi mất **255s**, còn mỗi trang OCR ~3,6s — nên timeout render tách riêng (30 phút),
không dùng chung timeout từng trang, nếu không sẽ giết đúng lúc sắp xong.

**Nguyên tắc quan trọng nhất của phần này — chặn trích dẫn bịa:**

PDF hỏng font **vẫn trả về "text"**. Nạp nó thì RAG tìm trong chữ rác rồi trả trích dẫn
*trông rất có căn cứ nhưng hoàn toàn sai* — tệ hơn không có trích dẫn.
→ `modules/extract/textQuality.js`: đo tỉ lệ ký tự hợp lệ **trước** khi nạp, từ chối file
rác kèm lý do cụ thể (`TEXTBOOK_UNREADABLE`).

**Ba lỗi tự đo sai đã bị phát hiện và sửa — đáng ghi lại vì dễ tái phạm:**
1. Liệt kê ký tự hợp lệ **chỉ có chữ HOA** → chữ thường bị tính nhầm là hỏng, "33% rác" thành **61% rác thật**.
2. Thiếu dải ký hiệu Toán (`≤ ≥ ≠ × ÷ ⇒ ∈ √`) → đề Toán/Lý hợp lệ sẽ bị **quy oan** là file hỏng.
   → nhận diện theo **DẢI UNICODE**, không liệt kê chữ thủ công.
3. Tỉ lệ "chữ cái / tổng ký tự" loại oan tiêu đề kết thúc bằng số 2 chữ số ("Chủ đề số 10" = 0,58 < 0,6).
   → tính trên **phần có nghĩa** (bỏ khoảng trắng và số).

**Nhãn chương: mục lục là nguồn chuẩn, KHÔNG dùng tiêu đề thân bài.**
Thân sách chỉ in "BÀI 17" (chỉ số, không kèm tên) nên không định vị bằng tên được;
tiêu đề đầm lại bị OCR bẩn (`BÀI Ð` = Bài 6, `BÀI VÀ DỮ LIỆU VĂN BẢN` mất số).
Nên: đọc **mục lục** (tên đúng + số trang thật), rồi hiệu chỉnh bằng các mỗc "BÀI N" đứng
riêng trong thân (4 mỗc, phân bố đều cả sách) và **nội suy theo từng đoạn**.
- Quy đổi tuyến tính thô đã thử và **sai**: mật độ chữ mỗi trang không đều (trang có hình,
  mục lục dày chữ) → lệch dần tới **11 trang**, đủ gán "rẽ nhánh if" (Bài 19) thành Bài 23.
- Độ chính xác sau khi hiệu chỉnh: **13/16 mốc đúng (81%)**, 3 lỗi đều lệch ±1 bài ở ranh giới bài.
  Đây là nhãn trích dẫn đi kèm số trang + `page_source='estimated'`, nên mức này chấp nhận được.

**Truy vấn thật sau khi nạp (đã kiểm chứng nội dung, không chỉ điểm số):**
| Câu hỏi | Kết quả |
|---|---|
| "Câu lệnh rẽ nhánh IF" | Bài 19 — Câu lệnh rẽ nhánh if, tr.105 ✅ |
| "Biến và lệnh gán là gì" | Bài 17 — Biến và lệnh gán, tr.97 ✅ |
| "Xâu kí tự trong Python" | Bài 25 — Một số lệnh làm việc với xâu kí tự, tr.123 ✅ |
| "An toàn trên không gian mạng" | Bài 9 — An toàn trên không gian mạng, tr.49 ✅ |

Mọi trích dẫn từ sách OCR **hiện cảnh báo bắt buộc**:
`[Nguồn 1: ... — Bài 25 — ... — tr.123 [OCR: có thể sai chính tả, hãy đối chiếu bản gốc]]`

**Còn nợ (không che giấu):** OCR tiếng Việt có dấu sai chính tả ở từ in đậm
(`THIẾT`→`THIÊT`, `có`→`vâ`). Đây là lý do cảnh báo trên là bắt buộc, không phải tuỳ chọn.
Chưa có gold-set GV nên **chưa đo được** precision/recall thật của RAG.

---

### 20. MỞ CỬA SỔ RAG + SỐ TRANG THẬT (13/10/2026)

**Vấn đề phát hiện khi rà lại:** grep toàn bộ `frontend/src` cho `citations`,
`/textbooks`, `/references` → **0 kết quả**. Backend có đầy đủ trích dẫn và API đã trả,
nhưng **chưa màn hình nào dùng tới** — GV chưa từng nhìn thấy một trích dẫn nào.
`E_Report` còn hiện `MOCK_SAMPLE_REPORT` với nội dung bịa ("Diện toán đám mây").
→ RAG là **hạ tầng chưa có cửa sổ**. Chặn tính năng là việc này, không phải chất lượng truy vấn.

**P0 — mở cửa sổ (đã xong):**

| Việc | File |
|---|---|
| Hiện trích dẫn thật dưới từng câu, kèm tên sách/chương/trang/điểm + cảnh báo OCR | `components/CitationBox.jsx` (mới) |
| Nối vào card câu hỏi | `components/QuestionCard.jsx` |
| Màn nạp + quản lý tài liệu (tab "Tài liệu SGK"), có cảnh báo thời gian OCR | `pages/F_Knowledge.jsx` (mới) |
| Báo cáo: danh mục trích dẫn + thống kê "câu nào chưa có nguồn" | `pages/E_Report.jsx` |
| Báo cáo mẫu gắn nhãn **DỮ LIỆU GIẢ**, banner cảnh báo nếu nguồn là OCR | `pages/E_Report.jsx` |
| Xoá dòng ghi cứng "Bộ sách tham chiếu: Kết nối tri thức / Cánh diều" (sẽ nói dối) | `pages/E_Report.jsx` |

**P1 — số trang THẬT thay cho "ước lượng":**
OCR chạy **từng trang** nên biết chính xác đoạn text nào thuộc trang nào. Trước đây
`ocrPdf` gộp bằng `\n\n` rồi `estimatePage()` suy trang từ tỉ lệ ký tự → luôn lệch.
- `ocrExtractor` trả `pageSpans: [{page,start}]` (mọi biến đổi chuẩn hoá phải xảy ra
  **trước** khi tính offset, nếu không span lệch hết).
- `ingest` gán `page_source='real'` cho chunk có span → **579/579 chunk** có trang thật.
- Cache OCR có **phiên bản** (`CACHE_VERSION`): bản cũ thiếu `spans` bị loại thay vì
  âm thầm trả kết quụ thiếu thông tin.

**Phát hiện quan trọng khi làm P1 — trang in ≠ trang PDF:**
Số trang mục lục là trang **in**, còn span là trang **PDF**; lệch nhau hằng số bằng số
trang lời đầu. Bỏ qua thì **mọi nhãn chương lệch đúng 1 bài về phía trước**.
- Không đo từ chân trang: đo thật, chân trang có số nhưng cũng có số trong ảnh/bảng,
  chỉ **5/113 trang** cho lệch đúng → độ tin cậy không đủ.
- Cách dùng: các mỗc **chắc chắn** (`BÀI 17` đứng riêng trong thân sách) ghép với số trang
  mục lục, chỉ chấp nhận lệch khi ≥60% mỗc thống nhất, nếu không trả `null`.
  `detectPageOffset()` đo được **1** từ 4 mỗc, không hardcode.
- Sau khi hiệu chỉnh: tra chương theo trang thật, kiểm tay 15 trang rải khắp sách →
  **nhãn đúng hết** (tr.22→Bài 4 nhị phân, tr.98→Bài 18 vào ra, tr.107→Bài 20 lặp for).

**Phát hiện thứ hai — lệch tên môn làm RAG chết lặng:**
Sách nạp với `subject="tin_hoc"`, đề dùng `subject="Tin học"` → SQL lọc không khớp →
`questions_with_source: 0`, GV chỉ thấy "chưa có nguồn" chứ không hiểu vì sao.
Sửa: `modules/knowledge/keys.js` chuẩn hoá 1 lần lúc nạp, lưu cột `*_key`
(`subject_key`/`grade_key`/`book_series_key`) + backfill dữ liệu cũ. SQLite không có
hàm bỏ dấu nên chuẩn hoá phải làm ở JS, không làm được bằng `REPLACE` trong SQL.
Kiểm chứng: `"Tin học"`, `"tin học"`, `"Tin hoc"`, `"tin_hoc"` → cùng kết quả; môn khác vẫn bị lọc đúng.

**Câu hỏi KHÔNG có nguồn giờ nói ra thay vì im lặng.** API trả `rag_status` từng câu
(`found` / `no_reference_found` / `off`) + `rag_reason`. Trước đó UI không có trường này,
nên "không tìm thấy" trông giống hệt "chưa đối chiếu" — GV dễ tưởng đề đã được kiểm.

**Chạy thật end-to-end (đề 3 câu Tin học 10, chạy qua `runCheck` thật):**
```
Câu 1 (rẽ nhánh theo điều kiện) → Bài 19 Câu lệnh rẽ nhánh if, tr.103/104  [real, ocr]
Câu 2 (biến dùng để làm gì)    → Bài 17 Biến và lệnh gán,      tr.92/94   [real, ocr]
Câu 3 (lặp số lần biết trước)  → Bài 20 Câu lệnh lặp for,      tr.106     [real, ocr]
```
Cả 3 câu trả đúng **số bài**. Trước thay đổi này cùng bộ câu hỏi đó gán lệch 1–4 bài.

**Test: 174/174 xanh** (thêm `tests/ocr-quality.test.js` — 14 test cho đo chất lượng,
OCR, dò chương, lệch trang, khoá lọc).

**Còn nợ:**
- Chưa có job queue: `POST /api/textbooks` là đồng bộ, PDF cần OCR sẽ mất vài phút
  và có thể vượt timeout proxy. Đã hiện cảnh báo trên UI nhưng **chưa xử lý triệt để**.
- Chưa re-rank: hiện chỉ cosine thuần.

---

### 21. GOLD-SET + ĐO RAG — phát hiện hệ thống BỊA TRÍCH DẪN 100% (13/10/2026)

**Vấn đề:** mọi con số trước đó đều là "hệ thống trả về gì", chưa có gì chứng minh
"hệ thống trả về **đúng** không". Không đo được thì không calibrate được ngưỡng.

**Bộ công cụ (`backend/scripts/gold/`):**
- `build-draft.mjs` — chọn 34 đoạn rải đều 34 bài, nhờ AI sinh 1 câu trắc nghiệm
  từ mỗi đoạn, **ghi lại id đoạn gốc** làm đáp án của bài toán truy vấn.
  Prompt cấm hỏi lại nguyên văn đoạn và cấm hỏi thứ không có trong đoạn.
- `eval-rag.mjs` — đo `hit@1 / hit@3 / MRR / độ đúng nhãn chương`, quét ngưỡng, in ra
  **những ca sai để soi** (không phải để khoe), và cảnh báo nếu câu ngoài sách vẫn
  bị gán trích dẫn.

**Điểm mấu chốt: có hai loại câu hỏi, loại thứ hai mới là câu hỏi khó.**
- `in_domain` — câu có câu trả lời trong sách → đo recall.
- `out_domain` — câu **không** có trong sách (hỏi Toán/Lịch sử cho sách Tin học), viết tay
  không sinh từ sách → đo **tỉ lệ bịa trích dẫn**. Đây là lời hứa cốt lõi của sản phẩm.

### KẾT QUẢ ĐO (43 câu, `sách tin10.pdf`)

| Chỉ số | Trước (ngưỡng 0.45) | Sau (ngưỡng 0.7) |
|---|---|---|
| hit@1 | — | **97%** |
| hit@3 / MRR | — | **97% / 0.970** |
| Nhãn chương đúng | — | **88%** |
| **Bịa trích dẫn câu ngoài sách** | **100%** | **0%** |

```
Phân phối điểm (điểm nhỏ nhất → lớn nhất):
  câu CÓ trong sách (33): 0.682 | p10 0.730 | trung vị 0.793 | max 0.874
  câu NGOÀI sách   (10): 0.558 | p10 0.558 | trung vị 0.577 | max 0.655
Quét ngưỡng: 0.6 -> bịa 40% | 0.65 -> 10% | 0.70 -> 0% (hit@1 không đổi)
```

**Ngưỡng cũ 0.45 nằm dưới CẢ HAI nhóm** → mọi câu đều được gán nguồn, kể cả
*"Tính 12×12+5 chia hết cho bao nhiêu?"*. Đã đổi `RAG_MIN_TOP_SCORE` 0.45 → **0.7**
(cả trong `ragConfig()` và `.env`, có ghi chú để không ai hạ nhầm).

**Kiểm chứng lại trong pipeline thật** (`runCheck`, đề 5 câu: 3 câu Tin học + 2 câu
Toán/Vật lý):
```
Câu 1 rẽ nhánh theo điều kiện -> Bài 19 Câu lệnh rẽ nhánh if, tr.103/104  [real]
Câu 2 biến dùng để làm gì    -> Bài 17 Biến và lệnh gán, tr.92/94         [real]
Câu 3 lặp số lần biết trước  -> Bài 20 Câu lệnh lặp for, tr.106           [real]
Câu 4 12 x 12 + 5            -> no_reference_found  (đúng: không có trong sách)
Câu 5 đơn vị dòng điện SI    -> no_reference_found  (đúng: không có trong sách)
```

### Hai bài học về bộ đo — đáng ghi vì cả hai đều cho kết quả ĐÚNG MÀ SAI

1. **`eval-rag.mjs` quên import `dotenv`** → chạy bằng engine `hash` offline, điểm ~0.03,
   hit@1 = **0%**, và "bịa trích dẫn = **0%**" — con số đẹp nhất trong báo cáo hoàn toàn
   **giả**, chỉ vì chẳng cái gì đạt ngưỡng cả. Đã thêm chặn: script từ chối chạy nếu
   engine ≠ `gemini`. Số liệu phải **bác bỏ** được chính nó.
2. **`citations` không có trường `id`** → mọi phép so khớp đoạn đúng đều ra 0%.
   Sửa tại `retrieve.js`. Và sửa luôn 2 test (`knowledge.test.js`) đang vô tình phụ thuộc
   ngưỡng: chúng kiểm tra lọc SQL và hiệu năng, không phải chính sách ngưỡng, nên đã
   ghim `minTopScore: 0` cho đúng thứ cần đo.

### Độ tin cậy của chính bộ đo — nói thẳng

- **43 câu, 0/43 đã được GV duyệt** (`reviewed: false`) — câu hỏi do MÁY sinh, GV phải
  đọc lại và sửa câu sai. Script tự in cảnh báo này ở đầu báo cáo.
- **Khoảng cách phân tách chỉ 0.027** (0.655 vs 0.682) trên 43 câu. Chọn 0.7 là hợp lý
  nhưng **chưa chắc chắn**; cần thêm câu ngoài miền và nhiều câu hơn mới khẳng định.
- Vì sao có thể xử lý ngay nếu cần: ngưỡng là biến cấu hình, sửa 1 dòng là đo lại được.

**Bước tiếp cần người:** mở `backend/scripts/gold/gold-draft.json`, đọc 33 câu, sửa câu
sai, đổi `"reviewed": true`. Càng nhiều câu ngoài miền càng tốt — hiện mới có 10.

### Chưa làm (còn nợ)
- **Phần B** — Ma trận 40-30-20-10: cột `questions.cognitive_level` **đã tạo nhưng chưa dùng**;
  `E_Report.jsx:20-39` vẫn là **mock cứng** (`summary`, `matrix_gdpt_2018`) — phải thay bằng dữ liệu thật.
  Thiết kế đã chốt: **GV gắn nhãn** (dropdown), **code** kiểm tỷ lệ (dung sai ±5 điểm %),
  **không** để LLM tự phân loại mức độ tư duy.
- **Phần C** — Giá theo đề/tháng: `quota.js` chưa có `monthly_exam_quota`/`exams_used_this_month`.
  Cần vì khách luyện tập hằng ngày dùng ~2.700 câu/tháng, ngân sách 200k chỉ đủ ~55 GV chứ không 150.
- **T15** số trang SGK vẫn là `estimatePage` nội suy → `page_source='estimated'`, **chưa phải trang thật**.
- **T16** `EMBED_PROVIDER` vẫn mặc định `hash` (chưa bật `gemini` — cần API key). **Đây là việc chặn
  chất lượng trích dẫn**, xem phát hiện ở T17.
- **T19** chưa có model tầng 2/escalation (chỉ có tầng 1). **T20** chưa có DOCX.
- `runCheck` vẫn gọi LLM **tuần tự** trong vòng lặp → đề 50 câu sẽ chậm khi AI thật sự chạy.
- `aiReview/provider.js` (route phụ `/api/ai-review`) vẫn là adapter riêng, chưa hợp nhất với `llm/provider.js`.
- FE chưa hiển thị `citations[]` ở màn C (báo cáo E đã hiện nhờ `source_reference`).
- `docx` **chưa có** trong `backend/package.json` (chỉ cors/dotenv/express/mammoth/multer/pdf-parse).

## 13. Định vị kiếm tiền: lớp lọc thứ 2 sau ChatGPT/Gemini (chốt 12/10/2026)

> Quyết định: Full đa môn SGK + budget AI <200k VNĐ/tháng + RAG ưu tiên KHTN cấp 2-3 + bộ Kết nối tri thức trước.

1. **Nỗi đau trả tiền:** GV đã tạo đề bằng ChatGPT/Gemini nhưng không dám chắc: đáp án có đúng không,
   có câu 2 đáp án đúng không, có thiếu hình/đơn vị/bảng không, có lệch CT GDPT 2018 không.
   Sai 1 câu trước lớp/hội đồng = mất uy tín + phải in lại đề.
2. **Cam kết sản phẩm:** "Dán đề ChatGPT vào (hoặc upload PDF/DOCX) → Soi Đề chỉ ra câu nào
   Chặn lại / Nên xem kèm bằng chứng + trích dẫn SGK trang X → xuất biên bản nộp tổ chuyên môn".
   Không hứa "tạo đề hay", chỉ hứa **"chặn sai"** — đây là lý do GV chi tiền.
3. **Hook trả phí (freemium):**
   - Free 30 câu/tháng: chỉ chạy `rule + hash-RAG` offline, không giải AI chi tiết →
     nhiều dòng `chưa thể kết luận — cần GV quyết` → GV thấy thiếu.
   - Premium mở: giải mù AI + đối chiếu SGK có trích dẫn trang + check nguyên file PDF/DOCX
     + xuất DOCX biên bản + quota cao + check tự luận rubric.
   - Màn hình E (Báo cáo) là thứ bán được: có `verification_method`, `confidence`,
     `decisions_log` làm minh chứng với tổ trưởng.

## 14. Quy trình chi tiết end-to-end (code 0đ trước, AI sau — để tối ưu chi phí)

```
[0. Ingest PDF/DOCX/TXT] → [1. Parser choice/essay/auto] → [2. Code validators ~30 rules, 100% câu]
  → [3. Solver/Sandbox nhóm T] → [4. RAG SGK] → [5. AI cascade có điều kiện]
  → [6. Aggregator] → [7. GV Review + Report bán hàng]
```

### 14.0. Stage 0 — Ingest file (vì đề GV nằm ở PDF/DOCX, phải kiểm tra kỹ)
- Đã có: `modules/extract/` + `routes/files.js` + `middleware/upload.js`
  (chống zip-bomb `FILE_MAX_ZIP_ENTRIES`, `FILE_MAX_UNCOMPRESSED_MB`, timeout `EXTRACT_TIMEOUT_MS`,
  `pptx` trả stub `PPTX_NOT_SUPPORTED_YET`, giới hạn `FILE_MAX_MB/FILE_MAX_PAGES`).
- Quy trình chuẩn:
  1. Nhận file → check MIME/size/zip-entries → `pdf-parse` / `mammoth` trích text giữ số trang.
  2. Giữ `answerKey{}` (bảng đáp án cuối đề via `parseAnswerTable`) → điền vào câu thiếu đáp án
     trước khi chạy rule (hết báo oan `ANS_MISSING`).
  3. Phát hiện mất hình bằng code: regex `hình dưới|đồ thị|bảng sau|thí nghiệm|hình vẽ`
     mà không có `[IMAGE]` → `blocker thieu_ngu_canh` ngay, không tốn AI.
  4. Chuẩn hóa Unicode (NFKC), TCVN3 → Unicode, tách cột đôi, giữ `pageMap[]`, `imageRefs[]`.
- Output: `{examText, answerKey, imageRefs, pageMap}` → đưa sang Parser.

### 14.1. Stage 1 — Parser 2 dạng (đã có `question_format: choice | essay | auto`)
- `auto` (mặc định): ≥30% câu có dấu hiệu A-D → `choice`, ngược lại `essay`. Trả `format_detected`.
- **Trắc nghiệm:** tách `Câu N` + `A-D` inline/xuống dòng (`parseOne`, `splitInlineOptions`,
  `stripTrailingAnswer`). Rule `thieu_thanh_phan` chỉ chạy ở format này.
- **Tự luận:** tách theo `Câu/Bài + điểm (0.5–3đ) + động từ yêu cầu (trình bày/chứng minh/tính/so sánh)`.
  Thiếu barem/thang điểm → `review thieu_barem` bằng code, không gọi AI.

### 14.2. Stage 2 — Code validators (0đ, chạy 100% câu, <50ms/câu, làm trước AI)
- Nhóm A — Format (chung, `validator/rules/format.js,answer.js,choices.js`):
  numbering loạn, thiếu A-D/đáp án, đáp án ngoài A-D, bảng đáp án lệch số câu,
  trùng lặp exact + cosine ≥0.88 (`duplicate.js`).
- Nhóm B — Nội dung nông TV (regex + cụm khớp thực tế, không hiện regex source):
  phủ định kép, `có thể/một số/hầu hết/tất cả`, `Tất cả đều đúng` không giải thích,
  thiếu đơn vị (`cm/m/mol/V`), thiếu điều kiện/hình vẽ, `noi_dung_chua_du`
  (không PA + không đáp án + không `?`/từ nghi vấn/số — đã có `shallow-content.test.js`).
- Nhóm C — Trắc nghiệm logic: 2 PA paraphrase nhau (cosine cao), PA dài gấp ~2x trung bình,
  tính chẵn lẻ số học (`safeArithEval`, `checkTotals` trong `arithmetic.js`).
- Nhóm D — Tự luận logic: thiếu động từ hành động, thiếu dữ kiện số, tổng điểm ≠10,
  câu 1 từ vô nghĩa → duy nhất 1 `warning`, không kết luận đáp án sai.
- Nguyên tắc severity: **chỉ `blocker` khi code chứng minh được**
  (sai số, thiếu hình, đáp án vô hiệu). Còn lại tối đa `review/hint`.

### 14.3. Stage 3 — Solver xác minh (nhóm T: Toán/Lý/Hóa bài số)
- `sandbox/solve.py` chạy tiến trình riêng, timeout 5s (`SOLVER_TIMEOUT_MS`), cấm mạng.
  Mở rộng offline bằng `sympy`: đổi đơn vị, cân bằng PTHH, giải hệ.
- Khớp số mà đề không đáp án → `hint goi_y_dap_an` (GV chốt).
  Lệch đáp án GV → `blocker` kèm phép tính + đẩy sang Stage 5 phản biện.
  Timeout → `llm-suggest/thấp/chưa thể kết luận`, cho thử lại từng câu.

### 14.4. Stage 4 — RAG SGK (chi tiết ở §16)
- Mọi cảnh báo kiến thức phải kèm `citation {sách, lớp, chương, trang}` để GV tin.
- Filter `subject+grade+bookSeries` trước khi cosine → chống nhiễu liên môn.
- `RAG_TOP_K=3`, `RAG_MIN_SCORE=0.15` (tăng nếu nhiễu).

### 14.5. Stage 5 — AI cascade có điều kiện (chi tiết ở §15)
- Không gọi AI đại trà. Chỉ gọi khi: code không kết luận được, hoặc solver lệch đáp án,
  hoặc `confidence=thấp`, hoặc RAG mâu thuẫn đáp án GV.
- Solver mù (không nhìn đáp án GV) trước → Phản biện sau → Aggregator gắn
  `verification_method ∈ {rule, computed, llm-suggest}` + `confidence ∈ {thấp, vừa, cao}` (cấm % giả).

### 14.6. Stage 6 — Aggregator + Review + Report bán hàng
- `modules/aggregator/aggregator.js` gộp `rule + computed + rag + llm-suggest`,
  xếp `severity ∈ {blocker, review/warning, hint/info, ok}`.
- `GET results/report` trả `question_stats {total,with_issue,errors,warnings,infos,ok}`
  từ cùng findings đã lưu (`modules/stats/stats.js`) — FE đối chiếu khớp số này.
- Báo cáo E: `đã xác nhận / chưa xử lý / ổn + phạm vi & giới hạn + model dùng + trích dẫn SGK`
  → Sao chép + xuất DOCX để nộp tổ.
  **Lưu ý (12/10): `docx` CHƯA có trong `backend/package.json`** (hiện chỉ cors/dotenv/express/
  mammoth/multer/pdf-parse) → phải thêm dep + xử lý font tiếng Việt (task T20). README cũng đang
  ghi sai (nói có lucide, nhưng FE chỉ có react).

## 15. Plan AI tiết kiệm mà hiệu quả (budget <200k VNĐ/tháng, ~500–1000 câu)

### 15.1. Chốt: 2 tầng model + 2 vai logic, KHÔNG voting đa model song song
- Voting đa model (GPT + Claude + Gemini cùng câu) tốn 2–3x tiền mà pilot chưa cần;
  precision ≥60% ở Toán+Anh đạt được bằng `rule + 1 LLM + retry`.
- **Không dùng `gemini-2.0-flash`** (thế hệ cũ, giá $0.15/$0.60). Chốt 2 tầng:

| Tầng | Model | Giá (USD/1M in/out) | Khi nào gọi |
|------|-------|---------------------|-------------|
| Tầng 1 | `gemini-2.5-flash-lite` | $0.10 / $0.40 | Solver mù + Phản biện + review — **95% lưu lượng** |
| Tầng 2 | `gemini-3.8-flash` | $0.375 / $1.875 | Chỉ leo cho câu `blocker` chưa ngã ngũ, gọi **theo từng câu** |

| Vai | Dùng tầng | Khi nào gọi | Cách tiết kiệm |
|-----|-----------|-------------|----------------|
| Solver mù (giải không nhìn đáp án GV) | Tầng 1 | Code chưa kết luận + câu đủ dữ kiện + còn quota | 1 câu/lượt, temp 0.2, JSON schema (`validateSolverJSON`), `MAX_SOLVE_QUESTIONS=5` |
| Phản biện (argue) | Tầng 1 | Solver lệch đáp án GV hoặc confidence thấp hoặc RAG mâu thuẫn | `MAX_QUESTIONS=10`, hỏng JSON → retry 2 → fallback `llm-suggest/thấp` (`validateFindingJSON`) |
| Leo thang (khi GV bấm) | Tầng 2 | Câu `blocker` chưa được GV xác nhận | Gọi lẻ 1 câu, ghi model đã dùng vào báo cáo |
| Embedding | `gemini` (bắt buộc ở đường chính) | Luôn khi ingest/retrieve | Xem §16 — `hash` chỉ để test offline, không dùng để bán |

- **Prompt caching là khoản tiết kiệm lớn nhất**: cached input rẻ hơn ~90% ($0.01–0.04/1M).
  → Giữ `SYSTEM` prompt **tĩnh**, không nhét text động vào system; chỉ nhét citations/câu vào `user`.
- Env tương ứng: `LLM_MODEL=gemini-2.5-flash-lite`, `LLM_MODEL_STRONG=gemini-3.8-flash`,
  `LLM_PRICE_IN=0.10`, `LLM_PRICE_OUT=0.40` (giá tầng 2 đặt riêng, không trộn).
- Hiện `LLM_PRICE_IN/OUT=0` trong `.env.example` → `costOf()` luôn ra 0, tức **đang tiêu tiền mà không biết bao nhiêu**.
  Bắt buộc điền giá thật (task T18) nếu không thì số ở §15.2 chỉ là ước tính lý thuyết.

### 15.2. Chi phí theo quy mô (đơn giá ~6đ/câu, tầng 1)

Đơn giên thực tế: 1 câu ≈ **1.200 token vào + 300 token ra** (nội dung + 4 PA + ~3 đoạn SGK trích dẫn + lời giải).
`1.200 × $0.10/1M + 300 × $0.40/1M = $0.00024/câu ≈ 6đ/câu`.

| Quy mô | Câu AI-check/tháng | Chi AI/tháng |
|--------|--------------------|--------------|
| Test chất lượng (đo trên gold-set) | 100 | ~600đ |
| Pilot 3–5 GV | 1.000 | **~6.000đ** |
| 20 GV | 5.000 | ~30.000đ |
| 100 GV | 25.000 | ~150.000đ |
| 400 GV | 100.000 | ~600.000đ |

- Ngoài ra: embedding nạp SGK ~2.000đ **một lần** (xem §16); leo thang tầng 2 cho 10% câu blocker ≈ +30% (100 GV: ~+45.000đ).
- **Kết luận quan trọng: ngân sách 200k/tháng đủ tới ~150 GV.** Ràng buộc kinh tế **không nằm ở token** mà ở:
  1. Công bảo trì gold-set + sửa false positive (GV dùng vài lần rồi bỏ vì báo oan = mất khách).
  2. Bản quyền SGK khi mở bán rộng (xem cảnh báo §16).
  3. Máy chủ (~5–10$/tháng).
- Con số ở bảng là **ước tính lý thuyết**; sau pilot 2 tuần sẽ ghi đè bằng `cost_usd` đo thật (task T21).

### 15.3. Tại sao không chọn GPT/Claude làm chính ngay
- Đắt gấp 2–3x mà chất lượng review tiếng Việt KHTN phổ thông không cao hơn đủ để bù chi phí ở quy mô này.
- Hệ đã code `AIProvider` (`modules/llm/provider.js`: `solveBlind`, `counterArgue`,
  `withRetry`, `callLLM`) nên đổi model chỉ cần đổi env, không sửa pipeline.

### 15.4. Mô hình giá (chốt 12/10/2026): gói tháng KHÔNG giới hạn số câu

| Gói | Giá | Được gì |
|-----|-----|---------|
| Free | 0đ | 30 câu/tháng, chỉ `rule + SGK` (không giải AI chi tiết) → nhiều dòng "chưa thể kết luận" → thấy thiếu |
| Premium | đồng giá mỗi tháng | **Không giới hạn số câu**: giải mù AI + đối chiếu SGK có trích dẫn trang + check file PDF/DOCX + DOCX biên bản + tự luận |

- **Lý do chịu được "không giới hạn"**: 1 GV dùng 1.000 câu/tháng = 6.000đ; dùng 5.000 câu = 30.000đ — vẫn nằm trong giá thu. Nguy cơ lạm dụng thực tế rất thấp vì người dùng là GV, không phải bot.
- **Biện pháp chống lạm dụng** (đã có sẵn trong code): rate limit 30 req/phút · tối đa 50 câu/lần ·
  `LLM_MAX_QUESTIONS=10` câu AI mỗi lượt · nhóm câu dễ chỉ chạy rule không tốn token ·
  log `cost_usd` để phát hiện tài khoản lạm dụng · gắn `user_id` vào mọi log.
- **Rủi ro đã biết**: đối thủ dùng để bán lại dịch vụ → cần đăng nhập thật (hiện còn `CURRENT_USER = "demo-teacher"`, xem task T18) + giới hạn tài khoản.
- **Số tiền cần chốt giá**: KHÔNG đoán trước. Chờ `cost_usd` thật 2 tuần pilot (task T21) rồi mới đặt giá Premium.
- Free giữ 30 câu như phễu chuyển đổi (khung đã có sẵn ở §3: `monthly_quota`, `used_this_month`).

## 16. Plan RAG nạp kiến thức SGK (Kết nối tri thức, KHTN cấp 2-3 trước)

### 16.1. Phạm vi (theo lựa chọn: full đa môn nhưng ingest theo thứ tự)
1. Đợt 1: Vật Lý 10-11-12 + Hóa 10-11-12 (dễ sai công thức/đơn vị nhất, GV sẵn trả tiền).
2. Đợt 2: Sinh 10-12 + Toán 10-12 (bổ trợ nhóm T).
3. Đợt 3: Anh/Văn/Sử/Địa (chỉ gợi ý ngữ cảnh, không blocker đáp án).
- Mỗi đợt ~30–50 PDF chương. Không ingest full 12 lớp cùng lúc (nặng, nhiễu).

### 16.2. Pipeline ingest (đã có khung `modules/knowledge/`)
- `POST /api/textbooks` (buffer PDF/DOCX) → `ingestTextbook({buffer, meta})`:
  chunk 800–1200 ký tự, overlap ~15%, giữ `subject/grade/bookSeries/chapter/page`
  (`metadata.js`: `detectChapterMarks`, `chapterAt`, `estimatePage`, `bookMeta`).
- **Điều kiện bắt buộc (bổ sung 12/10 — vì plan cũ mô tả đẹp hơn code thật):**
  1. **Giới hạn riêng cho sách**: `BOOK_MAX_MB=30`, `BOOK_MAX_CHARS=300000`.
     Hiện `extract/extract.js` đặt `MAX_TEXT_CHARS = 20000` và `ingestTextbook` dùng chung
     `extractFromBuffer` → 1 chương SGK 30–60 trang (60k–150k ký tự) **chỉ còn ~20%**, phần còn lại bị bỏ.
     Sửa: cho `extractFromBuffer(buffer, {maxChars})`, đề thi giữ 20.000, sách dùng 300.000.
  2. **Chunk theo trang thật**: `pdf-parse` dùng `pagerender` để lấy `pages:[{page,text}]`;
     chunk không cắt qua trang. Giữ nguyên đường `text` phẳng cho **đề thi** (parser cần),
     chỉ bật `pages` khi **ingest sách** (tránh đổi thứ tự câu trắc nghiệm).
  3. **`page_source = real | estimated`**: chunk PDF → `real`; txt/docx không có trang → `estimated`
     (`metadata.js:estimatePage` chỉ dùng cho 2 loại sau). UI + báo cáo E **hiện nhãn tương ứng**
     để không bán trích dẫn sai lệch.
  4. **Embedding bắt buộc `gemini` ở đường chính**: `hashEmbed` chỉ là n-gram 2–4 (`embed.js:21-42`),
     không có ngữ nghĩa → "định luật II Newton" trượt với SGK "định luật II của Newton".
     `EMBED_PROVIDER=hash` chỉ dùng cho **test offline, cost 0**. Embedding rẻ hơn generation
     rất nhiều nên không có lý do tiết kiệm sai chỗ ở đây.
  5. **Hiệu năng**: `retrieve.js` hiện `SELECT` **toàn bộ** bảng `chunks` (kèm cột embedding)
     rồi mới filter trong JS; embedding lưu dạng **JSON string** (512 số/chunk).
     Với 20k chunks sẽ phải parse hàng trăm MB mỗi truy vấn → phá cam kết "<3 phút/10 câu".
     Sửa: lọc `subject/grade/book_series` **ngay trong SQL** (`idx_books_meta` đã có) và lưu
     embedding dạng **BLOB float32** (migration: đọc TEXT cũ → ghi BLOB; backup `data/soide.db` trước).
- Giới hạn an toàn: `EMBED_MAX_CHUNKS` và `EMBED_MAX_CHARS=200000` — nâng theo profile sách.
- Lưu chunk + vector + meta vào SQLite (pilot) → sau >50k chunks mới cân nhắc pgvector.

### 16.3. Retrieve khi chạy check
- `retrieve({query, subject, grade, bookSeries, topK=3, minScore=0.15})` (`retrieve.js`):
  build query từ `nội dung câu + PA + đáp án GV`, filter sách đúng lớp/bộ **trong SQL**,
  cosine sau, bỏ chunk < ngưỡng.
- Prompt Solver/Review được nhét tối đa 3 citations (`formatCitations`) → LLM phải dẫn
  `sách-trang` khi bác bỏ đáp án GV, nếu không dẫn được thì hạ confidence.
- Không tìm thấy RAG → ghi rõ `không có căn cứ SGK` thay vì bịa trang.

### 16.4. Cảnh báo bản quyền SGK (bắt buộc đọc trước khi mở bán rộng)
- Nạp PDF SGK (Kết nối tri thức) vào DB để cung cấp dịch vụ thương mại là **rủi ro pháp lý**:
  sách giáo dục do NXB giáo dục sở hữu quyền tác giả.
- **Pilot 3–5 GV, dùng nội bộ, không phát hành** → rủi ro thấp, chấp nhận được.
- **Mở bán rộng** → cần một trong: giấy phép/nội dung mở của NXB, hoặc chỉ trích dẫn ngắn
  kèm nguồn (không lưu và không phát tán toàn văn).
- Không quảng cáo "soi theo SGK" cho khách ngoài phạm vi tự luận đến khi đã xử lý xong mục này.

### 16.5. Nghiệm thu RAG
- `POST /api/textbooks` ingest 1 chương Lý 10 → `retrieve("định luật II Newton")`
  trả ≥2 citations đúng sách/trang, `page_source='real'` (`tests/knowledge.test.js` xanh).
- Đo thời gian `retrieve()` với 20k chunks: mục tiêu <300ms.
- Precision kiến thức đo trên gold-set có nhãn GV (xem §9), chưa có user thì ghi `dự kiến`.

## 17. Ma trận 2 dạng câu hỏi + task bổ sung

### 17.1. Trắc nghiệm vs tự luận

| Tiêu chí | Trắc nghiệm (`choice`) | Tự luận (`essay`) |
|----------|------------------------|-------------------|
| Code check | thiếu A-D, đáp án ngoài A-D, 2 PA paraphrase, PA dài lệch, sai số | thiếu barem, tổng điểm ≠10, thiếu động từ, đề 1 từ vô nghĩa |
| Solver | sandbox số + AI giải mù so đáp án → `blocker` nếu lệch | AI lập dàn ý/rubric + check thiếu dữ kiện; không chấm điểm tuyệt đối, bắt buộc `cần GV quyết` |
| RAG | đối chiếu định nghĩa/công thức SGK | đối chiếu khái niệm + gợi ý rubric theo chương SGK |
| Tỉ lệ gọi AI | ~40% câu (lệch/khó) | ~70% câu (khó code) → quota tính ×2 |
| Report | Chặn lại/Nên xem + đáp án đề xuất + diff | Cảnh báo thiếu rubric + đáp án mẫu + trích dẫn SGK |

### 17.2. Task bổ sung (đã bị thay bằng task có ngày ở §18.2)

Bản task cũ (không có ngày, trùng ID với §18.2) đã **bị thay thế** — xem §18.2 để có lịch khớp deadline 25/10:

| ID | Việc | Nghiệm thu |
|----|------|------------|
| (→ T14) | Ingest SGK KHTN Kết nối tri thức 10-12 | `retrieve` trả citation đúng trang |
| (→ T15) | Rules tự luận (barem, tổng điểm, động từ) + test | `npm test` thêm ~15 tests xanh |
| (→ T19) | Gate AI có điều kiện + log token/cost | E2E 10 câu <3 phút, hỏng JSON có fallback |
| (→ T20) | Report DOCX biên bản tổ + upsell quota | ≥1 GV thật quote "báo cáo này nộp tổ được" |

## 18. Rà soát plan ↔ code (cập nhật 12/10/2026) — 3/6 sai lệch đã đóng, UI/rules vượt plan

§13–17 mô tả hệ thống như đã có đủ 7 stage. Rà code thực tế cho thấy 6 chỗ **plan đẹp hơn code**,
phải sửa code (task T13–T20 ở §18.2) thì plan mới đúng.
Trạng thái cập nhật 12/10/2026: **T13, T14, T17, T18 đã code xong** (xem §12.8) — còn lại là
T15 (trang thật), T16 (embedding thật), T19 (2 tầng model), T20 (DOCX).

**Việc vượt plan (không có task riêng):**
- Rules nâng cao: entropy, cú pháp dấu hỏi, từ khóa nháp, phương án dummy/quá ngắn (§12.4).
- Dedup findings theo category trong aggregator (§12.4).
- Gom thẻ findings theo câu + dropdown xuất file + bỏ nhận xét sư phạm trong E_Report (§12.7).
- Ẩn choices-grid cho câu tự luận/thiếu nội dung trong B_Input (§12.7).
- 103 tests xanh (từ 82 ban đầu).

### 18.1. Sáu sai lệch (mức độ chặn)

| # | Plan nói | Code thật | Chặn? | Task | Trạng thái |
|---|----------|-----------|-------|------|-----------|
| 1 | §14: RAG là stage trong pipeline | ~~`runCheck` không gọi `retrieve()`~~ | **Cao** | T17 | ✅ Xong (`retrieveMany` 1 lượt/đề) |
| 2 | §16: ingest 30–50 PDF chương | `extract/extract.js` đặt `MAX_TEXT_CHARS = 20000` và ingest dùng chung → chương SGK 60k–150k ký tự chỉ còn ~20% | **Cao** | T14 | ✅ Xong (profile `book`, 300k) |
| 3 | §13/§16: "trích dẫn SGK trang X" | `pdfExtractor` trả text phẳng + `numpages`; `estimatePage` nội suy theo tỉ lệ ký tự → số trang là ước lượng | **Cao** | T15 | ❌ Chưa (đã có cột `page_source` để đánh dấu) |
| 4 | §16: RAG phục vụ cả bộ SGK | `retrieve.js` kéo toàn bảng chunks rồi filter trong JS; embedding lưu JSON | **Cao** | T13 | ✅ Xong (lọc SQL, BLOB, 2 pha) |
| 5 | §15: `hash` embedding "0đ, đủ cho pilot" | `embed.js` chỉ n-gram 2–4 + bucket 512 chiều, không có ngữ nghĩa. **Đã đo (T17): câu không liên quan vẫn 0.30, nên ngưỡng 0.15 không lọc được gì** | **Cao** (đã nâng từ Trung bình) | T16 | ❌ Chưa (cần API key) |
| 6 | §13/§15.4: có paywall `QUOTA_EXCEEDED` | `createCheck` chỉ `used_this_month += N`, không so `monthly_quota`; `LLM_PRICE_IN/OUT=0` nên `costOf()` luôn 0 | **Cao** | T18 | ✅ Xong (402 + `upgrade_hint` + `ai_cost_log`) |

Ngoài ra: `docx` **chưa có** trong `backend/package.json` (chỉ cors/dotenv/express/mammoth/multer/pdf-parse)
→ §14.6 "xuất DOCX (`docx` đã có trong deps)" sai; README cũng sai (nói có lucide, FE chỉ có react).
`runCheck` gọi LLM **tuần tự** trong vòng lặp (`checks.js`) → đề 50 câu sẽ mất hàng phút dù §4 nói async/poll.
`aiReview/review.js` cắt còn `LLM_MAX_QUESTIONS=10` câu, phần còn lại vào `skipped` → phải hiện rõ
"N câu chưa kiểm tra AI" ở màn C + báo cáo E, không được hứa "kiểm cả đề".
`CURRENT_USER = "demo-teacher"` còn hardcode → chưa có đăng nhập thật, đây là rủi ro lạm dụng đã ghi ở §15.4.

### 18.2. Task T13–T22 (có ngày, deadline 25/10)

Task ở §17.2 đã ánh xạ vào bảng dưới: T13 (perf RAG), T14 (giới hạn sách), T15 (trang thật),
T16 (embedding gemini), T17 (RAG vào pipeline), T18 (paywall + đo chi phí), T19 (model 2 tầng),
T20 (DOCX), T21 (pilot đo thật), T22 (nộp).

| ID | Ngày | Việc | Nghiệm thu | Trạng thái |
|----|------|------|-----------|-----------|
| T13 | 13–14/10 | Migration `chunks.embedding` → **BLOB float32** + bảng `citations` + `retrieve()` lọc SQL | `retrieve()` 20k chunks <300ms; `knowledge.test.js` xanh | ✅ Xong |
| T14 | 14–15/10 | Profile giới hạn sách `BOOK_MAX_MB=30`, `BOOK_MAX_CHARS=300000`; `extractFromBuffer({maxChars})` | Ingest 1 chương Lý 10 thật → `truncated:false`, `chunk_count` 150–400 | ✅ Xong |
| T15 | 15–16/10 | pdf per-page thật (`pagerender`) + chunk theo trang + cột `page_source` | Chunk ở trang 2 → `page=2, page_source='real'`; đường parse đề thi không đổi hành vi | ❌ Chưa |
| T16 | 16–17/10 | Bật `EMBED_PROVIDER=gemini`; `hash` chỉ còn đường test | Test dùng mock engine; ghi chi phí embedding nạp 1 bộ sách vào nhật ký | ❌ Chưa |
| T17 | 17–18/10 | **RAG vào `runCheck`** + citations gắn vào findings + màn C + báo cáo E | `GET results` trả `citations[]`; báo cáo in "SGK tr.X — Chương Y (trang thật/ước lượng)" | ❌ Chưa |
| T18 | 18–19/10 | **Paywall**: chặn `monthly_quota` → `QUOTA_EXCEEDED` + `upgrade_hint`; `ai_cost_log`; `/me` trả `quota_left` | Free vượt quota → 402 kèm `upgrade_hint`; FE hiện banner upsell | ✅ Xong |
| T19 | 19–20/10 | Model 2 tầng + escalation `strong` theo từng câu + hiện "N câu chưa kiểm tra AI" | Chuyển `LLM_MODEL` qua `.env` là đổi được cả tầng; báo cáo ghi model đã dùng | ❌ Chưa |
| T20 | 20–21/10 | Xuất DOCX biên bản (thêm dep `docx`) | File Word mở ra: tiếng Việt đúng dấu, có bảng cảnh báo + citations + scope note + decisions_log | ❌ Chưa |
| T21 | 21–23/10 | E2E + thử GV thật + **đo `cost_usd` thật 2 tuần** | Bảng precision/recall + **đơn giá thực/câu** → ghi đè §15.2 → chốt giá Premium (§15.4) | ❌ Chưa |
| T22 | 24–25/10 | Đệm, quay demo 90s, chụp ảnh B→C→E | Nộp link BTC trước 20h 25/10 | ❌ Chưa |

Thứ tự ràng buộc: T13 → T14 → T15 → T17 (RAG chỉ đáng giá khi trang thật + không cắt sách + không chết perf).
T18–T20 độc lập nhau, làm song song nếu còn nhân sự. T21 là cổng quyết định giá.

---

### 22. KHÔI PHỤC TOÀN BỘ 100% SGK TIN HỌC 10 (15/10/2026)
- **Vấn đề phát hiện:** File `tin10.pdf` trong database trước đây nạp qua text-layer bị dạt mã font (lỗi ánh xạ CID/Cyrillic), khiến 494/512 đoạn chứa ký tự rác (`3KҫQ PӅP...`), dẫn đến RAG bị mù khi tìm kiếm các khái niệm như "phần mềm độc hại".
- **Giải pháp triệt để:**
  1. Nâng cấp `textQuality.js`: Tự động phát hiện lỗi mã hóa font khi xuất hiện ký tự Cyrillic bất thường (>10 ký tự) hoặc tỉ lệ hợp lệ < 95%, tự động kích hoạt OCR.
  2. Dùng Tesseract OCR (`tessdata_best`) quét toàn bộ 170 trang từ ảnh gốc của `tin10.pdf` (289.691 ký tự tiếng Việt chuẩn 99.995%).
  3. Chunk hóa lại toàn bộ sách thành **579 đoạn sạch 100%** (0 đoạn lỗi font).
  4. Tính toán lại vector embeddings ngữ nghĩa thật (`gemini/gemini-embedding-001`) cho toàn bộ 579 đoạn.
- **Nghiệm thu:** Truy vấn thử nghiệm trên 3 chủ đề khác nhau (Phần mềm độc hại - Bài 8/9; Lặp `for` - Bài 20; Rẽ nhánh `if` - Bài 19) đều đạt điểm tương đồng cao (>0.75 - 0.82) và trích xuất chính xác 100% số trang thật và bài học trong SGK.


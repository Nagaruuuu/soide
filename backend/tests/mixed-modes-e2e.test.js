// E2E kiểm thử toàn diện cả 3 dạng đề (trắc nghiệm, tự luận, hỗn hợp)
// ở cả 2 chế độ: Tiêu chuẩn (standard) và Chuyên sâu (deep cross-check).
import test from "node:test";
import assert from "node:assert";
import { db, initDb } from "../src/db/db.js";
import { createCheck, runCheck, getResults } from "../src/routes/checks.js";
import { crossCheckSolution } from "../src/modules/crossCheck/crossCheck.js";

function fakeRes() {
  const r = { code: 200, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}

function cleanup(cid) {
  if (!cid) return;
  db.prepare("DELETE FROM ai_cross_checks WHERE check_id=?").run(cid);
  db.prepare("DELETE FROM ai_cost_log WHERE check_id=?").run(cid);
  db.prepare("DELETE FROM citations WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(cid);
  db.prepare("DELETE FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(cid);
  db.prepare("DELETE FROM questions WHERE check_id=?").run(cid);
  db.prepare("DELETE FROM checks WHERE id=?").run(cid);
}

function mockDeepFetch() {
  return async (url) => {
    if (String(url).includes("generativelanguage")) {
      return {
        status: 200, ok: true,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  isQuestion: true,
                  status: "solved",
                  answer: "B",
                  reasoningSummary: "Lời giải chi tiết từ Gemini.",
                  verificationMethod: "model-reasoning",
                  warnings: [],
                }),
              }],
            },
          }],
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 25 },
        }),
      };
    }
    return {
      status: 200, ok: true,
      json: async () => ({
        choices: [{
          message: {
            content: JSON.stringify({
              isQuestion: true,
              status: "solved",
              answer: "C",
              reasoningSummary: "Lời giải chi tiết từ DeepSeek (diễn đạt khác).",
              verificationMethod: "model-reasoning",
              warnings: [],
            }),
          },
        }],
        usage: { prompt_tokens: 90, completion_tokens: 22, prompt_cache_hit_tokens: 0 },
      }),
    };
  };
}

test("E2E Standard: đề hỗn hợp (2 trắc nghiệm + 1 tự luận) tự nhận diện mixed và không báo lỗi oan", async (t) => {
  initDb();
  const exam = [
    "Câu 1: Thiết bị nào sau đây là thiết bị xuất?",
    "A. Bàn phím", "B. Chuột", "C. Màn hình", "D. Máy quét",
    "Đáp án: C",
    "",
    "Câu 2: 2 + 2 bằng bao nhiêu?",
    "A. 3", "B. 4", "C. 5", "D. 6",
    "Đáp án: A",
    "",
    "Câu 3: Hãy trình bày các bước để định dạng trang giấy A4 và đặt lề trái 2,5 cm trong Microsoft Word.",
  ].join("\n");

  const cRes = fakeRes();
  createCheck({ body: { title: "Đề hỗn hợp chuẩn", subject: "Tin học", grade: "10", exam_text: exam, check_level: "standard" } }, cRes, (e) => { throw e; });
  const cid = cRes.body.check_id;
  t.after(() => cleanup(cid));

  assert.equal(cRes.body.question_format, "mixed");
  assert.equal(cRes.body.has_answer, true);

  const rRes = fakeRes();
  await runCheck({ params: { id: cid }, body: {} }, rRes, (e) => { throw e; });

  const resOut = fakeRes();
  getResults({ params: { id: cid } }, resOut, (e) => { throw e; });
  const qs = resOut.body.questions;
  assert.equal(qs.length, 3);

  // Câu 3 (tự luận trong đề hỗn hợp) KHÔNG được dính thieu_thanh_phan hay thieu_dap_an hay cau_chu
  const q3Cats = (qs[2].findings || []).map((f) => f.category);
  assert.ok(!q3Cats.includes("thieu_thanh_phan"), `tự luận bị báo oan thiếu A-D: ${q3Cats.join(",")}`);
  assert.ok(!q3Cats.includes("thieu_dap_an"), `tự luận bị báo oan thiếu đáp án: ${q3Cats.join(",")}`);
  assert.ok(!q3Cats.includes("cau_chu"), `tự luận có động từ 'trình bày' bị báo oan cau_chu: ${q3Cats.join(",")}`);
});

test("E2E Standard: đề hỗn hợp đa số tự luận (4 tự luận + 1 trắc nghiệm thiếu D) VẪN bắt được lỗi thiếu D", async (t) => {
  initDb();
  const exam = [
    "Câu 1: Hãy trình bày khái niệm phần mềm nguồn mở.",
    "Câu 2: Hãy nêu vai trò của hệ điều hành.",
    "Câu 3: Hãy giải thích cách tạo bảng trong Word.",
    "Câu 4: Hãy mô tả giao thức HTTP.",
    "Câu 5: Đâu là trình duyệt web?",
    "A. Chrome", "B. Firefox", "C. Edge",
  ].join("\n");

  const cRes = fakeRes();
  createCheck({ body: { title: "Đề 4TL + 1TN", subject: "Tin học", grade: "10", exam_text: exam, check_level: "standard" } }, cRes, (e) => { throw e; });
  const cid = cRes.body.check_id;
  t.after(() => cleanup(cid));

  assert.equal(cRes.body.question_format, "mixed");
  await runCheck({ params: { id: cid }, body: {} }, fakeRes(), (e) => { throw e; });

  const resOut = fakeRes();
  getResults({ params: { id: cid } }, resOut, (e) => { throw e; });
  const qs = resOut.body.questions;
  assert.equal(qs.length, 5);
  assert.ok(qs[4].findings.some((f) => f.category === "thieu_thanh_phan"), "câu 5 trắc nghiệm thiếu D phải bị bắt");
  assert.ok(!qs[0].findings.some((f) => f.category === "thieu_thanh_phan"), "câu 1 tự luận không bị báo thiếu A-D");
});

test("E2E Deep: tự luận không đáp án trong chế độ Chuyên sâu KHÔNG bị báo oan ai_cross_disagree", async (t) => {
  initDb();
  const keep = { ...process.env };
  const origFetch = globalThis.fetch;
  t.after(() => {
    for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
    Object.assign(process.env, keep);
    globalThis.fetch = origFetch;
  });
  process.env.DEEP_FREE_ALLOWED = "1";
  process.env.LLM_API_KEY = "test-gemini";
  process.env.LLM_PROVIDER = "gemini";
  process.env.DEEPSEEK_API_KEY = "test-deepseek";
  process.env.CROSS_CHECK_MODE = "all";
  process.env.CROSS_MAX_COST_USD = "0";
  globalThis.fetch = mockDeepFetch();

  const exam = [
    "Câu 1: Thiết bị nào là thiết bị vào?",
    "A. Bàn phím", "B. Màn hình", "C. Loa", "D. Máy chiếu",
    "Đáp án: A",
    "",
    "Câu 2: Hãy trình bày các bước đặt khổ giấy A4 trong Microsoft Word.",
  ].join("\n");

  const cRes = fakeRes();
  createCheck({ body: { title: "Deep Mixed", subject: "Tin học", grade: "10", exam_text: exam, check_level: "deep" } }, cRes, (e) => { throw e; });
  const cid = cRes.body.check_id;
  t.after(() => cleanup(cid));

  assert.equal(cRes.body.question_format, "mixed");

  const rRes = fakeRes();
  await runCheck({ params: { id: cid }, body: {} }, rRes, (e) => { throw e; });
  assert.equal(rRes.body.ai.mode, "cross-check");

  const resOut = fakeRes();
  getResults({ params: { id: cid } }, resOut, (e) => { throw e; });
  const qs = resOut.body.questions;
  assert.equal(qs.length, 2);

  // Câu 2 tự luận: 2 model gợi ý lời giải tự do khác câu chữ -> KHÔNG được báo ai_cross_disagree
  const essayCats = (qs[1].findings || []).map((f) => f.category);
  assert.ok(!essayCats.includes("ai_cross_disagree"), `câu tự luận bị báo oan ai_cross_disagree: ${essayCats.join(",")}`);
});

test("crossCheckSolution: tự luận (isEssay=true) trả ai_cross_essay_ok với severity=null khi 2 model đều giải được", () => {
  const c = crossCheckSolution({
    primary: { status: "solved", answer: "Bước 1: Mở Page Layout...", reasoningSummary: "r1" },
    secondary: { status: "solved", answer: "Vào Layout chọn Size A4...", reasoningSummary: "r2" },
    expectedAnswer: "",
    isEssay: true,
  });
  assert.equal(c.severity, null);
  assert.equal(c.category, "ai_cross_essay_ok");
});

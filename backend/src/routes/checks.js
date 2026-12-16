import { randomUUID } from "node:crypto";
import { db } from "../db/db.js";
import { detectQuestionKind, parseExamText } from "../modules/parser/parser.js";
import { parseExamWithAI, needsAiStructureParse } from "../modules/parser/aiParser.js";
import { parseAnswerTable } from "../modules/validator/rules/format.js";
import { runRules, CATEGORY_TITLES } from "../modules/rules/rules.js";
import { aggregate } from "../modules/aggregator/aggregator.js";
import { solveNumeric } from "../modules/solver/solver.js";
import { solveBlind, solveBlindBatch, counterArgue, llmConfig } from "../modules/llm/provider.js";
import { createProvider } from "../modules/aiReview/provider.js";
import { runCrossCheck } from "../modules/crossCheck/runCrossCheck.js";
import { crossCheckConfig } from "../modules/crossCheck/crossCheck.js";
import { buildQuestionStats } from "../modules/stats/stats.js";
import { reserveQuota, releaseQuota, refundQuota, ensureUser, totalCost, recordCost } from "../modules/quota/quota.js";
import { retrieveMany, ragConfig, hasAnyTextbook } from "../modules/knowledge/retrieve.js";
import { syllabusFor } from "../modules/knowledge/syllabus.js";
import { classifyCognitiveLevel, matchQuestionChapter, analyzeExamMatrix } from "../modules/matrix/cv7991.js";
import { questionTextOf } from "../modules/knowledge/attach.js";
import { mapLimit } from "../modules/util/mapLimit.js";
import { normLetter as normAnsLetter, answersMatch } from "../modules/util/answerMatch.js";
import { CURRENT_USER, authRequired, freeQuota, quotaUnlimited } from "../config.js";
import { hasValidAdminKey, reqUserId } from "../modules/auth/auth.js";

// T18/adapter: usage lấy thật từ provider. Cộng dồn vào bộ đếm của lần chạy.
function addUsage(acc, u) {
  if (!u) return;
  acc.inputTokens += u.inputTokens || 0;
  acc.outputTokens += u.outputTokens || 0;
  acc.cachedInputTokens = (acc.cachedInputTokens || 0) + (u.cachedInputTokens || 0);
  acc.latencyMs += u.latencyMs || 0;
  acc.calls += u.calls ?? 1;
  acc.batchCalls = (acc.batchCalls || 0) + (u.batchCalls || 0);
  acc.cacheHits = (acc.cacheHits || 0) + (u.cacheHits || (u.cacheHit ? 1 : 0));
  acc.retries = (acc.retries || 0) + (u.retries || 0);
  acc.rateLimited = (acc.rateLimited || 0) + (u.rateLimited || 0);
}

function calcLlmCost(u = {}, cfg = {}) {
  const inTok = u.inputTokens || 0;
  const cached = Math.min(u.cachedInputTokens || 0, inTok);
  const miss = Math.max(0, inTok - cached);
  const cachePrice = cfg.cacheHitPriceIn ?? cfg.priceIn ?? 0;
  return (miss / 1e6) * (cfg.priceIn || 0)
    + (cached / 1e6) * cachePrice
    + ((u.outputTokens || 0) / 1e6) * (cfg.priceOut || 0);
}

function extractProviderPrefix(modelStr = "") {
  const s = String(modelStr || "").trim().toLowerCase();
  const idx = s.indexOf("/");
  return idx > 0 ? s.slice(0, idx) : "";
}

function isSameProviderPair(primaryModel = "", secondaryModel = "") {
  const p = extractProviderPrefix(primaryModel);
  const s = extractProviderPrefix(secondaryModel);
  return Boolean(p && s && p === s);
}

function resolveQuestionKind(q, check) {
  const validKinds = new Set(["mcq", "true_false", "short_answer", "essay"]);
  const hasOpts = [q?.opt_a, q?.opt_b, q?.opt_c, q?.opt_d].some((o) => String(o ?? "").trim() !== "");
  if (validKinds.has(q?.question_kind)) return q.question_kind;
  if (check?.question_format === "essay") return "essay";
  const detected = detectQuestionKind(q || {});
  if (check?.question_format === "mixed" && !hasOpts && detected === "mcq") return "essay";
  return detected;
}

function isAdminRequest(req) {
  return req?.user?.role === "admin" || hasValidAdminKey(req);
}

const MAX_QUESTIONS = 50;
const VALID_GROUPS = new Set(["T", "N", "H"]);
const VALID_LEVELS = new Set(["standard", "deep"]);
const CHECK_JOB_PATCH_COLS = new Set(["status", "stage", "progress", "error_code", "message_vi", "result", "finished_at"]);

// Danh mục môn cho phép (khớp dropdown frontend, chấp nhận cả biến thể i/y tiếng Việt) — chặn tên rác kiểu "Ton".
const ALLOWED_SUBJECTS = [
  "Tin học", "Toán", "Ngữ văn", "Tiếng Anh",
  "Vật lý", "Vật lí", "Hóa học", "Lịch sử",
  "Địa lý", "Địa lí", "Sinh học", "GDCD", "Khác",
];

function premiumRequiredError() {
  const e = err("PREMIUM_REQUIRED", "Chế độ Chuyên sâu (đối chiếu chéo 2 AI) dành cho tài khoản Premium.", 402);
  e.upgrade_hint = {
    code: "PREMIUM_REQUIRED",
    plan: "premium",
    message_vi: "Nâng cấp Premium để dùng chế độ Chuyên sâu (đối chiếu chéo 2 AI).",
  };
  return e;
}

function cleanText(s, maxLen) {
  return String(s ?? "")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "") // ký tự điều khiển
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

// TODO(auth): thay bằng user từ session/JWT khi có đăng nhập thật.
// hiện tại user lấy từ server (APP_USER_ID) — xem config.js.
export { CURRENT_USER };

function err(code, message_vi, status = 400, retryable = false) {
  const e = new Error(message_vi);
  e.status = status; e.code = code; e.retryable = retryable;
  return e;
}

// Chặn IDOR: mọi thao tác trên check phải thuộc về user hiện tại.
export function getOwnedCheck(id, userId = CURRENT_USER) {
  const check = db.prepare("SELECT * FROM checks WHERE id=? AND user_id=?").get(id, userId);
  if (!check) throw err("NOT_FOUND", "Không tìm thấy lần kiểm tra.", 404);
  return check;
}

export function listChecks(req, res, next) {
  try {
    const userId = reqUserId(req);
    const rows = db.prepare("SELECT id,title,subject,grade,book_series,level_expect,group_kind,has_answer,question_format,status,created_at,(SELECT COUNT(*) FROM questions WHERE check_id=checks.id) AS question_count FROM checks WHERE user_id=? ORDER BY created_at DESC LIMIT 50").all(userId);
    res.json({ checks: rows });
  } catch (e) { next(e); }
}

export function createCheck(req, res, next) {
  try {
    const userId = reqUserId(req);
    const { title = "Bài kiểm tra", subject = "Toán", grade = "", book_series = "", level_expect = "", check_level = "", group_kind = "", exam_text = "", questions = [], has_answer = "auto", question_format = "auto" } = req.body ?? {};
    // Làm sạch tên đề/môn/lớp: chống tên rác, ký tự điều khiển, chuỗi quá dài
    const cleanTitle = cleanText(title, 120) || "Bài kiểm tra";
    const cleanSubject = cleanText(subject, 30) || "Toán";
    const cleanBookSeries = cleanText(book_series, 80);
    if (!ALLOWED_SUBJECTS.some((s) => s.toLowerCase() === cleanSubject.toLowerCase())) {
      throw err("BAD_SUBJECT", `Môn không hợp lệ. Chọn trong: ${ALLOWED_SUBJECTS.join(", ")}.`, 400);
    }
    if (exam_text != null && typeof exam_text !== "string") {
      throw err("BAD_REQUEST", "exam_text phải là chuỗi văn bản.", 400);
    }
    if (questions != null && !Array.isArray(questions)) {
      throw err("BAD_REQUEST", "questions phải là mảng câu hỏi.", 400);
    }
    if (Array.isArray(questions) && questions.some((q) => !q || typeof q !== "object" || Array.isArray(q))) {
      throw err("BAD_REQUEST", "Mỗi phần tử trong questions phải là đối tượng câu hỏi hợp lệ.", 400);
    }
    let group;
    if (group_kind != null && String(group_kind).trim() !== "") {
      const gk = String(group_kind).trim().toUpperCase();
      if (!VALID_GROUPS.has(gk)) {
        throw err("BAD_REQUEST", "group_kind phải là T, N hoặc H.", 400);
      }
      group = gk;
    } else {
      group = guessGroup(cleanSubject);
    }
    // check_level từ FE (standard|deep): lưu vào level_expect để run dùng
    const rawLevel = check_level || level_expect || "standard";
    const level = typeof rawLevel === "string" ? rawLevel.trim().toLowerCase() : "";
    if (!VALID_LEVELS.has(level)) {
      throw err("BAD_REQUEST", "Mức thẩm định không hợp lệ (chỉ nhận 'standard' hoặc 'deep').", 400);
    }

    const cleanGrade = cleanText(grade, 20);
    const examLen = typeof exam_text === "string" ? exam_text.length : 0;
    const qsLen = Array.isArray(questions) ? JSON.stringify(questions).length : 0;
    if (examLen > 20_000 || (!req?._fromAiParser && qsLen > 20_000)) {
      throw err("INPUT_TOO_LONG", "Nội dung quá dài (tối đa ~20.000 ký tự). Hãy chia nhỏ.", 413);
    }

    let parsed = questions;
    if (exam_text && (!questions || questions.length === 0)) {
      parsed = parseExamText(exam_text);
    }
    // Bổ sung đáp án từ bảng đáp án cuối đề cho cả parser thường lẫn aiParser (chỉ điền vào câu đang trống).
    if (exam_text && Array.isArray(parsed) && parsed.length > 0) {
      const ansKey = parseAnswerTable(exam_text);
      if (ansKey && Object.keys(ansKey).length > 0) {
        parsed.forEach((q, idx) => {
          if (String(q.expected_answer ?? "").trim()) return;
          const k = q.ord != null ? String(q.ord) : String(idx + 1);
          if (ansKey[k]) q.expected_answer = ansKey[k];
        });
      }
    }
    if (!parsed || parsed.length === 0) throw err("INPUT_EMPTY", "Chưa tách được câu hỏi nào. Hãy kiểm tra định dạng A/B/C/D.", 400);
    if (parsed.length > MAX_QUESTIONS) throw err("INPUT_TOO_LONG", `Tối đa ${MAX_QUESTIONS} câu/lần.`, 413);

    const u = ensureUser(userId);
    const userUnlimited = String(u.plan || "free").toLowerCase() === "premium" || quotaUnlimited();
    const deepLocked = authRequired() && !userUnlimited && !isAdminRequest(req) && process.env.DEEP_FREE_ALLOWED !== "1";
    if (level === "deep" && deepLocked) {
      throw premiumRequiredError();
    }

    const id = randomUUID();
    // has_answer: true | false | "auto" (mặc định). auto: <30% câu (hoặc câu trắc nghiệm trong đề hỗn hợp) có đáp án -> coi như không có.
    const choiceQs = parsed.filter((q) => [q.opt_a, q.opt_b, q.opt_c, q.opt_d].some((o) => String(o ?? "").trim() !== ""));
    const optCount = choiceQs.length;
    const detectedFormat = optCount === 0 ? "essay" : (optCount === parsed.length ? "choice" : "mixed");
    const format = question_format === "auto" || question_format == null
      ? detectedFormat
      : (question_format === "essay" ? "essay" : (question_format === "mixed" ? "mixed" : "choice"));
    const ansTarget = format === "mixed" && choiceQs.length ? choiceQs : parsed;
    const answeredCount = ansTarget.filter((q) => String(q.expected_answer ?? "").trim() !== "").length;
    const detectedHasAnswer = ansTarget.length > 0 && answeredCount / ansTarget.length >= 0.3;
    const hasAnswer = has_answer === "auto" || has_answer == null
      ? detectedHasAnswer
      : has_answer === true || has_answer === 1 || has_answer === "true";

    const preReserved = Math.max(0, Math.floor(Number(req?._preReservedQuota || 0)));
    let quota;
    db.exec("BEGIN IMMEDIATE");
    try {
      // T18 paywall: đặt chỗ quota nguyên tử trong transaction tạo đề (không có khe TOCTOU).
      if (preReserved > 0) {
        if (parsed.length > preReserved) {
          quota = reserveQuota(parsed.length - preReserved, userId);
        } else {
          if (parsed.length < preReserved) releaseQuota(preReserved - parsed.length, userId);
          const cur = db.prepare("SELECT plan, monthly_quota, used_this_month FROM users WHERE id=?").get(userId);
          const isPrem = String(cur?.plan || "free").toLowerCase() === "premium" || quotaUnlimited();
          const qLim = Number(cur?.monthly_quota ?? freeQuota());
          const qUsed = Number(cur?.used_this_month ?? 0);
          quota = { ok: true, plan: isPrem ? "premium" : (cur?.plan || "free"), quota_left: isPrem ? null : Math.max(0, qLim - qUsed), unlimited: isPrem };
        }
      } else {
        quota = reserveQuota(parsed.length, userId);
      }
      db.prepare("INSERT INTO checks(id,user_id,title,subject,grade,book_series,level_expect,group_kind,has_answer,question_format,quota_charged,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .run(id, userId, cleanTitle, cleanSubject, cleanGrade, cleanBookSeries || null, level, group, hasAnswer ? 1 : 0, format, parsed.length, "created", new Date().toISOString());
      const qins = db.prepare("INSERT INTO questions(id,check_id,ord,content,opt_a,opt_b,opt_c,opt_d,expected_answer,explanation,question_kind) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
      parsed.forEach((q, i) => qins.run(randomUUID(), id, i + 1, q.content ?? "", q.opt_a ?? "", q.opt_b ?? "", q.opt_c ?? "", q.opt_d ?? "", q.expected_answer ?? "", q.explanation ?? "", q.question_kind || detectQuestionKind(q)));
      db.exec("COMMIT");
      if (req && preReserved > 0) req._preReservedSettled = true;
    } catch (txErr) {
      try { db.exec("ROLLBACK"); } catch {}
      throw txErr;
    }
    res.json({ check_id: id, question_count: parsed.length, group_kind: group, book_series: cleanBookSeries || null, level_expect: level, has_answer: hasAnswer, answer_detected: detectedHasAnswer, question_format: format, format_detected: detectedFormat, quota_left: quota.unlimited ? null : quota.quota_left });
  } catch (e) { next(e); }
}

// Endpoint wrapper cho POST /api/checks: khi khách chọn Chế độ Chuyên sâu ("deep") và có exam_text,
// dùng AI phân tích cấu trúc đề trước để tách đúng câu hỏi và sửa lỗi ngắt dòng PDF.
export async function createCheckWithAI(req, res, next) {
  let preReserved = 0;
  let userId = null;
  try {
    const b = req.body ?? {};
    userId = reqUserId(req);
    if (b.exam_text != null && typeof b.exam_text !== "string") {
      throw err("BAD_REQUEST", "exam_text phải là chuỗi văn bản.", 400);
    }
    const rawLevel = b.check_level || b.level_expect || "standard";
    const level = typeof rawLevel === "string" ? rawLevel.trim().toLowerCase() : "";
    if (!VALID_LEVELS.has(level)) {
      throw err("BAD_REQUEST", "Mức thẩm định không hợp lệ (chỉ nhận 'standard' hoặc 'deep').", 400);
    }
    const cleanSubject = cleanText(b.subject, 30) || "Toán";
    if (!ALLOWED_SUBJECTS.some((s) => s.toLowerCase() === cleanSubject.toLowerCase())) {
      throw err("BAD_SUBJECT", `Môn không hợp lệ. Chọn trong: ${ALLOWED_SUBJECTS.join(", ")}.`, 400);
    }
    const hasExamText = typeof b.exam_text === "string" && b.exam_text.trim().length > 0;
    const noPreParsed = !Array.isArray(b.questions) || b.questions.length === 0;
    if (level === "deep" && hasExamText && noPreParsed && b.exam_text.length <= 20_000) {
      // Kiểm tra quyền Premium & đặt chỗ quota ước lượng TRƯỚC khi gọi LLM phân tích đề
      const u = ensureUser(userId);
      const isUnlimited = String(u.plan || "free").toLowerCase() === "premium" || quotaUnlimited();
      const deepLocked = authRequired() && !isUnlimited && !isAdminRequest(req) && process.env.DEEP_FREE_ALLOWED !== "1";
      if (deepLocked) {
        throw premiumRequiredError();
      }
      const roughParsed = parseExamText(b.exam_text);
      const estCount = Math.max(1, Math.min(MAX_QUESTIONS, roughParsed.length || 1));
      reserveQuota(estCount, userId);
      preReserved = estCount;
      req._preReservedQuota = preReserved;
      req._preReservedSettled = false;

      const cfg = llmConfig();
      const parseGate = needsAiStructureParse(b.exam_text, roughParsed);
      if (cfg.hasKey && parseGate.needed) {
        const aiQuestions = await parseExamWithAI(b.exam_text, {
          subject: b.subject || "",
          questionFormat: b.question_format || "auto",
          cfg,
          onUsage: (uUse) => {
            if (!uUse) return;
            const costUSD = calcLlmCost(uUse, cfg);
            recordCost({
              checkId: null,
              userId,
              model: `${cfg.provider}/${cfg.model}`,
              inputTokens: uUse.inputTokens || 0,
              outputTokens: uUse.outputTokens || 0,
              cachedTokens: uUse.cachedInputTokens || 0,
              costUSD,
              cacheHits: uUse.cacheHits || 0,
              retries: uUse.retries || 0,
              rateLimited: uUse.rateLimited || 0,
            });
          },
        });
        if (aiQuestions && aiQuestions.length > 0) {
          req.body = { ...b, questions: aiQuestions };
          req._fromAiParser = true;
        }
      }
    }
    return createCheck(req, res, (errCreate) => {
      if (preReserved > 0 && !req._preReservedSettled && userId) {
        try { releaseQuota(preReserved, userId); } catch {}
        req._preReservedSettled = true;
      }
      next(errCreate);
    });
  } catch (e) {
    if (preReserved > 0 && !req?._preReservedSettled && userId) {
      try { releaseQuota(preReserved, userId); } catch {}
    }
    next(e);
  }
}

const activeCheckRuns = new Set();
const activeCheckUsers = new Map();
const activePipelinePromises = new Set();
let activeGlobalSlots = 0;
const globalSlotWaiters = [];

function getCheckJobConcurrency() {
  const n = Number(process.env.CHECK_JOB_CONCURRENCY || 3);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 3;
}

function getMaxActiveJobsPerUser() {
  const n = Number(process.env.MAX_ACTIVE_JOBS_PER_USER || 2);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 2;
}

function countActiveForUser(userId) {
  const activeIds = new Set();
  for (const r of db.prepare("SELECT check_id FROM check_jobs WHERE user_id=? AND status IN ('queued','processing')").all(userId)) {
    activeIds.add(r.check_id);
  }
  for (const [cid, owner] of activeCheckUsers) {
    if (owner === userId) activeIds.add(cid);
  }
  return activeIds.size;
}

function acquireGlobalSlot() {
  const limit = getCheckJobConcurrency();
  if (activeGlobalSlots < limit) {
    activeGlobalSlots++;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    globalSlotWaiters.push(resolve);
  });
}

function releaseGlobalSlot() {
  if (globalSlotWaiters.length > 0 && activeGlobalSlots <= getCheckJobConcurrency()) {
    const next = globalSlotWaiters.shift();
    next();
  } else {
    activeGlobalSlots = Math.max(0, activeGlobalSlots - 1);
  }
}

export async function runCheckPipeline({ id, userId = CURRENT_USER, criteria = [], force = false, only_ord = null, onProgress = null } = {}) {
  void criteria;
  if (activeCheckRuns.has(id)) {
    throw err("CHECK_ALREADY_RUNNING", "Đề này đang được thẩm định, vui lòng đợi phiên chạy hiện tại hoàn tất.", 409, true);
  }
  activeCheckRuns.add(id);
  activeCheckUsers.set(id, userId);
  let p;
  p = (async () => {
    await acquireGlobalSlot();
    try {
      return await runCheckPipelineLocked({ id, userId, force, only_ord, onProgress });
    } finally {
      releaseGlobalSlot();
    }
  })().finally(() => {
    activeCheckRuns.delete(id);
    activeCheckUsers.delete(id);
    activePipelinePromises.delete(p);
  });
  activePipelinePromises.add(p);
  return p;
}

async function runCheckPipelineLocked({ id, userId = CURRENT_USER, force = false, only_ord = null, onProgress = null } = {}) {
  const check = getOwnedCheck(id, userId);
  onProgress?.({ stage: "Đang đọc đề & đối chiếu SGK", progress: 10 });
  let questions = db.prepare("SELECT * FROM questions WHERE check_id=? ORDER BY ord").all(id);
  if (only_ord != null) questions = questions.filter((q) => q.ord === Number(only_ord));
  if (!force) {
    // Chỉ coi là đã xong khi đã có findings VÀ không kẹt ở trạng thái Phase 2 'pending'
    const doneIds = new Set(db.prepare("SELECT DISTINCT q.id AS qid FROM questions q JOIN findings f ON f.question_id=q.id WHERE q.check_id=? AND (q.ai_checked=1 OR (q.ai_skip_reason IS NOT NULL AND q.ai_skip_reason!='pending'))").all(id).map((r) => r.qid));
    const pending = questions.filter((q) => !doneIds.has(q.id));
    if (!pending.length) {
      if (check.status !== "done" || !check.matrix_summary) {
        const syllabus = syllabusFor(check.subject, check.grade, check.book_series || "");
        const allQsNow = db.prepare("SELECT * FROM questions WHERE check_id=? ORDER BY ord").all(id);
        const updQMeta = db.prepare("UPDATE questions SET cognitive_level=?, question_kind=?, chapter_no=? WHERE id=?");
        const enriched = allQsNow.map((q) => {
          const cog = q.cognitive_level || classifyCognitiveLevel(q);
          const qk = q.question_kind || detectQuestionKind(q);
          const ch = q.chapter_no != null ? { chapter_no: q.chapter_no } : matchQuestionChapter(q, syllabus);
          const cno = ch ? ch.chapter_no : null;
          updQMeta.run(cog, qk, cno, q.id);
          return { ...q, cognitive_level: cog, question_kind: qk, chapter_no: cno };
        });
        const matrixSummary = analyzeExamMatrix(enriched, check, syllabus);
        db.prepare("UPDATE checks SET status='done', quota_charged=0, matrix_summary=? WHERE id=?").run(JSON.stringify(matrixSummary), id);
      } else if (Number(check.quota_charged || 0) > 0) {
        db.prepare("UPDATE checks SET quota_charged=0 WHERE id=? AND status='done'").run(id);
      }
      const n = db.prepare("SELECT COUNT(*) AS c FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").get(id).c;
      return { check_id: id, status: "done", finding_count: n, elapsed_ms: 0 };
    }
    questions = pending;
    for (const q of questions) db.prepare("DELETE FROM findings WHERE question_id=?").run(q.id);
  } else if (only_ord == null) {
    db.prepare("DELETE FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(id);
  } else {
    const qids = questions.map((q) => q.id);
    for (const qid of qids) db.prepare("DELETE FROM findings WHERE question_id=?").run(qid);
  }
  // T17: xoá trích dẫn SGK cũ của các câu sắp chạy lại, để không còn dữ liệu cũ.
  for (const q of questions) {
    db.prepare("DELETE FROM citations WHERE question_id=?").run(q.id);
    db.prepare("DELETE FROM ai_cross_checks WHERE question_id=?").run(q.id);
  }
  const started = Date.now();
  const finsIns = db.prepare("INSERT INTO findings(id,question_id,severity,category,evidence,expected_answer,suggested_answer,fix_suggestion,confidence,verification_method,status,source_reference) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)");
  const delFins = db.prepare("DELETE FROM findings WHERE question_id=?");
  const setAi = db.prepare("UPDATE questions SET ai_checked=?, ai_skip_reason=? WHERE id=?");
  let count = 0;
  const writeFindings = (q, list) => {
    for (const f of list) {
      finsIns.run(randomUUID(), q.id, f.severity, f.category, f.evidence, f.expected_answer ?? "", f.suggested_answer ?? "", f.fix_suggestion ?? "", f.confidence ?? "vừa", f.verification_method ?? "rule", "pending", f.source_reference ?? null);
      count++;
    }
  };
  const deep = check.level_expect === "deep";
  const allQs = db.prepare("SELECT * FROM questions WHERE check_id=? ORDER BY ord").all(id);
  const cfg = llmConfig();
  // A: ngân sách câu được gọi AI mỗi lần chạy. Thay cho `deepArgueLeft=10` cứng:
  // số 10 khiến đề 50 câu bị bỏ sót 40 câu mà không nói với GV.
  const aiBudget = Number(process.env.AI_MAX_QUESTIONS_PER_RUN || 20);
  const deepCfg = deep ? crossCheckConfig() : null;
  const effectiveAiBudget = deep ? (deepCfg?.deepMaxQuestions || 50) : aiBudget;
  const llmConc = Number(process.env.LLM_CONCURRENCY || 4);
  const solverConc = Number(process.env.SOLVER_CONCURRENCY || 4);
  // T18 + adapter: đếm usage THẬT (input/output tokens + số lượt gọi + độ trễ).
  const usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, latencyMs: 0, calls: 0, batchCalls: 0, cacheHits: 0, retries: 0, rateLimited: 0 };

  // ---- T17 + PHA 1 chạy SONG SONG: RAG retrieveMany ∥ rules + solver Python ----
  // Fail-soft: lỗi RAG KHÔNG được làm hỏng cả đợt — thiếu sách/timeout/embedding
  // hỏng thì câu đó chỉ không có trích dẫn, các rule/solver vẫn chạy như cũ.
  let ragOn = ragConfig().inPipeline;
  let ragTruncated = false;
  const citationsByQ = new Map();
  const ragPromise = (async () => {
    if (!ragOn || !questions.length) return;
    try {
      if (!hasAnyTextbook(check.user_id)) {
        ragOn = false;
      } else {
        const items = questions.map((q) => ({ key: q.id, text: questionTextOf(q) }));
        const ragAbort = new AbortController();
        const ragTimer = setTimeout(() => ragAbort.abort(), ragConfig().timeoutMs);
        let res;
        try {
          res = await retrieveMany({
            items, subject: check.subject, grade: check.grade, bookSeries: check.book_series,
            userId: check.user_id,
            embedCfg: { signal: ragAbort.signal },
          });
        } finally {
          clearTimeout(ragTimer);
        }
        for (const [k, v] of res) {
          if (v?.truncated) ragTruncated = true;
          if (v?.status === "found" && v.citations?.length) citationsByQ.set(k, v.citations);
        }
        const cinIns = db.prepare("INSERT INTO citations(id,question_id,ord,textbook_id,title,chapter,page,page_source,score,content,text_source,at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)");
        const now = new Date().toISOString();
        for (const q of questions) {
          const list = citationsByQ.get(q.id) || [];
          list.forEach((c, cIdx) => {
            cinIns.run(randomUUID(), q.id, cIdx + 1, c.textbook_id || null, c.title || "", c.chapter || null, c.page ?? null, c.page_source || "estimated", c.score ?? null, c.content || "", c.text_source || null, now);
          });
        }
      }
    } catch (e) {
      ragOn = false;
      console.error("[rag] bỏ qua RAG trong pipeline:", e?.code || e?.message || e);
    }
  })();

  // ================= PHA 1: rules + solver (chạy song song cùng RAG) =================
  const phase1Items = questions.map((q) => {
    const ruleFindings = runRules(q, check, allQs);
    return {
      q,
      ruleFindings,
      missingAnswer: ruleFindings.some((f) => f.category === "thieu_dap_an"),
      noAnswer: ruleFindings.some((f) => f.category === "khong_kem_dap_an"),
      myCitations: null,
      isInsufficient: ruleFindings.some((f) => f.category === "noi_dung_chua_du" || f.category === "khong_phai_cau_hoi"),
      solver: null,
      solverNote: null,
    };
  });

  // Gom finding thiếu đáp án / không kèm đáp án: chỉ báo 1 lần tổng hợp thay vì lặp lại ở mọi câu.
  for (const cat of ["thieu_dap_an", "khong_kem_dap_an"]) {
    const matched = phase1Items.filter((it) => it.ruleFindings.some((f) => f.category === cat));
    if (matched.length > 1) {
      const ords = matched.map((it) => it.q.ord ?? "?").slice(0, 8);
      const listTxt = matched.length > 8 ? `Câu ${ords.join(", ")}...` : `Câu ${ords.join(", ")}`;
      const firstFinding = matched[0].ruleFindings.find((f) => f.category === cat);
      if (firstFinding) {
        firstFinding.evidence = cat === "thieu_dap_an"
          ? `Có ${matched.length}/${phase1Items.length} câu chưa nhập đáp án dự kiến (${listTxt}) nên không đối chiếu được.`
          : `Đề không kèm đáp án cho ${matched.length}/${phase1Items.length} câu (chế độ chỉ soi cấu trúc & gợi ý đáp án).`;
      }
      for (let i = 1; i < matched.length; i++) {
        matched[i].ruleFindings = matched[i].ruleFindings.filter((f) => f.category !== cat);
        if (matched[i].ruleFindings.length === 0) {
          matched[i].ruleFindings.push({
            severity: "ok",
            category: "on",
            title: CATEGORY_TITLES.on,
            evidence: "Chưa phát hiện vấn đề trong phạm vi rules lõi chung.",
            fix_suggestion: "",
            verification_method: "rule",
            confidence: "vừa",
            expected_answer: matched[i].q.expected_answer,
            suggested_answer: "",
          });
        }
      }
    }
  }

  const solverPromise = mapLimit(
    phase1Items.filter((it) => !it.isInsufficient && check.group_kind === "T"),
    solverConc,
    async (it) => {
      const r = await solveNumeric(it.q).catch((e) => ({ value: null, steps: "", method: "computed", error: e }));
      it.solver = r;
      if (r?.error?.code === "SOLVER_TIMEOUT") {
        it.solverNote = { status: "fallback", confidence: "thấp", note: "solver timeout — chưa thể kết luận" };
      }
    }
  );
  await Promise.all([ragPromise, solverPromise]);
  for (const it of phase1Items) {
    it.myCitations = citationsByQ.get(it.q.id) || null;
  }
  // Ghi kết quả pha 1 vào DB TRƯỚC khi gọi AI: nếu pha 2 lỗi/timeout thì câu nào
  // đã có kết luận vẫn còn, thay vì mất trắng cả đợt.
  for (const it of phase1Items) {
    writeFindings(it.q, aggregate(it.q, check, it.ruleFindings, { solver: it.solver, llm: it.solverNote, citations: it.myCitations }));
    setAi.run(0, "pending", it.q.id);
  }
  const phase1Ms = Date.now() - started;
  onProgress?.({ stage: "Đã kiểm tra rules + solver", progress: 45 });

  // ================= PHA 2: AI (I/O chậm, chạy SONG SONG, có ngân sách câu) =================
  const hasAns = Number(check.has_answer ?? 1) !== 0;
  let candidates = [];
  let deepSummary = null;
  let deepCrossUsed = false;
  let sgkVerifyCostUSD = 0;

  // Chế độ Chuyên sâu: 2 model KHÁC NHAU giải MÙ cho mọi câu (trừ câu thiếu dữ liệu).
  // Nếu chỉ cấu hình cùng 1 model (VD cả primary và secondary đều là deepseek-chat), hạ về 1 model để tránh gọi lặp vô ích.
  const isDistinctModels = deepCfg?.primary?.provider !== deepCfg?.secondary?.provider
    || deepCfg?.primary?.model !== deepCfg?.secondary?.model;
  const deepCrossReady = deep && deepCfg?.mode !== "off"
    && isDistinctModels
    && Boolean(deepCfg?.primary?.apiKey || deepCfg?.primary?.provider === "mock")
    && Boolean(deepCfg?.secondary?.hasKey || deepCfg?.secondary?.provider === "mock");
  if (deepCrossReady) {
    let primaryProvider, secondaryProvider, adjudicatorProvider = null;
    try {
      primaryProvider = createProvider(deepCfg.primary);
      secondaryProvider = createProvider(deepCfg.secondary);
      if (deepCfg.adjudicator?.hasKey) adjudicatorProvider = createProvider(deepCfg.adjudicator);
    } catch (e) {
      console.error("[cross-check] không tạo được provider, hạ về 1 model:", e?.code || e?.message || e);
      primaryProvider = null;
    }
    if (primaryProvider && secondaryProvider) {
      deepCrossUsed = true;
      const skipFindingQids = new Set(phase1Items
        .filter((it) => {
          if (it.ruleFindings.some((f) => f.category === "dap_an_sai" && f.severity === "blocker")) return true;
          if (check.group_kind === "T" && it.solver && typeof it.solver.value === "number" && !it.solver.unavailable) {
            const expNorm = normAnsLetter(it.q.expected_answer);
            if (it.solver.matchLetter && expNorm && it.solver.matchLetter !== expNorm) return true;
          }
          return false;
        })
        .map((it) => it.q.id));
      const skipSolverProven = process.env.DEEP_SKIP_SOLVER_PROVEN === "1";
      const solverProvenNoCites = skipSolverProven
        ? new Set(phase1Items
          .filter((it) => !it.isInsufficient && skipFindingQids.has(it.q.id) && !(Array.isArray(it.myCitations) && it.myCitations.length > 0))
          .map((it) => it.q.id))
        : new Set();
      for (const it of phase1Items) {
        if (it.isInsufficient) setAi.run(0, "khong_du_du_lieu", it.q.id);
        else if (solverProvenNoCites.has(it.q.id)) setAi.run(0, "khong_can_ai", it.q.id);
      }
      const eligible = phase1Items.filter((it) => !it.isInsufficient && !solverProvenNoCites.has(it.q.id));
      const selected = eligible.slice(0, effectiveAiBudget);
      const citationsMap = new Map(selected.map((it) => [it.q.id, it.myCitations]));
      const codeMap = new Map(selected.map((it) => [it.q.id, it.solver]));
      const sgkVerifyUsage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, latencyMs: 0, calls: 0 };
      const verifySgkOnMatch = (!adjudicatorProvider && cfg.hasKey)
        ? async ({ question, primary, citations }) => {
          const out = await counterArgue(question, primary?.answer || "", citations);
          if (out?.usage) addUsage(sgkVerifyUsage, out.usage);
          if (!out || out.status || out.severity === "ok" || out.category === "dap_an_dung") return null;
          return out;
        }
        : null;
      onProgress?.({ stage: "Đang đối chiếu chéo 2 model", progress: 60 });
      let x;
      try {
        x = await runCrossCheck({
          questions: selected.map((it) => it.q),
          scope: { subject: check.subject, grade: check.grade, bookSeries: check.book_series, questionType: check.question_format },
          primaryProvider,
          secondaryProvider,
          primaryCfg: deepCfg.primary,
          secondaryCfg: deepCfg.secondary,
          citationsByQuestion: citationsMap,
          codeResultByQuestion: codeMap,
          adjudicatorProvider,
          adjudicatorCfg: deepCfg.adjudicator,
          adjudicatorMax: deepCfg.adjudicatorMax,
          concurrency: deepCfg.concurrency,
          maxCostUSD: deepCfg.maxCostUSD,
          skipFindingQuestionIds: skipFindingQids,
          ...(verifySgkOnMatch ? { verifySgkOnMatch } : {}),
        });
      } catch (e) {
        console.error("[cross-check] lỗi cả đợt, hạ về 1 model:", e?.code || e?.message || e);
        deepCrossUsed = false;
        x = null;
      }
      if (x) {
        const crossIns = db.prepare("INSERT INTO ai_cross_checks(id,question_id,check_id,primary_model,secondary_model,primary_status,primary_answer,primary_reasoning,secondary_status,secondary_answer,secondary_reasoning,expected_answer,code_answer,verdict,severity,evidence,adjudicator_model,adjudicator_verdict,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
        const byId = new Map(phase1Items.map((it) => [it.q.id, it]));
        for (const row of x.rows) {
          const it = byId.get(row.question.id);
          if (!it) continue;
          const p = row.primary || {};
          const s = row.secondary || {};
          crossIns.run(
            randomUUID(), it.q.id, id,
            x.models.primary || "", x.models.secondary || "",
            p.status || null, p.answer == null ? null : String(p.answer), p.reasoningSummary || "",
            s.status || null, s.answer == null ? null : String(s.answer), s.reasoningSummary || "",
            it.q.expected_answer || "", it.solver?.matchLetter || null,
            row.cross?.verdict || "needs_review", row.cross?.severity || null, row.cross?.evidence || "",
            row.adjudication ? (x.models.adjudicator || "") : null, row.adjudication?.verdict || null,
            new Date().toISOString()
          );
          delFins.run(it.q.id);
          writeFindings(it.q, aggregate(it.q, check, it.ruleFindings, {
            solver: it.solver,
            llm: null,
            cross: row.finding,
            aiQuestionValid: row.aiQuestionValid,
            citations: it.myCitations,
          }));
          const anySolution = Boolean(row.primary || row.secondary);
          setAi.run(anySolution ? 1 : 0, anySolution ? null : "loi_ai", it.q.id);
        }
        // Câu cả 2 model đều lỗi hoặc bị dừng giữa đợt: ghi lý do, không âm thầm coi là đã kiểm.
        const seen = new Set(x.rows.map((r) => r.question.id));
        for (const it of selected) {
          if (!seen.has(it.q.id)) setAi.run(0, x.stopped ? "dung_do_luong" : "loi_ai", it.q.id);
        }
        // Câu ngoài ngân sách: ghi lý do rõ ràng, không âm thầm bỏ.
        for (const it of eligible.slice(effectiveAiBudget)) setAi.run(0, "het_ngan_sach_ai", it.q.id);
        addUsage(usage, x.usage.primary);
        addUsage(usage, x.usage.secondary);
        addUsage(usage, x.usage.adjudicator);
        if (sgkVerifyUsage.calls > 0) {
          addUsage(usage, sgkVerifyUsage);
          sgkVerifyCostUSD = calcLlmCost(sgkVerifyUsage, cfg);
          recordCost({
            checkId: id, userId: check.user_id, model: `${cfg.provider}/${cfg.model}`,
            inputTokens: sgkVerifyUsage.inputTokens, outputTokens: sgkVerifyUsage.outputTokens,
            cachedTokens: sgkVerifyUsage.cachedInputTokens, costUSD: sgkVerifyCostUSD,
            cacheHits: sgkVerifyUsage.cacheHits || 0, retries: sgkVerifyUsage.retries || 0, rateLimited: sgkVerifyUsage.rateLimited || 0,
          });
        }
        recordCost({
          checkId: id, userId: check.user_id, model: x.models.primary || "primary",
          inputTokens: x.usage.primary.inputTokens, outputTokens: x.usage.primary.outputTokens,
          cachedTokens: x.usage.primary.cachedInputTokens, costUSD: x.usage.primary.costUSD,
          cacheHits: x.usage.primary.cacheHits || 0, retries: x.usage.primary.retries || 0, rateLimited: x.usage.primary.rateLimited || 0,
        });
        recordCost({
          checkId: id, userId: check.user_id, model: x.models.secondary || "secondary",
          inputTokens: x.usage.secondary.inputTokens, outputTokens: x.usage.secondary.outputTokens,
          cachedTokens: x.usage.secondary.cachedInputTokens, costUSD: x.usage.secondary.costUSD,
          cacheHits: x.usage.secondary.cacheHits || 0, retries: x.usage.secondary.retries || 0, rateLimited: x.usage.secondary.rateLimited || 0,
        });
        if (x.usage.adjudicator.calls) {
          recordCost({
            checkId: id, userId: check.user_id, model: x.models.adjudicator || "adjudicator",
            inputTokens: x.usage.adjudicator.inputTokens, outputTokens: x.usage.adjudicator.outputTokens,
            cachedTokens: x.usage.adjudicator.cachedInputTokens, costUSD: x.usage.adjudicator.costUSD,
            cacheHits: x.usage.adjudicator.cacheHits || 0, retries: x.usage.adjudicator.retries || 0, rateLimited: x.usage.adjudicator.rateLimited || 0,
          });
        }
        const disagreements = x.rows.filter((r) => ["mismatch", "disagree", "partial", "model_error", "sgk_mismatch"].includes(r.cross?.verdict)).length;
        deepSummary = {
          mode: "cross-check",
          same_provider: isSameProviderPair(x.models.primary, x.models.secondary),
          secondary_source: deepCfg?.secondarySource || "deepseek",
          checked: selected.length,
          cross_checked: x.rows.length,
          disagreements,
          adjudicated: x.adjudicated,
          budget: effectiveAiBudget,
          total_questions: allQs.length,
          models: x.models,
          usage_by_model: {
            primary: x.usage.primary,
            secondary: x.usage.secondary,
            adjudicator: x.usage.adjudicator,
          },
          stopped: x.stopped,
          stop_reason: x.stopReason || null,
          skipped: x.skipped,
        };
      }
    }
  }

  // Chế độ Tiêu chuẩn, hoặc Chuyên sâu bị hạ cấp do thiếu model thứ hai:
  // Khi có LLM_API_KEY, giải mù mọi câu đủ điều kiện trong ngân sách (trừ bài số học nhóm T
  // đã được Python solver chứng minh khớp đáp án GV và không có nguồn SGK/cảnh báo cần đối chiếu).
  // Trong chế độ Tiêu chuẩn, chỉ gọi lượt 2 counterArgue khi lời giải mù lệch GV, đề có trích dẫn SGK,
  // tự luận hoặc có dấu hiệu mơ hồ/solver lệch (tiết kiệm ~50% lượt gọi ở các câu đúng).
  if (!deepCrossUsed) {
    let aiLeft = cfg.hasKey ? effectiveAiBudget : 0;
    for (const it of phase1Items) {
      const q = it.q;
      if (it.isInsufficient) { setAi.run(0, "khong_du_du_lieu", q.id); continue; }
      if (!cfg.hasKey) { setAi.run(0, (deep && !deepCfg?.secondary?.hasKey) ? "thieu_model_doi_chieu" : "chua_cau_hinh_key", q.id); continue; }
      const qKind = resolveQuestionKind(q, check);
      const expNorm = normAnsLetter(q.expected_answer);
      const needArgue = Boolean(it.solver?.matchLetter && expNorm && it.solver.matchLetter !== expNorm);
      const needQuestionCheck = it.ruleFindings.some((f) => f.category === "cau_chu");
      const lowConf = it.ruleFindings.some((f) => f.confidence === "thấp" || (hasAns && f.category === "thieu_dap_an")) || (hasAns && it.missingAnswer);
      const hasCitations = Array.isArray(it.myCitations) && it.myCitations.length > 0;
      const solverVerifiedExact = !deep
        && check.group_kind === "T"
        && qKind === "mcq"
        && it.solver
        && typeof it.solver.value === "number"
        && !it.solver.unavailable
        && Boolean(it.solver.matchLetter && expNorm && it.solver.matchLetter === expNorm);
      if (solverVerifiedExact && !hasCitations && !needQuestionCheck && !lowConf && !it.noAnswer) {
        setAi.run(0, "khong_can_ai", q.id);
        continue;
      }
      if (aiLeft <= 0) { setAi.run(0, "het_ngan_sach_ai", q.id); continue; }
      aiLeft--;
      it._aiMeta = { qKind, needArgue, needQuestionCheck, lowConf, hasCitations };
      candidates.push(it);
    }

    onProgress?.({
      stage: candidates.length ? "Đang gọi AI phản biện" : "Không câu nào cần AI",
      progress: candidates.length ? 60 : 90,
    });
    const blindBatchMap = candidates.length > 0
      ? await solveBlindBatch(
          candidates.map((it) => ({
            q: it.q,
            questionKind: it._aiMeta?.qKind || resolveQuestionKind(it.q, check),
            citations: it.myCitations,
          })),
          cfg,
          { concurrency: llmConc }
        )
      : new Map();
    const phase2Res = await mapLimit(candidates, llmConc, async (it) => {
      const meta = it._aiMeta || {};
      const qKind = meta.qKind || resolveQuestionKind(it.q, check);
      const isFreeForm = qKind === "essay" || qKind === "short_answer";
      const blind = blindBatchMap.get(String(it.q.id))
        || await solveBlind(it.q, it.myCitations, null, cfg, { isEssay: isFreeForm, questionKind: qKind });
      let llm = null;
      let calledArgue = false;
      if (!blind?.status) {
        if (it.q.expected_answer) {
          const blindMatchesTeacher = qKind !== "essay"
            && Boolean(blind.answer)
            && answersMatch(blind.answer, it.q.expected_answer, qKind);
          const shouldArgue = deep
            || !blindMatchesTeacher
            || meta.hasCitations
            || meta.needArgue
            || meta.needQuestionCheck
            || meta.lowConf
            || qKind === "essay";
          if (shouldArgue) {
            calledArgue = true;
            llm = await counterArgue(it.q, blind.answer || "", it.myCitations);
            if (llm && typeof llm === "object" && llm.isQuestion === undefined && typeof blind?.isQuestion === "boolean") {
              llm.isQuestion = blind.isQuestion;
            }
          } else if (typeof blind?.isQuestion === "boolean") {
            // Đáp án mù khớp GV và không có nguồn SGK/cảnh báo cần phản biện -> giữ nguyên ok nhưng truyền isQuestion.
            llm = { isQuestion: blind.isQuestion };
          }
        } else {
          llm = blind;
        }
      } else if (blind?.status === "fallback") {
        llm = blind;
      }
      addUsage(usage, blind?.usage);
      if (llm && llm !== blind) addUsage(usage, llm?.usage);
      // Ghi đè findings của câu: xoá bản pha 1 rồi insert bản đầy đủ (không nhân bản).
      delFins.run(it.q.id);
      writeFindings(it.q, aggregate(it.q, check, it.ruleFindings, { solver: it.solver, llm, citations: it.myCitations }));
      const blindOk = Boolean(blind && !blind.status);
      const argueOk = !calledArgue || Boolean(llm && !llm.status);
      if (blindOk && argueOk) {
        setAi.run(1, null, it.q.id);
      } else {
        const errCode = (blind?.status ? blind.error_code : llm?.error_code) || "";
        const reason = errCode === "RATE_LIMITED" ? "gioi_han_toc_do" : "loi_ai";
        setAi.run(0, reason, it.q.id);
      }
    });
    for (let idx = 0; idx < phase2Res.length; idx++) {
      if (phase2Res[idx]?._error) {
        const errCode = phase2Res[idx]._error?.code || "";
        setAi.run(0, errCode === "RATE_LIMITED" ? "gioi_han_toc_do" : "loi_ai", candidates[idx].q.id);
      }
    }
  }

  const allQuestions = db.prepare("SELECT * FROM questions WHERE check_id=? ORDER BY ord").all(id);
  const aiCheckedCount = allQuestions.filter((q) => Number(q.ai_checked) === 1).length;
  const aiSkipped = allQuestions.length - aiCheckedCount;
  // Ghi log chi phí AI (T18). costUSD = 0 nếu chưa điền giá.
  const costUSD = deepCrossUsed
    ? (deepSummary?.usage_by_model?.primary?.costUSD || 0)
      + (deepSummary?.usage_by_model?.secondary?.costUSD || 0)
      + (deepSummary?.usage_by_model?.adjudicator?.costUSD || 0)
      + sgkVerifyCostUSD
    : calcLlmCost(usage, cfg);
  if (!deepCrossUsed) {
    recordCost({
      checkId: id,
      userId: check.user_id,
      model: cfg.hasKey ? `${cfg.provider}/${cfg.model}` : "rules-only",
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cachedTokens: usage.cachedInputTokens || 0,
      costUSD,
      cacheHits: usage.cacheHits || 0,
      retries: usage.retries || 0,
      rateLimited: usage.rateLimited || 0,
    });
  }
  const syllabus = syllabusFor(check.subject, check.grade, check.book_series || "");
  const updQMeta = db.prepare("UPDATE questions SET cognitive_level=?, question_kind=?, chapter_no=? WHERE id=?");
  const enrichedQuestions = allQuestions.map((q) => {
    const cog = classifyCognitiveLevel(q);
    const qk = q.question_kind || detectQuestionKind(q);
    const ch = q.chapter_no != null ? { chapter_no: q.chapter_no } : matchQuestionChapter(q, syllabus);
    const cno = ch ? ch.chapter_no : null;
    updQMeta.run(cog, qk, cno, q.id);
    return { ...q, cognitive_level: cog, question_kind: qk, chapter_no: cno };
  });
  const matrixSummary = analyzeExamMatrix(enrichedQuestions, check, syllabus);
  const allFinished = only_ord == null || allQuestions.every((q) => Number(q.ai_checked) === 1 || (q.ai_skip_reason && q.ai_skip_reason !== "pending"));
  if (allFinished) {
    db.prepare("UPDATE checks SET status='done', quota_charged=0, matrix_summary=? WHERE id=?").run(JSON.stringify(matrixSummary), id);
  } else {
    db.prepare("UPDATE checks SET matrix_summary=? WHERE id=?").run(JSON.stringify(matrixSummary), id);
  }
  const exactFindingCount = db.prepare("SELECT COUNT(*) AS n FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").get(id).n;
  onProgress?.({ stage: "Hoàn tất", progress: 100 });
  return {
    check_id: id,
    status: allFinished ? "done" : check.status,
    finding_count: exactFindingCount,
    matrix_summary: matrixSummary,
    elapsed_ms: Date.now() - started,
    phase1_ms: phase1Ms,
    model: deepCrossUsed
      ? `${deepSummary.models.primary || "model-1"} + ${deepSummary.models.secondary || "model-2"}`
      : (cfg.hasKey ? `${cfg.provider}/${cfg.model}` : "rules-only"),
    usage: { ...usage, costUSD },
    rag: { enabled: ragOn, questions_with_source: citationsByQ.size, truncated: ragTruncated },
    // Phủ kín AI: nói rõ đã kiểm bao nhiêu câu, bỏ qua bao nhiêu. Không hứa "kiểm cả đề".
    ai: deepCrossUsed
      ? deepSummary
      : {
        mode: deep ? "deep-single-model" : "standard",
        checked: aiCheckedCount,
        skipped: aiSkipped,
        budget: effectiveAiBudget,
        total_questions: allQuestions.length,
      },
  };
}

// Route đồng bộ (giữ cho tương thích + test). FE dùng run-async để không bị timeout.
export async function runCheck(req, res, next) {
  let reservedForRerun = 0;
  let userId = null;
  try {
    const b = req.body ?? {};
    userId = reqUserId(req);
    const check = getOwnedCheck(req.params.id, userId);
    const isAdmin = isAdminRequest(req);
    const force = Boolean(b.force);
    const onlyOrd = b.only_ord ?? null;
    if (!isAdmin && countActiveForUser(userId) >= getMaxActiveJobsPerUser()) {
      throw err("TOO_MANY_CONCURRENT_JOBS", `Bạn đang có quá ${getMaxActiveJobsPerUser()} phiên thẩm định chạy song song. Vui lòng đợi hoàn tất.`, 429, true);
    }
    const needsCharge = !isAdmin && (
      (force && (check.status === "done" || Number(check.quota_charged || 0) === 0))
      || (!force && check.status === "failed" && Number(check.quota_charged || 0) === 0)
    );
    if (needsCharge) {
      const qCount = onlyOrd != null
        ? (db.prepare("SELECT COUNT(*) AS c FROM questions WHERE check_id=? AND ord=?").get(check.id, Number(onlyOrd)).c || 0)
        : (db.prepare("SELECT COUNT(*) AS c FROM questions WHERE check_id=?").get(check.id).c || 0);
      if (qCount > 0) {
        reserveQuota(qCount, userId);
        reservedForRerun = qCount;
      }
    }
    const out = await runCheckPipeline({
      id: req.params.id,
      userId,
      force,
      only_ord: onlyOrd,
    });
    reservedForRerun = 0; // Đã hoàn tất -> giữ quota đã trừ
    res.json(out);
  } catch (e) {
    if (reservedForRerun > 0 && userId) {
      try { releaseQuota(reservedForRerun, userId); } catch {}
    }
    next(e);
  }
}

// ================= Chạy thẩm định NỀN (job + polling) =================
// runCheck có thể mất hàng chục giây (AI/RAG). Chạy trong HTTP request dễ bị
// proxy/browser cắt timeout -> GV thấy lỗi dù server vẫn đang làm. Job lưu DB
// để FE poll và để khôi phục sau restart.
let checkQueue = [];
const activeJobWorkers = new Set();

function nowISO() {
  return new Date().toISOString();
}

function getCheckJobRow(id) {
  return db.prepare("SELECT * FROM check_jobs WHERE id=?").get(id);
}

function patchCheckJob(id, fields) {
  if (!fields || typeof fields !== "object") return;
  const keys = Object.keys(fields).filter((k) => CHECK_JOB_PATCH_COLS.has(k));
  if (!keys.length) return;
  db.prepare(`UPDATE check_jobs SET ${keys.map((k) => `${k}=?`).join(", ")}, updated_at=? WHERE id=?`)
    .run(...keys.map((k) => fields[k]), nowISO(), id);
}

function publicCheckJob(row) {
  if (!row) return null;
  let result = null;
  if (row.result) {
    try { result = JSON.parse(row.result); } catch { result = null; }
  }
  return {
    job_id: row.id,
    check_id: row.check_id,
    status: row.status,
    stage: row.stage || "",
    progress: row.progress ?? 0,
    error_code: row.error_code || null,
    message_vi: row.message_vi || null,
    result,
    created_at: row.created_at,
    finished_at: row.finished_at || null,
  };
}

export function createCheckJob(checkId, userId = CURRENT_USER) {
  const check = getOwnedCheck(checkId, userId);
  const existing = db.prepare(
    "SELECT * FROM check_jobs WHERE check_id=? AND status IN ('queued','processing') ORDER BY created_at DESC LIMIT 1"
  ).get(checkId);
  if (existing) return { job: publicCheckJob(existing), reused: true };

  if (activeCheckRuns.has(checkId)) {
    throw err("CHECK_ALREADY_RUNNING", "Đề này đang được thẩm định, vui lòng đợi phiên chạy hiện tại hoàn tất.", 409, true);
  }
  if (check.status === "done") {
    throw err("CHECK_ALREADY_DONE", "Đề này đã hoàn tất thẩm định. Hãy dùng chức năng chạy lại nếu cần thẩm định lại.", 409, false);
  }
  if (countActiveForUser(userId) >= getMaxActiveJobsPerUser()) {
    throw err("TOO_MANY_CONCURRENT_JOBS", `Bạn đang có quá ${getMaxActiveJobsPerUser()} phiên thẩm định đang chờ/chạy. Vui lòng đợi hoàn tất.`, 429, true);
  }

  // Nếu chạy lại đề trước đó đã thất bại và được hoàn quota (quota_charged = 0):
  // bắt buộc đặt chỗ lại quota trước khi xếp hàng chạy.
  const id = randomUUID();
  const now = nowISO();
  db.exec("BEGIN IMMEDIATE");
  try {
    if (Number(check.quota_charged || 0) === 0) {
      const qCount = db.prepare("SELECT COUNT(*) AS c FROM questions WHERE check_id=?").get(checkId).c || 0;
      if (qCount > 0) {
        reserveQuota(qCount, userId);
        db.prepare("UPDATE checks SET quota_charged=?, status='created' WHERE id=?").run(qCount, checkId);
      }
    }
    db.prepare(
      "INSERT INTO check_jobs(id,check_id,user_id,status,stage,progress,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)"
    ).run(id, checkId, userId, "queued", "Đang chờ xử lý", 0, now, now);
    db.exec("COMMIT");
  } catch (txErr) {
    try { db.exec("ROLLBACK"); } catch {}
    throw txErr;
  }
  checkQueue.push(id);
  scheduleCheckJobs();
  return { job: publicCheckJob(getCheckJobRow(id)), reused: false };
}

export function getCheckJob(jobId, userId = null) {
  const row = getCheckJobRow(jobId);
  if (!row) return null;
  if (userId && row.user_id !== userId) return null;
  return publicCheckJob(row);
}

function scheduleCheckJobs() {
  const limit = getCheckJobConcurrency();
  while (checkQueue.length > 0 && activeJobWorkers.size < limit) {
    const id = checkQueue.shift();
    let p;
    p = (async () => {
      try {
        await runCheckJob(id);
      } catch (e) {
        console.error("[check-job] lỗi ngoài dự kiến:", e?.message || e);
      }
    })().finally(() => {
      activeJobWorkers.delete(p);
      if (checkQueue.length > 0) scheduleCheckJobs();
    });
    activeJobWorkers.add(p);
  }
}

export async function waitForActiveCheckJobs(timeoutMs = 5000) {
  const pending = [...activePipelinePromises, ...activeJobWorkers];
  if (!pending.length) return;
  let timer = null;
  try {
    await Promise.race([
      Promise.allSettled(pending),
      new Promise((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function runCheckJob(id) {
  const row = getCheckJobRow(id);
  if (!row || row.status !== "queued") return;
  patchCheckJob(id, { status: "processing", stage: "Bắt đầu thẩm định", progress: 5 });
  try {
    const out = await runCheckPipeline({
      id: row.check_id,
      userId: row.user_id || CURRENT_USER,
      onProgress: (p) => patchCheckJob(id, p),
    });
    patchCheckJob(id, {
      status: "done", stage: "Hoàn tất", progress: 100,
      result: JSON.stringify(out), finished_at: nowISO(),
    });
  } catch (e) {
    patchCheckJob(id, {
      status: "error", stage: "Thất bại",
      error_code: e?.code || "CHECK_FAILED",
      message_vi: e?.message || "Không chạy được thẩm định đề.",
      finished_at: nowISO(),
    });
    // Không bao giờ hoàn quota khi trùng phiên đang chạy hoặc đề đã hoàn tất 'done'.
    if (e?.code !== "CHECK_ALREADY_RUNNING") {
      db.prepare("UPDATE checks SET status='failed' WHERE id=? AND status!='done'").run(row.check_id);
      const refunded = refundQuota(row.check_id);
      if (refunded) console.error(`[check-job] hoàn ${refunded} câu quota cho check ${row.check_id}`);
    }
    console.error(`[check-job] ${id} thất bại: ${e?.code || ""} ${e?.message || e}`);
  }
}

// Khôi phục job dở dang sau restart. runCheckPipeline bỏ qua câu đã có findings
// nên chạy lại an toàn và tiếp tục đúng chỗ đã làm.
export function recoverCheckJobs() {
  const rows = db.prepare("SELECT id FROM check_jobs WHERE status IN ('queued','processing')").all();
  for (const r of rows) {
    patchCheckJob(r.id, { status: "queued", stage: "Tiếp tục sau khi khởi động lại", progress: 0 });
    checkQueue.push(r.id);
  }
  if (rows.length) {
    console.log(`[check-job] khôi phục ${rows.length} việc sau restart`);
    scheduleCheckJobs();
  }
  return { resumed: rows.length };
}

// Thống kê DUY NHẤT từ findings đã lưu: số câu có vấn đề, số lỗi xác định (blocker),
// số cảnh báo (review), số gợi ý (hint+info). Mọi nơi hiển thị dùng chung object này.
export { buildQuestionStats };

function enrichFinding(f) {
  const isErr = f.severity === "blocker" || f.severity === "error";
  const isWarn = f.severity === "review" || f.severity === "warning";
  const defaultTitle = isErr ? "Lỗi cần xử lý" : isWarn ? "Nghi vấn cần kiểm tra" : "Gợi ý kiểm chứng";
  return {
    ...f,
    title: f.title || CATEGORY_TITLES[f.category] || defaultTitle,
  };
}

export function getResults(req, res, next) {
  try {
    const { id } = req.params;
    const userId = reqUserId(req);
    const check = getOwnedCheck(id, userId);
    const questions = db.prepare("SELECT * FROM questions WHERE check_id=? ORDER BY ord").all(id);
    const rawFindings = db.prepare("SELECT * FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").all(id);
    const findings = rawFindings.map(enrichFinding);
    const byQ = new Map(questions.map((q) => [q.id, { ...q, findings: [], citations: [] }]));
    for (const f of findings) byQ.get(f.question_id)?.findings.push(f);
    // T17: trích dẫn SGK theo từng câu (màn C hiển thị nguồn cho từng câu).
    for (const c of db.prepare(
      "SELECT id, question_id, ord, textbook_id, title, chapter, page, page_source, score, content, text_source FROM citations WHERE question_id IN (SELECT id FROM questions WHERE check_id=?) ORDER BY ord, score DESC"
    ).all(id)) {
      byQ.get(c.question_id)?.citations.push(c);
    }
    // Đối chiếu chéo: chỉ trả dữ liệu thật đã lưu, không suy diễn thêm.
    const crossRows = db.prepare(
      "SELECT question_id, primary_model, secondary_model, primary_status, primary_answer, primary_reasoning, secondary_status, secondary_answer, secondary_reasoning, expected_answer, code_answer, verdict, severity, evidence, adjudicator_model, adjudicator_verdict FROM ai_cross_checks WHERE check_id=?"
    ).all(id);
    for (const c of crossRows) {
      const q = byQ.get(c.question_id);
      if (q) q.ai_cross_check = c;
    }
    const counts = { blocker: 0, review: 0, warning: 0, hint: 0, info: 0, ok: 0 };
    for (const f of findings) if (counts[f.severity] !== undefined) counts[f.severity]++;
    const stats = buildQuestionStats(questions, findings);
    const done = questions.filter((q) => byQ.get(q.id)?.findings.length).length;
    const ragOn = ragConfig().inPipeline && hasAnyTextbook(userId);
    // Trạng thái RAG từng câu. Suy ra lúc đọc thay vì lưu: rẻ hơn và không lệch khỏi
    // dữ liệu citations thật. Câu KHÔNG có trích dẫn phải nói rõ là không có —
    // im lặng khiến GV tưởng hệ thống đã đối chiếu rồi (nguy hiểm hơn nói thật).
    for (const q of byQ.values()) {
      q.rag_status = !ragOn ? "off" : q.citations.length ? "found" : "no_reference_found";
      if (q.rag_status === "no_reference_found") {
        q.rag_reason = "Không tìm thấy đoạn SGK đủ tin cậy cho câu này — KHÔNG có trích dẫn.";
      }
    }
    const isDeep = check.level_expect === "deep";
    const deepDowngraded = Boolean(isDeep && check.status === "done" && crossRows.length === 0 && stats.ai_checked > 0);
    const aiSameProvider = crossRows.length > 0 && isSameProviderPair(crossRows[0].primary_model, crossRows[0].secondary_model);
    const aiMode = isDeep
      ? (crossRows.length > 0 ? "cross-check" : (stats.ai_checked > 0 ? "deep-single-model" : "rules-only"))
      : (stats.ai_checked > 0 ? "standard" : "rules-only");
    res.json({
      check,
      questions: [...byQ.values()],
      counts,
      question_stats: stats,
      progress: { done, total: questions.length, ai_done: stats.ai_checked, ai_total: questions.length },
      rag_enabled: ragOn,
      ai_mode: aiMode,
      deep_downgraded: deepDowngraded,
      ai_same_provider: aiSameProvider,
    });
  } catch (e) { next(e); }
}

export function review(req, res, next) {
  try {
    const { qid } = req.params;
    const userId = reqUserId(req);
    const { finding_id, action } = req.body ?? {};
    if (typeof finding_id !== "string" || !finding_id.trim()) throw err("BAD_REQUEST", "Thiếu finding_id hợp lệ.", 400);
    if (!["confirmed", "rejected", "needs_expert"].includes(action)) throw err("BAD_ACTION", "Hành động không hợp lệ.", 400);
    const f = db.prepare("SELECT * FROM findings WHERE id=?").get(finding_id);
    if (!f) throw err("NOT_FOUND", "Không tìm thấy cảnh báo.", 404);
    // Chặn IDOR: question phải thuộc check của user hiện tại
    const owner = db.prepare("SELECT q.id FROM questions q JOIN checks c ON c.id=q.check_id WHERE q.id=? AND c.user_id=?").get(qid, userId);
    if (!owner || f.question_id !== qid) throw err("BAD_REQUEST", "finding_id không thuộc câu hỏi này.", 400);
    const r = db.prepare("UPDATE findings SET status=? WHERE id=?").run(action, finding_id);
    if (r.changes === 0) throw err("NOT_FOUND", "Không tìm thấy cảnh báo.", 404);
    db.prepare("INSERT INTO decisions_log(question_id,finding_id,action,at) VALUES(?,?,?,?)").run(qid, finding_id, action, new Date().toISOString());
    res.json({ ok: true });
  } catch (e) { next(e); }
}

export function getReport(req, res, next) {
  try {
    const { id } = req.params;
    const userId = reqUserId(req);
    const check = getOwnedCheck(id, userId);
    const questions = db.prepare("SELECT * FROM questions WHERE check_id=? ORDER BY ord").all(id);
    const nQ = questions.length;
    const rawFindings = db.prepare("SELECT f.*, q.ord, q.content, q.cognitive_level, q.expected_answer AS q_expected_answer FROM findings f JOIN questions q ON q.id=f.question_id WHERE q.check_id=? ORDER BY q.ord").all(id);
    const findings = rawFindings.map(enrichFinding);
    const confirmed = findings.filter((f) => f.status === "confirmed");
    const pending = findings.filter((f) => f.status === "pending");
    const needsExpert = findings.filter((f) => f.status === "needs_expert");
    const okQ = db.prepare(
      `SELECT COUNT(*) AS c FROM questions
       WHERE check_id=?
         AND id NOT IN (
           SELECT f.question_id FROM findings f
           JOIN questions q2 ON q2.id=f.question_id
           WHERE q2.check_id=?
             AND f.severity NOT IN ('ok', 'info')
             AND COALESCE(f.category, '') != 'khong_kem_dap_an'
         )`
    ).get(id, id).c;
    // Đếm theo MỨC ĐỘ để bảng tổng khớp màu thẻ cảnh báo (không theo trạng thái duyệt)
    const sev = db.prepare("SELECT severity, COUNT(*) AS c FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?) GROUP BY severity").all(id);
    const severity_counts = { blocker: 0, review: 0, warning: 0, hint: 0, info: 0 };
    for (const r of sev) if (severity_counts[r.severity] !== undefined) severity_counts[r.severity] = r.c;
    const cfg = llmConfig();
    // T17: trích dẫn SGK theo câu + thống kê RAG (bao nhiêu câu có/không có nguồn).
    const citations = db.prepare(
      "SELECT id, question_id, ord, textbook_id, title, chapter, page, page_source, score, content, text_source FROM citations WHERE question_id IN (SELECT id FROM questions WHERE check_id=?) ORDER BY ord, score DESC"
    ).all(id);
    const citedQids = new Set(citations.map((c) => c.question_id));
    // Lý do bỏ qua AI theo mã (hang_dieu_ke... -> số câu) để báo cáo nói rõ.
    const skipReasons = {};
    for (const q of questions) {
      if (Number(q.ai_checked ?? 0) === 1) continue;
      const k = q.ai_skip_reason || "chua_chay";
      skipReasons[k] = (skipReasons[k] || 0) + 1;
    }
    const crossRows = db.prepare(
      "SELECT primary_model, secondary_model, verdict, severity, adjudicator_verdict FROM ai_cross_checks WHERE check_id=?"
    ).all(id);
    const crossCoverage = {
      checked: crossRows.length,
      mismatches: crossRows.filter((r) => r.verdict === "mismatch").length,
      disagreements: crossRows.filter((r) => r.verdict === "disagree").length,
      partial: crossRows.filter((r) => r.verdict === "partial").length,
      model_errors: crossRows.filter((r) => r.verdict === "model_error").length,
      sgk_mismatches: crossRows.filter((r) => r.verdict === "sgk_mismatch").length,
      adjudicated: crossRows.filter((r) => r.adjudicator_verdict).length,
    };
    const aiCheckedN = questions.filter((q) => Number(q.ai_checked ?? 0) === 1).length;
    const isDeepCheck = check.level_expect === "deep";
    const deepDowngraded = Boolean(isDeepCheck && check.status === "done" && crossRows.length === 0 && aiCheckedN > 0);
    const aiSameProvider = crossRows.length > 0 && isSameProviderPair(crossRows[0].primary_model, crossRows[0].secondary_model);
    const reportAiMode = isDeepCheck
      ? (crossRows.length > 0 ? "cross-check" : (aiCheckedN > 0 ? "deep-single-model" : "rules-only"))
      : (aiCheckedN > 0 ? "standard" : "rules-only");
    const reportModel = crossRows.length > 0 && (crossRows[0].primary_model || crossRows[0].secondary_model)
      ? `${crossRows[0].primary_model || "model-1"} + ${crossRows[0].secondary_model || "model-2"}`
      : (aiCheckedN > 0 && cfg.hasKey ? `${cfg.provider}/${cfg.model}` : "rules-only");
    let matrixSummary = null;
    if (check.matrix_summary) {
      try { matrixSummary = JSON.parse(check.matrix_summary); } catch { matrixSummary = null; }
    }
    if (!matrixSummary && questions.length) {
      matrixSummary = analyzeExamMatrix(questions, check, syllabusFor(check.subject, check.grade, check.book_series || ""));
    }
    res.json({
      check,
      summary: { total_questions: nQ, confirmed: confirmed.length, pending: pending.length, needs_expert: needsExpert.length, ok_questions: okQ, severity_counts, question_stats: buildQuestionStats(questions, findings) },
      matrix_summary: matrixSummary,
      findings,
      confirmed, pending, needs_expert: needsExpert,
      citations,
      rag: {
        enabled: ragConfig().inPipeline && hasAnyTextbook(userId),
        questions_with_source: citedQids.size,
        questions_without_source: nQ - citedQids.size,
      },
      // Phủ kín AI — báo cáo E in để GV biết đề đã kiểm tới đâu.
      ai_coverage: {
        total_questions: nQ,
        ai_checked: aiCheckedN,
        ai_skipped: nQ - aiCheckedN,
        ai_mode: reportAiMode,
        deep_downgraded: deepDowngraded,
        ...(deepDowngraded ? { downgrade_reason: "thieu_model_doi_chieu" } : {}),
        same_provider: aiSameProvider,
        skip_reasons: skipReasons,
        cross_check: crossCoverage,
      },
      scope_note: scopeNote(check, {
        crossChecked: crossRows.length,
        aiChecked: aiCheckedN,
        sameProvider: aiSameProvider,
        primaryModel: crossRows[0]?.primary_model || "",
        secondaryModel: crossRows[0]?.secondary_model || "",
      }),
      model: reportModel,
      generated_at: new Date().toISOString(),
    });
  } catch (e) { next(e); }
}

export function removeCheck(req, res, next) {
  try {
    const userId = reqUserId(req);
    getOwnedCheck(req.params.id, userId); // chặn xóa đề của người khác
    const runningJob = db.prepare("SELECT 1 FROM check_jobs WHERE check_id=? AND status IN ('queued','processing') LIMIT 1").get(req.params.id);
    if (activeCheckRuns.has(req.params.id) || runningJob) {
      throw err("CHECK_ALREADY_RUNNING", "Không thể xóa đề đang được thẩm định. Vui lòng đợi hoàn tất.", 409, true);
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("DELETE FROM citations WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(req.params.id);
      db.prepare("DELETE FROM ai_cross_checks WHERE check_id=?").run(req.params.id);
      db.prepare("DELETE FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(req.params.id);
      db.prepare("DELETE FROM decisions_log WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(req.params.id);
      db.prepare("DELETE FROM check_jobs WHERE check_id=?").run(req.params.id);
      db.prepare("DELETE FROM questions WHERE check_id=?").run(req.params.id);
      db.prepare("DELETE FROM checks WHERE id=?").run(req.params.id);
      db.exec("COMMIT");
    } catch (txErr) {
      try { db.exec("ROLLBACK"); } catch {}
      throw txErr;
    }
    res.json({ ok: true });
  } catch (e) { next(e); }
}

export function getMe(req, res, next) {
  try {
    const isAuth = Boolean(req?.user?.authenticated);
    if (authRequired() && !isAuth) {
      return res.json({
        user: null,
        authenticated: false,
        auth_required: true,
      });
    }
    if (req?.user?.id === "admin-key" && req?.user?.role === "admin") {
      return res.json({
        authenticated: true,
        auth_required: authRequired(),
        user: {
          id: "admin-key",
          email: null,
          display_name: "Admin API",
          role: "admin",
          plan: "premium",
          monthly_quota: 999999,
          used_this_month: 0,
          quota_left: null,
          unlimited: true,
          deep_allowed: true,
          byod_count: 0,
        },
        deep_free_allowed: process.env.DEEP_FREE_ALLOWED === "1",
        ai_cost: totalCost(null),
      });
    }
    const userId = reqUserId(req);
    const u = ensureUser(userId);
    const quota = Number(u.monthly_quota ?? freeQuota());
    const used = Number(u.used_this_month ?? 0);
    const premium = String(u.plan || "free").toLowerCase() === "premium" || quotaUnlimited();
    const deepFreeAllowed = process.env.DEEP_FREE_ALLOWED === "1";
    const deepAllowed = !authRequired() || premium || (u.role || "teacher") === "admin" || req?.user?.role === "admin" || deepFreeAllowed;
    const byodCount = db.prepare("SELECT COUNT(*) AS c FROM textbooks WHERE user_id=?").get(u.id).c || 0;
    res.json({
      authenticated: isAuth,
      auth_required: authRequired(),
      deep_free_allowed: deepFreeAllowed,
      user: {
        id: u.id,
        email: u.email || null,
        display_name: u.display_name,
        role: u.role || "teacher",
        plan: premium ? "premium" : u.plan,
        monthly_quota: quota,
        used_this_month: used,
        // FE dùng để hiện banner upsell + chặn sớm trước khi gọi API.
        quota_left: premium ? null : Math.max(0, quota - used),
        unlimited: premium,
        deep_allowed: deepAllowed,
        byod_count: byodCount,
      },
      ai_cost: totalCost(req?.user?.role === "admin" ? null : userId), // T18: chi phí AI của user (admin xem toàn hệ thống)
    });
  } catch (e) { next(e); }
}

function guessGroup(subject = "") {
  const s = subject.toLowerCase();
  if (/địa\s*l[ýí]|dia\s*l[yi]/.test(s)) return "H";
  if (/toán|toan|vật\s*l[ýí]|vat\s*l[yi]|hóa|hoa/.test(s)) return "T";
  if (/anh|tiếng anh|tieng anh|tin học|tin hoc/.test(s)) return "N";
  return "H";
}

function scopeNote(check, meta = {}) {
  if (!check) return "";
  const { crossChecked = 0, aiChecked = 0, sameProvider = false, primaryModel = "", secondaryModel = "" } = meta;
  if (check.level_expect === "deep") {
    if (crossChecked > 0) {
      if (sameProvider) {
        const pair = [primaryModel, secondaryModel].filter(Boolean).join(" + ");
        return `Chuyên sâu (đối chiếu 2 model cùng hãng${pair ? `: ${pair}` : ""}): 2 model giải mù độc lập từng câu, đối chiếu chéo với đáp án GV; lệch chỉ là cảnh báo review kèm bằng chứng, giáo viên quyết định cuối cùng.`;
      }
      return "Chuyên sâu: 2 model giải mù độc lập từng câu, đối chiếu chéo với đáp án GV; lệch chỉ là cảnh báo review kèm bằng chứng, giáo viên quyết định cuối cùng.";
    }
    if (aiChecked > 0) {
      return "Chuyên sâu (hạ cấp 1 AI do chưa cấu hình model đối chiếu thứ hai): 1 model AI giải mù và phản biện từng câu; kết quả chỉ mang tính gợi ý để giáo viên quyết định cuối cùng.";
    }
    return "Chuyên sâu (chỉ chạy quy tắc tự động — chưa có kết quả AI): hệ thống chỉ kiểm tra cấu trúc và tính toán cục bộ, chưa đối chiếu bằng AI.";
  }
  if (check.group_kind === "T") {
    return aiChecked > 0
      ? "Tiêu chuẩn (Nhóm tính toán): đối chiếu đáp án số bằng solver sandbox (computed) + rules; câu lý thuyết/bài toán lời văn được AI giải mù và phản biện khi lệch hoặc có nguồn SGK."
      : "Nhóm tính toán: đáp án số đã đối chiếu bằng solver sandbox (computed) + rules; chưa chạy phân tích AI.";
  }
  if (check.group_kind === "N") {
    return aiChecked > 0
      ? "Tiêu chuẩn (Nhóm ngôn ngữ/quy tắc): kiểm tra cấu trúc (rule) kết hợp 1 model AI giải mù và phản biện khi phát hiện lệch đáp án hoặc có nguồn SGK — tối đa Nên xem, giáo viên quyết định cuối cùng."
      : "Nhóm ngôn ngữ/quy tắc: chỉ kiểm cấu trúc và lỗi cơ bản (rule), tối đa Nên xem — không kết luận nghĩa văn chương.";
  }
  return aiChecked > 0
    ? "Tiêu chuẩn (Nhóm hiểu/nhận định): kiểm tra cấu trúc (rule) kết hợp 1 model AI giải mù (llm-suggest), CHƯA thể kết luận — giáo viên quyết định cuối cùng."
    : "Nhóm hiểu/nhận định: chỉ kiểm tra quy tắc cấu trúc (rule) — giáo viên quyết định cuối cùng.";
}


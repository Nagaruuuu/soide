import { randomUUID } from "node:crypto";
import { db } from "../db/db.js";
import { parseExamText } from "../modules/parser/parser.js";
import { runRules, CATEGORY_TITLES } from "../modules/rules/rules.js";
import { aggregate } from "../modules/aggregator/aggregator.js";
import { solveNumeric } from "../modules/solver/solver.js";
import { solveBlind, counterArgue, llmConfig } from "../modules/llm/provider.js";
import { buildQuestionStats } from "../modules/stats/stats.js";
import { checkQuota, consumeQuota, ensureUser, totalCost, recordCost } from "../modules/quota/quota.js";
import { retrieveMany, ragConfig, hasAnyTextbook } from "../modules/knowledge/retrieve.js";
import { questionTextOf } from "../modules/knowledge/attach.js";
import { mapLimit } from "../modules/util/mapLimit.js";

// T18/adapter: usage lấy thật từ provider. Cộng dồn vào bộ đếm của lần chạy.
function addUsage(acc, u) {
  if (!u) return;
  acc.inputTokens += u.inputTokens || 0;
  acc.outputTokens += u.outputTokens || 0;
  acc.latencyMs += u.latencyMs || 0;
  acc.calls += 1;
}

const MAX_QUESTIONS = 50;

// Danh mục môn cho phép (khớp dropdown frontend) — chặn tên rác kiểu "Ton".
const ALLOWED_SUBJECTS = ["Tin học", "Toán", "Ngữ văn", "Tiếng Anh", "Vật lý", "Hóa học", "Lịch sử", "Địa lý", "Sinh học", "GDCD", "Khác"];

function cleanText(s, maxLen) {
  return String(s ?? "")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "") // ký tự điều khiển
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

// TODO(auth): thay bằng user từ session/JWT khi có đăng nhập thật.
export const CURRENT_USER = "demo-teacher";

function err(code, message_vi, status = 400, retryable = false) {
  const e = new Error(message_vi);
  e.status = status; e.code = code; e.retryable = retryable;
  return e;
}

// Chặn IDOR: mọi thao tác trên check phải thuộc về user hiện tại.
export function getOwnedCheck(id) {
  const check = db.prepare("SELECT * FROM checks WHERE id=? AND user_id=?").get(id, CURRENT_USER);
  if (!check) throw err("NOT_FOUND", "Không tìm thấy lần kiểm tra.", 404);
  return check;
}

export function listChecks(req, res, next) {
  try {
    const rows = db.prepare("SELECT id,title,subject,grade,level_expect,group_kind,has_answer,question_format,status,created_at,(SELECT COUNT(*) FROM questions WHERE check_id=checks.id) AS question_count FROM checks WHERE user_id=? ORDER BY created_at DESC LIMIT 50").all(CURRENT_USER);
    res.json({ checks: rows });
  } catch (e) { next(e); }
}

export function createCheck(req, res, next) {
  try {
    const { title = "Bài kiểm tra", subject = "Toán", grade = "", level_expect = "", check_level = "", group_kind = "", exam_text = "", questions = [], has_answer = "auto", question_format = "auto" } = req.body ?? {};
    // Làm sạch tên đề/môn/lớp: chống tên rác, ký tự điều khiển, chuỗi quá dài
    const cleanTitle = cleanText(title, 120) || "Bài kiểm tra";
    const cleanSubject = cleanText(subject, 30) || "Toán";
    if (!ALLOWED_SUBJECTS.some((s) => s.toLowerCase() === cleanSubject.toLowerCase())) {
      throw err("BAD_SUBJECT", `Môn không hợp lệ. Chọn trong: ${ALLOWED_SUBJECTS.join(", ")}.`, 400);
    }
    const cleanGrade = cleanText(grade, 20);
    const rawLen = typeof exam_text === "string" && exam_text ? exam_text.length : JSON.stringify(questions ?? "").length;
    if (rawLen > 20_000) throw err("INPUT_TOO_LONG", "Nội dung quá dài (tối đa ~20.000 ký tự). Hãy chia nhỏ.", 413);

    let parsed = questions;
    if (exam_text && (!questions || questions.length === 0)) parsed = parseExamText(exam_text);
    if (!parsed || parsed.length === 0) throw err("INPUT_EMPTY", "Chưa tách được câu hỏi nào. Hãy kiểm tra định dạng A/B/C/D.", 400);
    if (parsed.length > MAX_QUESTIONS) throw err("INPUT_TOO_LONG", `Tối đa ${MAX_QUESTIONS} câu/lần.`, 413);
    // T18 paywall: chặn TRƯỚC khi tạo để free không dùng vô hạn.
    const quota = checkQuota(parsed.length);

    const id = randomUUID();
    const group = group_kind || guessGroup(cleanSubject);
    // check_level từ FE (standard|deep): lưu vào level_expect để run dùng
    const level = check_level || level_expect || "standard";
    // has_answer: true | false | "auto" (mặc định). auto: <30% câu có đáp án -> coi như không có.
    const answeredCount = parsed.filter((q) => String(q.expected_answer ?? "").trim() !== "").length;
    const detectedHasAnswer = answeredCount / parsed.length >= 0.3;
    const hasAnswer = has_answer === "auto" || has_answer == null
      ? detectedHasAnswer
      : has_answer === true || has_answer === 1 || has_answer === "true";
    // question_format: choice | essay | "auto". auto: có dấu hiệu A-D -> choice, ngược lại essay.
    const optCount = parsed.filter((q) => [q.opt_a, q.opt_b, q.opt_c, q.opt_d].some((o) => String(o ?? "").trim() !== "")).length;
    const detectedFormat = optCount / parsed.length >= 0.3 ? "choice" : "essay";
    const format = question_format === "auto" || question_format == null
      ? detectedFormat
      : (question_format === "essay" ? "essay" : "choice");
    db.prepare("INSERT INTO checks(id,user_id,title,subject,grade,level_expect,group_kind,has_answer,question_format,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
      .run(id, CURRENT_USER, cleanTitle, cleanSubject, cleanGrade, level, group, hasAnswer ? 1 : 0, format, "created", new Date().toISOString());
    const qins = db.prepare("INSERT INTO questions(id,check_id,ord,content,opt_a,opt_b,opt_c,opt_d,expected_answer,explanation) VALUES(?,?,?,?,?,?,?,?,?,?)");
    parsed.forEach((q, i) => qins.run(randomUUID(), id, i + 1, q.content ?? "", q.opt_a ?? "", q.opt_b ?? "", q.opt_c ?? "", q.opt_d ?? "", q.expected_answer ?? "", q.explanation ?? ""));
    consumeQuota(parsed.length);
    res.json({ check_id: id, question_count: parsed.length, group_kind: group, level_expect: level, has_answer: hasAnswer, answer_detected: detectedHasAnswer, question_format: format, format_detected: detectedFormat, quota_left: quota.unlimited ? null : quota.quota_left });
  } catch (e) { next(e); }
}

export async function runCheck(req, res, next) {
  try {
    const { id } = req.params;
    const { criteria = [], force = false, only_ord = null } = req.body ?? {};
    void criteria;
    const check = getOwnedCheck(id);
    let questions = db.prepare("SELECT * FROM questions WHERE check_id=? ORDER BY ord").all(id);
    if (only_ord != null) questions = questions.filter((q) => q.ord === Number(only_ord));
    if (!force) {
      // cho chạy lại câu chưa có findings (retry từng câu), bỏ qua câu đã xong
      const doneIds = new Set(db.prepare("SELECT DISTINCT question_id AS qid FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").all(id).map((r) => r.qid));
      const pending = questions.filter((q) => !doneIds.has(q.id));
      if (!pending.length) {
        const n = db.prepare("SELECT COUNT(*) AS c FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").get(id).c;
        return res.json({ check_id: id, status: "done", finding_count: n });
      }
      questions = pending;
    } else if (only_ord == null) {
      db.prepare("DELETE FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(id);
    } else {
      const qids = questions.map((q) => q.id);
      for (const qid of qids) db.prepare("DELETE FROM findings WHERE question_id=?").run(qid);
    }
    // T17: xoá trích dẫn SGK cũ của các câu sắp chạy lại, để không còn dữ liệu cũ.
    for (const q of questions) db.prepare("DELETE FROM citations WHERE question_id=?").run(q.id);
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
    const llmConc = Number(process.env.LLM_CONCURRENCY || 4);
    const solverConc = Number(process.env.SOLVER_CONCURRENCY || 4);
    // T18 + adapter: đếm usage THẬT (input/output tokens + số lượt gọi + độ trễ).
    const usage = { inputTokens: 0, outputTokens: 0, latencyMs: 0, calls: 0 };

    // ---- T17: RAG trong pipeline, 1 lượt cho cả đề ----
    // Fail-soft: lỗi RAG KHÔNG được làm hỏng cả đợt — thiếu sách/timeout/embedding
    // hỏng thì câu đó chỉ không có trích dẫn, các rule/solver vẫn chạy như cũ.
    let ragOn = ragConfig().inPipeline;
    let ragTruncated = false;
    const citationsByQ = new Map();
    if (ragOn && questions.length) {
      try {
        if (!hasAnyTextbook()) {
          ragOn = false;
        } else {
          const items = questions.map((q) => ({ key: q.id, text: questionTextOf(q) }));
          const res = await Promise.race([
            retrieveMany({ items, subject: check.subject, grade: check.grade, bookSeries: check.book_series }),
            new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error("RAG timeout"), { code: "RAG_TIMEOUT" })), ragConfig().timeoutMs)),
          ]);
          for (const [k, v] of res) {
            // `truncated` = kho SGK lớn hơn giới hạn quét, KHÔNG phải "không có nguồn".
            // Phải báo ra thay vì im lặng để GV không tưởng đã đối chiếu hết.
            if (v?.truncated) ragTruncated = true;
            if (v?.status === "found" && v.citations?.length) citationsByQ.set(k, v.citations);
          }
          const cinIns = db.prepare("INSERT INTO citations(id,question_id,ord,textbook_id,title,chapter,page,page_source,score,content,text_source,at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)");
          const now = new Date().toISOString();
          questions.forEach((q, i) => {
            for (const c of citationsByQ.get(q.id) || []) {
              cinIns.run(randomUUID(), q.id, i + 1, c.textbook_id || null, c.title || "", c.chapter || null, c.page ?? null, c.page_source || "estimated", c.score ?? null, c.content || "", c.text_source || null, now);
            }
          });
        }
      } catch (e) {
        ragOn = false;
        console.error("[rag] bỏ qua RAG trong pipeline:", e?.code || e?.message || e);
      }
    }

    // ================= PHA 1: rules + solver (nhanh, chạy cho MỌI câu) =================
    // Solver nhóm T spawn tiến trình Python nên cũng phải giới hạn số luồng.
    const phase1Items = questions.map((q) => {
      const ruleFindings = runRules(q, check, allQs);
      return {
        q,
        ruleFindings,
        myCitations: citationsByQ.get(q.id) || null,
        isInsufficient: ruleFindings.some((f) => f.category === "noi_dung_chua_du"),
        solver: null,
        solverNote: null,
      };
    });
    await mapLimit(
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
    // Ghi kết quả pha 1 vào DB TRƯỚC khi gọi AI: nếu pha 2 lỗi/timeout thì câu nào
    // đã có kết luận vẫn còn, thay vì mất trắng cả đợt.
    for (const it of phase1Items) {
      writeFindings(it.q, aggregate(it.q, check, it.ruleFindings, { solver: it.solver, llm: it.solverNote, citations: it.myCitations }));
      setAi.run(0, "pending", it.q.id);
    }
    const phase1Ms = Date.now() - started;

    // ================= PHA 2: AI (I/O chậm, chạy SONG SONG, có ngân sách câu) =================
    const hasAns = Number(check.has_answer ?? 1) !== 0;
    const candidates = [];
    let aiLeft = cfg.hasKey ? aiBudget : 0;
    for (const it of phase1Items) {
      const q = it.q;
      if (it.isInsufficient) { setAi.run(0, "khong_du_du_lieu", q.id); continue; }
      if (!cfg.hasKey) { setAi.run(0, "chua_cau_hinh_key", q.id); continue; }
      const needArgue = it.solver?.matchLetter && q.expected_answer && it.solver.matchLetter !== q.expected_answer;
      const lowConf = it.ruleFindings.some((f) => f.confidence === "thấp" || (hasAns && f.category === "thieu_dap_an"));
      const hasCitations = Array.isArray(it.myCitations) && it.myCitations.length > 0;
      const wantDeep = deep && aiLeft > 0;
      if (!(needArgue || lowConf || wantDeep || hasCitations)) { setAi.run(0, "khong_can_ai", q.id); continue; }
      if (aiLeft <= 0) { setAi.run(0, "het_ngan_sach_ai", q.id); continue; }
      aiLeft--;
      candidates.push(it);
    }

    await mapLimit(candidates, llmConc, async (it) => {
      const blind = await solveBlind(it.q, it.myCitations);
      let llm = null;
      if (!blind?.status) {
        if (it.q.expected_answer) {
          llm = await counterArgue(it.q, blind.answer || "", it.myCitations);
        } else {
          llm = blind;
        }
      } else if (blind?.status === "fallback") {
        llm = blind;
      }
      addUsage(usage, blind?.usage);
      addUsage(usage, llm?.usage);
      // Ghi đè findings của câu: xoá bản pha 1 rồi insert bản đầy đủ (không nhân bản).
      delFins.run(it.q.id);
      writeFindings(it.q, aggregate(it.q, check, it.ruleFindings, { solver: it.solver, llm, citations: it.myCitations }));
      setAi.run(1, null, it.q.id);
    });
    const aiSkipped = phase1Items.filter((it) => {
      const row = db.prepare("SELECT ai_checked FROM questions WHERE id=?").get(it.q.id);
      return !row?.ai_checked;
    }).length;
    // Ghi log chi phí AI (T18). costUSD = 0 nếu chưa điền LLM_PRICE_IN/OUT.
    const costUSD = (usage.inputTokens / 1e6) * cfg.priceIn + (usage.outputTokens / 1e6) * cfg.priceOut;
    recordCost({ checkId: id, model: cfg.hasKey ? `${cfg.provider}/${cfg.model}` : "rules-only", ...usage, costUSD });
    db.prepare("UPDATE checks SET status='done' WHERE id=?").run(id);
    res.json({
      check_id: id,
      status: "done",
      finding_count: count,
      elapsed_ms: Date.now() - started,
      phase1_ms: phase1Ms,
      model: cfg.hasKey ? `${cfg.provider}/${cfg.model}` : "rules-only",
      usage: { ...usage, costUSD },
      rag: { enabled: ragOn, questions_with_source: citationsByQ.size, truncated: ragTruncated },
      // Phủ kín AI: nói rõ đã kiểm bao nhiêu câu, bỏ qua bao nhiêu. Không hứa "kiểm cả đề".
      ai: { checked: candidates.length, skipped: aiSkipped, budget: aiBudget, total_questions: questions.length },
    });
  } catch (e) { next(e); }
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
    const check = getOwnedCheck(id);
    const questions = db.prepare("SELECT * FROM questions WHERE check_id=? ORDER BY ord").all(id);
    const rawFindings = db.prepare("SELECT * FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").all(id);
    const findings = rawFindings.map(enrichFinding);
    const byQ = new Map(questions.map((q) => [q.id, { ...q, findings: [], citations: [] }]));
    for (const f of findings) byQ.get(f.question_id)?.findings.push(f);
    // T17: trích dẫn SGK theo từng câu (màn C hiển thị nguồn cho từng câu).
    for (const c of db.prepare(
      "SELECT question_id, ord, textbook_id, title, chapter, page, page_source, score, content, text_source FROM citations WHERE question_id IN (SELECT id FROM questions WHERE check_id=?) ORDER BY ord, score DESC"
    ).all(id)) {
      byQ.get(c.question_id)?.citations.push(c);
    }
    const counts = { blocker: 0, review: 0, warning: 0, hint: 0, info: 0, ok: 0 };
    for (const f of findings) if (counts[f.severity] !== undefined) counts[f.severity]++;
    const stats = buildQuestionStats(questions, findings);
    const done = questions.filter((q) => byQ.get(q.id)?.findings.length).length;
    const ragOn = ragConfig().inPipeline && hasAnyTextbook();
    // Trạng thái RAG từng câu. Suy ra lúc đọc thay vì lưu: rẻ hơn và không lệch khỏi
    // dữ liệu citations thật. Câu KHÔNG có trích dẫn phải nói rõ là không có —
    // im lặng khiến GV tưởng hệ thống đã đối chiếu rồi (nguy hiểm hơn nói thật).
    for (const q of byQ.values()) {
      q.rag_status = !ragOn ? "off" : q.citations.length ? "found" : "no_reference_found";
      if (q.rag_status === "no_reference_found") {
        q.rag_reason = "Không tìm thấy đoạn SGK đủ tin cậy cho câu này — KHÔNG có trích dẫn.";
      }
    }
    res.json({
      check,
      questions: [...byQ.values()],
      counts,
      question_stats: stats,
      progress: { done, total: questions.length, ai_done: stats.ai_checked, ai_total: questions.length },
      rag_enabled: ragOn,
    });
  } catch (e) { next(e); }
}

export function review(req, res, next) {
  try {
    const { qid } = req.params;
    const { finding_id, action } = req.body ?? {};
    if (!["confirmed", "rejected", "needs_expert"].includes(action)) throw err("BAD_ACTION", "Hành động không hợp lệ.", 400);
    const f = db.prepare("SELECT * FROM findings WHERE id=?").get(finding_id);
    if (!f) throw err("NOT_FOUND", "Không tìm thấy cảnh báo.", 404);
    // Chặn IDOR: question phải thuộc check của user hiện tại
    const owner = db.prepare("SELECT q.id FROM questions q JOIN checks c ON c.id=q.check_id WHERE q.id=? AND c.user_id=?").get(qid, CURRENT_USER);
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
    const check = getOwnedCheck(id);
    const questions = db.prepare("SELECT * FROM questions WHERE check_id=? ORDER BY ord").all(id);
    const nQ = questions.length;
    const rawFindings = db.prepare("SELECT f.*, q.ord, q.content, q.expected_answer AS q_expected_answer FROM findings f JOIN questions q ON q.id=f.question_id WHERE q.check_id=? ORDER BY q.ord").all(id);
    const findings = rawFindings.map(enrichFinding);
    const confirmed = findings.filter((f) => f.status === "confirmed");
    const pending = findings.filter((f) => f.status === "pending");
    const needsExpert = findings.filter((f) => f.status === "needs_expert");
    const okQ = db.prepare("SELECT COUNT(*) AS c FROM questions WHERE check_id=? AND id NOT IN (SELECT question_id FROM findings WHERE severity != 'ok')").get(id).c;
    // Đếm theo MỨC ĐỘ để bảng tổng khớp màu thẻ cảnh báo (không theo trạng thái duyệt)
    const sev = db.prepare("SELECT severity, COUNT(*) AS c FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?) GROUP BY severity").all(id);
    const severity_counts = { blocker: 0, review: 0, warning: 0, hint: 0, info: 0 };
    for (const r of sev) if (severity_counts[r.severity] !== undefined) severity_counts[r.severity] = r.c;
    const cfg = llmConfig();
    // T17: trích dẫn SGK theo câu + thống kê RAG (bao nhiêu câu có/không có nguồn).
    const citations = db.prepare(
      "SELECT question_id, ord, textbook_id, title, chapter, page, page_source, score, content, text_source FROM citations WHERE question_id IN (SELECT id FROM questions WHERE check_id=?) ORDER BY ord, score DESC"
    ).all(id);
    const citedQids = new Set(citations.map((c) => c.question_id));
    // Lý do bỏ qua AI theo mã (hang_dieu_ke... -> số câu) để báo cáo nói rõ.
    const skipReasons = {};
    for (const q of questions) {
      if (Number(q.ai_checked ?? 0) === 1) continue;
      const k = q.ai_skip_reason || "chua_chay";
      skipReasons[k] = (skipReasons[k] || 0) + 1;
    }
    res.json({
      check,
      summary: { total_questions: nQ, confirmed: confirmed.length, pending: pending.length, needs_expert: needsExpert.length, ok_questions: okQ, severity_counts, question_stats: buildQuestionStats(questions, findings) },
      findings,
      confirmed, pending, needs_expert: needsExpert,
      citations,
      rag: {
        enabled: ragConfig().inPipeline && hasAnyTextbook(),
        questions_with_source: citedQids.size,
        questions_without_source: nQ - citedQids.size,
      },
      // Phủ kín AI — báo cáo E in để GV biết đề đã kiểm tới đâu.
      ai_coverage: {
        total_questions: nQ,
        ai_checked: questions.filter((q) => Number(q.ai_checked ?? 0) === 1).length,
        ai_skipped: questions.filter((q) => Number(q.ai_checked ?? 0) !== 1).length,
        skip_reasons: skipReasons,
      },
      scope_note: scopeNote(check),
      model: cfg.hasKey ? `${cfg.provider}/${cfg.model}` : "rules-only",
      generated_at: new Date().toISOString(),
    });
  } catch (e) { next(e); }
}

export function removeCheck(req, res, next) {
  try {
    getOwnedCheck(req.params.id); // chặn xóa đề của người khác
    db.prepare("DELETE FROM findings WHERE question_id IN (SELECT id FROM questions WHERE check_id=?)").run(req.params.id);
    db.prepare("DELETE FROM questions WHERE check_id=?").run(req.params.id);
    db.prepare("DELETE FROM checks WHERE id=?").run(req.params.id);
    res.json({ ok: true });
  } catch (e) { next(e); }
}

export function getMe(req, res, next) {
  try {
    const u = ensureUser();
    const quota = Number(u.monthly_quota ?? 30);
    const used = Number(u.used_this_month ?? 0);
    const premium = String(u.plan || "free").toLowerCase() === "premium" || String(process.env.QUOTA_UNLIMITED || "") === "1";
    res.json({
      user: {
        id: u.id, display_name: u.display_name, plan: premium ? "premium" : u.plan,
        monthly_quota: quota, used_this_month: used,
        // FE dùng để hiện banner upsell + chặn sớm trước khi gọi API.
        quota_left: premium ? null : Math.max(0, quota - used),
        unlimited: premium,
      },
      ai_cost: totalCost(), // T18: tổng cost đã ghi — để T21 đo đơn giá thực/câu
    });
  } catch (e) { next(e); }
}

function guessGroup(subject = "") {
  const s = subject.toLowerCase();
  if (/toán|toan|lý|ly|hóa|hoa|vật lý|vat ly/.test(s)) return "T";
  if (/anh|tiếng anh|tieng anh|tin học|tin hoc/.test(s)) return "N";
  return "H";
}

function scopeNote(check) {
  if (!check) return "";
  if (check.group_kind === "T") return "Nhóm tính toán: đáp án số đã đối chiếu bằng solver sandbox (computed) + rules; LLM chỉ phản biện khi lệch.";
  if (check.group_kind === "N") return "Nhóm ngôn ngữ/quy tắc: chỉ kiểm cấu trúc và lỗi cơ bản (rule), tối đa Nên xem — không kết luận nghĩa văn chương.";
  return "Nhóm hiểu/nhận định: AI chỉ gợi ý (llm-suggest), CHƯA thể kết luận — giáo viên quyết định cuối cùng.";
}


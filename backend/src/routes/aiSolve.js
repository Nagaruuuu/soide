// POST /api/checks/:id/ai-solve — AI Independent Solver (opt-in).
// Giải mù từng câu RỒI mới đối chiếu đáp án dự kiến (compare riêng).
// Body: { ords?: number[] (ưu tiên), questionType?, maxQuestions?, scope? }
// Không ords -> fallback câu có findings error/review (tối đa limit).
import { Router } from "express";
import { randomUUID } from "node:crypto";
import { db } from "../db/db.js";
import { solveQuestions, solveConfig } from "../modules/independentSolver/solver.js";
import { compareSolution } from "../modules/independentSolver/compare.js";
import { createProvider, aiError } from "../modules/aiReview/provider.js";
import { makeRefProvider } from "../modules/knowledge/attach.js";
import { citationLabel } from "../modules/aggregator/aggregator.js";
import { getOwnedCheck } from "./checks.js";
import { reqUserId } from "../modules/auth/auth.js";
import { reserveQuota, releaseQuota, recordCost } from "../modules/quota/quota.js";

const r = Router();

r.post("/checks/:id/ai-solve", async (req, res, next) => {
  let reserved = 0;
  let settled = false;
  let userId = null;
  try {
    const { id } = req.params;
    const b = req.body ?? {};
    userId = reqUserId(req);
    const check = getOwnedCheck(id, userId);
    const cfg = solveConfig();
    if (b.maxQuestions != null) cfg.maxQuestions = Math.max(1, Math.min(10, Number(b.maxQuestions) || cfg.maxQuestions));
    let provider;
    try {
      provider = createProvider(cfg);
    } catch (e) {
      return next(e.code === "NO_KEY"
        ? aiError("NO_KEY", "Chưa cấu hình LLM_API_KEY nên không chạy giải độc lập (rule-based vẫn đầy đủ).", 400, false)
        : e);
    }
    const dbQs = db.prepare("SELECT * FROM questions WHERE check_id=? ORDER BY ord").all(id);
    if (!dbQs.length) {
      const e = new Error("Chưa có câu hỏi nào trong lần kiểm tra.");
      e.status = 400; e.code = "INPUT_EMPTY";
      throw e;
    }
    let targets = dbQs;
    if (Array.isArray(b.ords) && b.ords.length) {
      const want = new Set(b.ords.map(Number));
      targets = dbQs.filter((q) => want.has(q.ord));
      if (!targets.length) {
        const e = new Error("Danh sách ords không khớp câu nào trong đề.");
        e.status = 400; e.code = "INPUT_EMPTY";
        throw e;
      }
    } else {
      // fallback: câu có cảnh báo error/review từ các bước trước
      const flagged = new Set(db.prepare(
        "SELECT question_id FROM findings WHERE severity IN ('blocker','review') AND question_id IN (SELECT id FROM questions WHERE check_id=?)"
      ).all(id).map((row) => row.question_id));
      const risky = dbQs.filter((q) => flagged.has(q.id));
      targets = risky.length ? risky : dbQs;
    }
    const toCharge = Math.min(targets.length, cfg.maxQuestions);
    // Đặt chỗ quota NGUYÊN TỬ trước khi gọi LLM (chặn race condition gửi song song).
    reserveQuota(toCharge, userId);
    reserved = toCharge;

    const resolvedType = b.questionType
      || (check.question_format === "essay" ? "essay" : (check.question_format === "mixed" ? "mixed" : "single"));
    const scope = {
      subject: check.subject || b.scope?.subject,
      grade: check.grade || b.scope?.grade,
      bookSeries: check.book_series || b.scope?.bookSeries,
      scope: b.scope?.scope,
      questionType: resolvedType,
    };
    // Dấu vết chống lộ: solver KHÔNG bao giờ nhận reviewer conclusions (ký để rõ).
    // RAG opt-in (mặc định tắt), gắn sau rào chắn mù trong solver.
    const referencesUsed = {};
    const refProvider = b.useReferences === true
      ? makeRefProvider({ subject: scope.subject, grade: scope.grade, bookSeries: scope.bookSeries, userId: check.user_id }, referencesUsed)
      : null;
    const { solutions, usage, skipped, meta } = await solveQuestions({
      questions: targets, scope, reviewerConclusions: [], provider, cfg, refProvider,
    });

    const actualCharged = usage?.calls > 0 ? Math.min(toCharge, solutions.length) : 0;
    if (actualCharged < reserved) {
      releaseQuota(reserved - actualCharged, userId);
    }
    settled = true;

    if (usage?.calls > 0) {
      recordCost({ checkId: id, userId, model: meta?.model || cfg.model, inputTokens: usage.inputTokens || 0, outputTokens: usage.outputTokens || 0, cachedTokens: usage.cachedInputTokens || 0, costUSD: usage.costUSD || 0 });
    }
    const delPrev = db.prepare(
      `DELETE FROM findings
       WHERE question_id=?
         AND verification_method='llm-suggest'
         AND category IN ('ai_solution_mismatch', 'ai_solution_suggest', 'ai_solution_needs_review')`
    );
    const finsIns = db.prepare("INSERT INTO findings(id,question_id,severity,category,evidence,expected_answer,suggested_answer,fix_suggestion,confidence,verification_method,status,source_reference) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)");
    const saved = [];
    const comparisons = [];
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const s of solutions) {
        const q = dbQs.find((x) => (x.ord === s.questionNumber));
        if (!q) {
          skipped.push({ questionNumber: s.questionNumber, reason: "Kết quả giải trỏ số câu không có trong đề." });
          continue;
        }
        // Xoá findings ai-solve cũ của câu này trước khi ghi mới để không nhân bản.
        delPrev.run(q.id);
        const cmp = compareSolution(s, q.expected_answer);
        comparisons.push({ ...cmp, codeChecked: !!s.codeChecked });
        if (cmp.verdict === "match") continue; // khớp thì không lưu, tránh nhiễu
        const isMismatch = cmp.verdict === "mismatch";
        const isSuggest = cmp.verdict === "suggest";
        const fid = randomUUID();
        const evidence = isMismatch
          ? `Giải độc lập chọn ${cmp.independentAnswer}, đáp án dự kiến ${cmp.expectedAnswer}. Lập luận: ${s.reasoningSummary}`
          : isSuggest
            ? `AI giải độc lập đề xuất đáp án ${cmp.independentAnswer}. Lập luận: ${s.reasoningSummary}`
            : `Chưa đối chiếu được (${s.status}). ${s.reasoningSummary}`;
        const qCitations = b.useReferences === true ? (referencesUsed[q.ord] || null) : null;
        const sourceRef = citationLabel(qCitations, evidence) || null;
        finsIns.run(fid, q.id, isMismatch ? "review" : "hint",
          isMismatch ? "ai_solution_mismatch" : isSuggest ? "ai_solution_suggest" : "ai_solution_needs_review",
          evidence.slice(0, 900), q.expected_answer ?? "", (isMismatch || isSuggest) ? (cmp.independentAnswer ?? "") : "",
          isMismatch ? "GV kiểm tra lại đáp án dự kiến — mismatch chưa kết luận bên nào đúng."
            : isSuggest ? "Đề xuất từ giải mù — GV kiểm tra rồi chốt đáp án."
            : "GV xem xét bổ sung dữ kiện/làm rõ câu hỏi.",
          "thấp", "llm-suggest", "pending", sourceRef);
        saved.push({ id: fid, question_id: q.id, questionNumber: q.ord, severity: isMismatch ? "review" : "hint", source_reference: sourceRef, ...cmp });
      }
      db.exec("COMMIT");
    } catch (txErr) {
      try { db.exec("ROLLBACK"); } catch {}
      throw txErr;
    }
    res.json({
      check_id: id,
      solved: solutions.length,
      comparisons,
      findings: saved,
      usage: { ...usage, model: meta.model },
      skipped,
      ...(b.useReferences === true ? { referencesUsed } : {}),
      meta: { ...meta, confidence: "omitted (chưa hiệu chỉnh — không bịa điểm số)" },
    });
  } catch (e) {
    if (!settled && reserved > 0 && userId) {
      try { releaseQuota(reserved, userId); } catch {}
    }
    next(e);
  }
});

export default r;

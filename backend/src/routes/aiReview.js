// POST /api/checks/:id/ai-review — AI Question Reviewer (opt-in, sau run).
// Lưu findings llm-suggest vào DB để hiện cùng C_Results/E_Report.
// Body: { questionType?, hasAnswerKey?, maxQuestions? }
import { Router } from "express";
import { randomUUID } from "node:crypto";
import { db } from "../db/db.js";
import { validateExam } from "../modules/validator/validate.js";
import { reviewQuestions } from "../modules/aiReview/review.js";
import { createProvider, aiConfig, aiError } from "../modules/aiReview/provider.js";
import { makeRefProvider } from "../modules/knowledge/attach.js";
import { aggregate } from "../modules/aggregator/aggregator.js";
import { getOwnedCheck } from "./checks.js";
import { reqUserId } from "../modules/auth/auth.js";
import { reserveQuota, releaseQuota, recordCost } from "../modules/quota/quota.js";

const r = Router();

r.post("/checks/:id/ai-review", async (req, res, next) => {
  let reserved = 0;
  let settled = false;
  let userId = null;
  try {
    const { id } = req.params;
    const b = req.body ?? {};
    userId = reqUserId(req);
    const check = getOwnedCheck(id, userId);
    const cfg = aiConfig();
    if (b.maxQuestions != null) cfg.maxQuestions = Math.max(1, Math.min(20, Number(b.maxQuestions) || cfg.maxQuestions));
    let provider;
    try {
      provider = createProvider(cfg);
    } catch (e) {
      return next(e.code === "NO_KEY"
        ? aiError("NO_KEY", "Chưa cấu hình LLM_API_KEY nên không chạy AI review (rule-based vẫn đầy đủ).", 400, false)
        : e);
    }
    const dbQs = db.prepare("SELECT * FROM questions WHERE check_id=? ORDER BY ord").all(id);
    if (!dbQs.length) {
      const e = new Error("Chưa có câu hỏi nào trong lần kiểm tra.");
      e.status = 400; e.code = "INPUT_EMPTY";
      throw e;
    }
    const toCharge = Math.min(dbQs.length, cfg.maxQuestions);
    // Đặt chỗ quota NGUYÊN TỬ trước khi gọi LLM (chặn race condition gửi song song).
    reserveQuota(toCharge, userId);
    reserved = toCharge;

    const resolvedType = b.questionType
      || (check.question_format === "essay" ? "essay" : (check.question_format === "mixed" ? "mixed" : "single"));
    const resolvedHasAnswer = b.hasAnswerKey != null ? b.hasAnswerKey === true : Boolean(check.has_answer);
    const v = validateExam({
      questions: dbQs,
      questionType: resolvedType,
      hasAnswerKey: resolvedHasAnswer,
    });
    // RAG opt-in (mặc định tắt): trích dẫn sách khớp môn/lớp vào prompt
    const referencesUsed = {};
    const refProvider = b.useReferences === true
      ? makeRefProvider({ subject: check.subject, grade: check.grade, bookSeries: check.book_series, userId: check.user_id }, referencesUsed)
      : null;
    const { findings, usage, skipped, meta } = await reviewQuestions({
      questions: dbQs, validatorIssues: v.issues, provider, cfg, refProvider,
    });

    const targetSlice = dbQs.slice(0, toCharge);
    const targetNums = new Set(targetSlice.map((q) => q.ord));
    const skippedTargetNums = new Set(
      (skipped || []).map((s) => s?.questionNumber).filter((n) => n != null && targetNums.has(n))
    );
    const actualCharged = usage?.calls > 0 ? Math.max(0, toCharge - skippedTargetNums.size) : 0;
    if (actualCharged < reserved) {
      releaseQuota(reserved - actualCharged, userId);
    }
    settled = true;

    if (usage?.calls > 0) {
      recordCost({ checkId: id, userId, model: meta?.model || cfg.model, inputTokens: usage.inputTokens || 0, outputTokens: usage.outputTokens || 0, cachedTokens: usage.cachedInputTokens || 0, costUSD: usage.costUSD || 0 });
    }
    // Map questionNumber -> question id; AI không bao giờ blocker (aggregator ép).
    const byNum = new Map(dbQs.map((q) => [q.ord, q]));
    const delPrev = db.prepare(
      `DELETE FROM findings
       WHERE question_id=?
         AND verification_method='llm-suggest'
         AND category LIKE 'ai_%'
         AND category NOT LIKE 'ai_solution_%'
         AND category NOT LIKE 'ai_cross_%'`
    );
    const finsIns = db.prepare("INSERT INTO findings(id,question_id,severity,category,evidence,expected_answer,suggested_answer,fix_suggestion,confidence,verification_method,status,source_reference) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)");
    const saved = [];
    db.exec("BEGIN IMMEDIATE");
    try {
      // Xoá findings ai-review cũ của các câu đã được chạy lại để không nhân bản vô hạn.
      if (usage?.calls > 0) {
        for (const q of targetSlice) {
          if (!skippedTargetNums.has(q.ord)) delPrev.run(q.id);
        }
      }
      for (const f of findings) {
        const q = byNum.get(f.questionNumber);
        if (!q) {
          skipped.push({ questionNumber: f.questionNumber, reason: "AI trả số câu không có trong đề." });
          continue;
        }
        const qCitations = b.useReferences === true ? (referencesUsed[q.ord] || null) : null;
        const mapped = aggregate(q, check, [], { aiReview: [f], citations: qCitations });
        for (const m of mapped) {
          const fid = randomUUID();
          finsIns.run(fid, q.id, m.severity, m.category, m.evidence, m.expected_answer ?? "", m.suggested_answer ?? "", m.fix_suggestion ?? "", m.confidence ?? "thấp", m.verification_method ?? "llm-suggest", "pending", m.source_reference ?? null);
          saved.push({ id: fid, question_id: q.id, questionNumber: q.ord, ...f, severity: m.severity, source_reference: m.source_reference ?? null });
        }
      }
      db.exec("COMMIT");
    } catch (txErr) {
      try { db.exec("ROLLBACK"); } catch {}
      throw txErr;
    }
    res.json({
      check_id: id,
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

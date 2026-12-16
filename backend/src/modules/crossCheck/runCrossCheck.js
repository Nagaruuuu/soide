// Chạy 2 solver MÙ song song cho từng câu, so sánh, và chỉ gọi trọng tài khi lệch.
// Module này không ghi DB; caller (routes/checks.js) quyết định lưu gì.
import { solveOne, solveBatch } from "../independentSolver/solver.js";
import { mapLimit } from "../util/mapLimit.js";
import { crossCheckSolution } from "./crossCheck.js";
import { adjudicate } from "./adjudicate.js";
import { getAiBatchSize } from "../llm/batchSolver.js";

function normLetter(v) {
  const m = String(v ?? "").trim().match(/^([A-F])(?![\p{L}\d])(?:\s*[).:\-–]|$)/iu);
  return m ? m[1].toUpperCase() : null;
}

function costOf(usage = {}, cfg = {}) {
  const cached = Math.min(usage.cachedInputTokens || 0, usage.inputTokens || 0);
  const miss = Math.max(0, (usage.inputTokens || 0) - cached);
  const cachePrice = cfg.cacheHitPriceIn ?? cfg.priceIn ?? 0;
  return (miss / 1e6) * (cfg.priceIn || 0)
    + (cached / 1e6) * cachePrice
    + ((usage.outputTokens || 0) / 1e6) * (cfg.priceOut || 0);
}

function addUsage(a, b = {}) {
  a.inputTokens += b.inputTokens || 0;
  a.outputTokens += b.outputTokens || 0;
  a.cachedInputTokens += b.cachedInputTokens || 0;
  a.latencyMs += b.latencyMs || 0;
  a.calls += b.calls || 0;
  a.batchCalls = (a.batchCalls || 0) + (b.batchCalls || 0);
  a.cacheHits = (a.cacheHits || 0) + (b.cacheHit ? 1 : 0);
  a.retries = (a.retries || 0) + (b.retries || 0);
  a.rateLimited = (a.rateLimited || 0) + (b.rateLimited || 0);
}

function shouldAdjudicate(cross) {
  return ["mismatch", "disagree"].includes(cross?.verdict)
    && cross?.severity
    && cross.category !== "ai_cross_suggest";
}

function formatCitationSuffix(evidenceVi, citation) {
  const cite = String(citation || "").trim();
  if (!cite) return "";
  if (String(evidenceVi || "").includes(cite)) return "";
  return ` (${cite})`;
}

export async function runCrossCheck({
  questions = [],
  scope = {},
  primaryProvider,
  secondaryProvider,
  primaryCfg = {},
  secondaryCfg = {},
  citationsByQuestion = new Map(),
  codeResultByQuestion = new Map(),
  adjudicatorProvider = null,
  adjudicatorCfg = {},
  adjudicatorMax = 20,
  concurrency = 3,
  maxCostUSD = 0,
  skipFindingQuestionIds = new Set(),
  verifySgkOnMatch = null,
  verifySgk = true,
} = {}) {
  const rows = [];
  const skipped = [];
  const usage = {
    primary: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, latencyMs: 0, calls: 0, costUSD: 0, batchCalls: 0, cacheHits: 0, retries: 0, rateLimited: 0 },
    secondary: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, latencyMs: 0, calls: 0, costUSD: 0, batchCalls: 0, cacheHits: 0, retries: 0, rateLimited: 0 },
    adjudicator: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, latencyMs: 0, calls: 0, costUSD: 0, batchCalls: 0, cacheHits: 0, retries: 0, rateLimited: 0 },
  };
  let adjudicated = 0;
  let stopped = false;
  let stopReason = "";
  let spentUSD = 0;

  const validKinds = new Set(["mcq", "true_false", "short_answer", "essay"]);
  const prepareItem = (q, idx = 0) => {
    const num = q._num ?? q.ord ?? null;
    const citations = citationsByQuestion.get?.(q.id) ?? citationsByQuestion[q.id] ?? null;
    const codeResult = codeResultByQuestion.get?.(q.id) ?? codeResultByQuestion[q.id];
    const hasAnyOpt = [q.opt_a, q.opt_b, q.opt_c, q.opt_d, q.opt_e, q.opt_f].some((o) => String(o ?? "").trim() !== "");
    let qKind = validKinds.has(q.question_kind) ? q.question_kind : "";
    if (!qKind) {
      if (scope?.questionType === "essay") qKind = "essay";
      else if (!hasAnyOpt && (scope?.questionType === "mixed" || !normLetter(q.expected_answer))) qKind = "essay";
      else qKind = "mcq";
    }
    const isEssay = qKind === "essay";
    const qScope = { ...scope, questionType: qKind === "mcq" ? "choice" : qKind };
    return { question: q, id: String(q.id ?? num ?? `q_${idx}`), num, citations, codeResult, qKind, isEssay, scope: qScope };
  };

  const evaluateSolvedPair = async (item, p, s) => {
    const { question: q, num, citations, codeResult, qKind, isEssay } = item;
    const pCost = costOf(p?.usage, primaryCfg);
    const sCost = costOf(s?.usage, secondaryCfg);
    spentUSD += pCost + sCost;
    if (p?.error?.code === "RATE_LIMITED" || s?.error?.code === "RATE_LIMITED") {
      stopped = true;
      stopReason = "Một model bị giới hạn tốc độ — dừng đối chiếu chéo để tránh dồn lỗi.";
    }
    if (!p?.solution && !s?.solution) {
      return { question: q, primary: p, secondary: s, pCost, sCost, skipped: p?.skipped || s?.skipped || { questionNumber: num, reason: "Cả 2 model đều lỗi." } };
    }
    let cross = crossCheckSolution({
      primary: p?.solution,
      secondary: s?.solution,
      expectedAnswer: q.expected_answer,
      codeResult,
      primaryModel: primaryProvider?.name || "Model 1",
      secondaryModel: secondaryProvider?.name || "Model 2",
      isEssay,
      questionKind: qKind,
    });

    let adjudication = null;
    if (!stopped && shouldAdjudicate(cross) && adjudicatorProvider && adjudicated < adjudicatorMax) {
      adjudicated++;
      adjudication = await adjudicate({
        question: q,
        primary: p?.solution,
        secondary: s?.solution,
        expectedAnswer: q.expected_answer,
        citations,
        provider: adjudicatorProvider,
        cfg: adjudicatorCfg,
        isEssay,
      });
      if (adjudication.error_code === "RATE_LIMITED") {
        stopped = true;
        stopReason = "Model trọng tài bị giới hạn tốc độ — dừng đối chiếu chéo.";
      }
      addUsage(usage.adjudicator, adjudication.usage || {});
      const adjCost = costOf(adjudication.usage || {}, adjudicatorCfg);
      usage.adjudicator.costUSD += adjCost;
      spentUSD += adjCost;
      const citeSuffix = formatCitationSuffix(adjudication.evidence_vi, adjudication.citation);
      if (adjudication.verdict === "alternative_correct" && adjudication.suggested_answer) {
        cross = {
          ...cross,
          suggested_answer: adjudication.suggested_answer,
          evidence: `${cross.evidence}\nTrọng tài: ${adjudication.evidence_vi}${citeSuffix}`.slice(0, 2400),
        };
      } else if (adjudication.verdict === "teacher_correct") {
        cross = {
          ...cross,
          suggested_answer: "",
          evidence: `${cross.evidence}\nTrọng tài nghiêng về đáp án GV: ${adjudication.evidence_vi}${citeSuffix}`.slice(0, 2400),
        };
      } else {
        cross = {
          ...cross,
          suggested_answer: "",
          evidence: `${cross.evidence}\nTrọng tài chưa kết luận: ${adjudication.evidence_vi}${citeSuffix}`.slice(0, 2400),
        };
      }
    } else if (!stopped && cross.verdict === "match" && Array.isArray(citations) && citations.length > 0 && q.expected_answer) {
      // Cả 2 solver đều trùng GV nhưng có trích dẫn SGK: kiểm tra soi vi mô câu chữ SGK
      // (tránh bỏ sót bẫy "đúng công nghệ thực tế nhưng lệch câu chữ SGK").
      if (typeof verifySgkOnMatch === "function") {
        const sgkOut = await verifySgkOnMatch({
          question: q,
          primary: p?.solution,
          secondary: s?.solution,
          expectedAnswer: q.expected_answer,
          citations,
          isEssay,
        });
        if (sgkOut && sgkOut.severity && sgkOut.severity !== "ok") {
          cross = {
            ...cross,
            verdict: "sgk_mismatch",
            severity: sgkOut.severity,
            category: sgkOut.category || "thuat_ngu_khong_chuan_sgk",
            evidence: `${cross.evidence}\nĐối chiếu SGK: ${sgkOut.evidence || ""}`.slice(0, 2400),
            suggested_answer: sgkOut.suggested_answer || "",
            fix_suggestion: sgkOut.fix_suggestion || "Đối chiếu lại câu chữ đáp án với nguyên văn SGK.",
            confidence: sgkOut.confidence || "vừa",
          };
        }
      } else if (verifySgk && adjudicatorProvider && adjudicated < adjudicatorMax) {
        adjudicated++;
        adjudication = await adjudicate({
          question: q,
          primary: p?.solution,
          secondary: s?.solution,
          expectedAnswer: q.expected_answer,
          citations,
          provider: adjudicatorProvider,
          cfg: adjudicatorCfg,
          isEssay,
        });
        if (adjudication.error_code === "RATE_LIMITED") {
          stopped = true;
          stopReason = "Model trọng tài bị giới hạn tốc độ — dừng đối chiếu chéo.";
        }
        addUsage(usage.adjudicator, adjudication.usage || {});
        const adjCost = costOf(adjudication.usage || {}, adjudicatorCfg);
        usage.adjudicator.costUSD += adjCost;
        spentUSD += adjCost;
        if (adjudication.verdict === "alternative_correct") {
          const citeSuffix = formatCitationSuffix(adjudication.evidence_vi, adjudication.citation);
          cross = {
            ...cross,
            verdict: "sgk_mismatch",
            severity: "review",
            category: "thuat_ngu_khong_chuan_sgk",
            suggested_answer: adjudication.suggested_answer || "",
            evidence: `${cross.evidence}\nĐối chiếu SGK (Trọng tài): ${adjudication.evidence_vi}${citeSuffix}`.slice(0, 2400),
            fix_suggestion: "Đối chiếu lại câu chữ câu hỏi/đáp án với nguyên văn SGK đã trích dẫn.",
            confidence: "vừa",
          };
        }
      }
    }

    const pIsQ = p?.solution?.isQuestion;
    const sIsQ = s?.solution?.isQuestion;
    let aiQuestionValid;
    if (pIsQ === false && sIsQ === false) aiQuestionValid = false;
    else if (pIsQ === false && !s?.solution && !p?.error && s?.error) aiQuestionValid = undefined;
    else if (sIsQ === false && !p?.solution && !s?.error && p?.error) aiQuestionValid = undefined;
    else if ((pIsQ === false || sIsQ === false) && p?.solution?.status !== "solved" && s?.solution?.status !== "solved") aiQuestionValid = false;
    else if (pIsQ === true || sIsQ === true) aiQuestionValid = true;
    else if (p?.solution?.status === "solved" || s?.solution?.status === "solved") aiQuestionValid = true;

    const skipFinding = skipFindingQuestionIds.has(q.id) || aiQuestionValid === false;
    const finding = cross.severity && !skipFinding ? {
      severity: cross.severity,
      category: cross.category,
      evidence: cross.evidence,
      expected_answer: q.expected_answer ?? "",
      suggested_answer: cross.suggested_answer || "",
      fix_suggestion: cross.fix_suggestion || "GV xem xét — hệ thống không kết luận thay GV.",
      confidence: cross.confidence || "thấp",
      verification_method: cross.verification_method || "llm-suggest",
    } : null;

    return {
      question: q,
      primary: p,
      secondary: s,
      cross,
      finding,
      aiQuestionValid,
      adjudication,
      pCost,
      sCost,
      skipped: cross.verdict === "needs_review" ? (p?.skipped || s?.skipped || null) : null,
    };
  };

  const effBatchSize = getAiBatchSize(primaryCfg);
  const tightBudgetSequential = concurrency === 1 && maxCostUSD > 0 && maxCostUSD < 0.01;
  const useBatching = effBatchSize > 1 && questions.length > 1 && !tightBudgetSequential;

  let results;
  if (useBatching) {
    results = [];
    const prepared = questions.map((q, idx) => prepareItem(q, idx));
    const waveSize = Math.max(effBatchSize, effBatchSize * Math.min(2, Math.max(1, concurrency)));
    for (let offset = 0; offset < prepared.length; offset += waveSize) {
      const wave = prepared.slice(offset, offset + waveSize);
      if (stopped) {
        for (const it of wave) results.push({ skipped: { questionNumber: it.num, reason: stopReason } });
        continue;
      }
      if (maxCostUSD > 0 && spentUSD >= maxCostUSD) {
        stopped = true;
        stopReason = `Chạm trần chi phí ${maxCostUSD} USD — chưa đối chiếu chéo.`;
        for (const it of wave) results.push({ skipped: { questionNumber: it.num, reason: stopReason } });
        continue;
      }
      const [pMap, sMap] = await Promise.all([
        solveBatch({ items: wave, provider: primaryProvider, cfg: primaryCfg, concurrency }),
        solveBatch({ items: wave, provider: secondaryProvider, cfg: secondaryCfg, concurrency }),
      ]);
      const waveRes = await mapLimit(wave, concurrency, async (it) =>
        evaluateSolvedPair(it, pMap.get(it.id), sMap.get(it.id))
      );
      results.push(...waveRes);
    }
  } else {
    results = await mapLimit(questions, concurrency, async (q, idx) => {
      const item = prepareItem(q, idx);
      if (stopped) return { skipped: { questionNumber: item.num, reason: stopReason } };
      if (maxCostUSD > 0 && spentUSD >= maxCostUSD) {
        stopped = true;
        stopReason = `Chạm trần chi phí ${maxCostUSD} USD — chưa đối chiếu chéo.`;
        return { skipped: { questionNumber: item.num, reason: stopReason } };
      }
      const [p, s] = await Promise.all([
        solveOne({ question: q, scope: item.scope, provider: primaryProvider, cfg: primaryCfg, citations: item.citations, codeResult: item.codeResult }),
        solveOne({ question: q, scope: item.scope, provider: secondaryProvider, cfg: secondaryCfg, citations: item.citations, codeResult: item.codeResult }),
      ]);
      return evaluateSolvedPair(item, p, s);
    });
  }

  for (let idx = 0; idx < results.length; idx++) {
    const r = results[idx];
    if (!r) continue;
    if (r._error) {
      const q = questions[idx];
      skipped.push({ questionNumber: q?._num ?? q?.ord ?? null, reason: `Lỗi đối chiếu (${r._error?.code || "INTERNAL"}).` });
      continue;
    }
    if (r.primary?.usage) addUsage(usage.primary, r.primary.usage);
    if (r.secondary?.usage) addUsage(usage.secondary, r.secondary.usage);
    usage.primary.costUSD += r.pCost || 0;
    usage.secondary.costUSD += r.sCost || 0;
    if (r.skipped && !r.cross) skipped.push(r.skipped);
    if (r.cross) rows.push({
      question: r.question,
      primary: r.primary?.solution || null,
      secondary: r.secondary?.solution || null,
      primaryError: r.primary?.error || null,
      secondaryError: r.secondary?.error || null,
      cross: r.cross,
      finding: r.finding,
      aiQuestionValid: r.aiQuestionValid,
      adjudication: r.adjudication,
    });
  }

  return {
    rows,
    skipped,
    usage,
    adjudicated,
    stopped,
    stopReason,
    totalCostUSD: usage.primary.costUSD + usage.secondary.costUSD + usage.adjudicator.costUSD,
    models: { primary: primaryProvider?.name, secondary: secondaryProvider?.name, adjudicator: adjudicatorProvider?.name || null },
  };
}

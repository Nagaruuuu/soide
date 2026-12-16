// Đối chiếu chéo 2 lời giải MÙ với đáp án GV. Module này KHÔNG gọi AI; chỉ so sánh
// 2 kết quả đã có và trả về finding descriptor trung thực.
//
// Nguyên tắc:
// - Không kết luận thay GV. Tối đa là `review` kèm bằng chứng.
// - Không tạo finding khi 2 model đều khớp đáp án GV.
// - Không gợi ý đáp án khi 2 model bất đồng hoặc chỉ có 1 model giải được.
// - Code solver (nhóm T) là bằng chứng độc lập miễn phí, dùng để hạ/giữ đúng mức.
import { deepseekConfig } from "../aiReview/provider.js";
import { solveConfig } from "../independentSolver/solver.js";
import { normLetter, normText, normalizeTrueFalseAnswer, shortAnswerMatches, answersMatch } from "../util/answerMatch.js";

export function crossCheckConfig() {
  const primary = solveConfig();
  const deepseek = {
    ...deepseekConfig(),
    maxOutputTokens: Number(process.env.DEEPSEEK_MAX_OUTPUT_TOKENS || 500),
  };
  const strongModel = String(process.env.LLM_MODEL_STRONG || "").trim();
  const useStrongFallback = !deepseek.hasKey
    && Boolean(strongModel)
    && strongModel !== primary.model
    && Boolean(primary.apiKey || primary.provider === "mock");

  const strongPriceIn = process.env.LLM_STRONG_PRICE_IN != null && String(process.env.LLM_STRONG_PRICE_IN).trim() !== ""
    ? Number(process.env.LLM_STRONG_PRICE_IN)
    : primary.priceIn;
  const strongPriceOut = process.env.LLM_STRONG_PRICE_OUT != null && String(process.env.LLM_STRONG_PRICE_OUT).trim() !== ""
    ? Number(process.env.LLM_STRONG_PRICE_OUT)
    : primary.priceOut;
  const strongCacheIn = process.env.LLM_STRONG_CACHE_HIT_PRICE_IN != null && String(process.env.LLM_STRONG_CACHE_HIT_PRICE_IN).trim() !== ""
    ? Number(process.env.LLM_STRONG_CACHE_HIT_PRICE_IN)
    : primary.cacheHitPriceIn;

  const secondary = useStrongFallback
    ? {
      ...primary,
      model: strongModel,
      hasKey: Boolean(primary.apiKey || primary.provider === "mock"),
      maxOutputTokens: Number(process.env.LLM_STRONG_MAX_OUTPUT_TOKENS || primary.maxOutputTokens || 800),
      priceIn: strongPriceIn,
      priceOut: strongPriceOut,
      cacheHitPriceIn: strongCacheIn,
    }
    : deepseek;

  const adjudicator = useStrongFallback
    ? {
      ...secondary,
      model: process.env.CROSS_ADJUDICATOR_MODEL || strongModel,
      maxOutputTokens: Number(process.env.CROSS_ADJUDICATOR_MAX_OUTPUT_TOKENS || 800),
    }
    : {
      ...deepseek,
      model: process.env.CROSS_ADJUDICATOR_MODEL || "deepseek-v4-pro",
      maxOutputTokens: Number(process.env.CROSS_ADJUDICATOR_MAX_OUTPUT_TOKENS || 500),
    };

  const secondarySource = deepseek.hasKey
    ? "deepseek"
    : (useStrongFallback ? "strong-same-provider" : "none");

  const rawMaxCost = process.env.CROSS_MAX_COST_USD;
  const maxCostUSD = rawMaxCost != null && String(rawMaxCost).trim() !== ""
    ? Number(rawMaxCost)
    : 0.25;
  return {
    primary,
    secondary,
    secondarySource,
    concurrency: Number(process.env.AI_SOLVE_CONCURRENCY || 3),
    mode: String(process.env.CROSS_CHECK_MODE || "all").toLowerCase(),
    deepMaxQuestions: Number(process.env.DEEP_MAX_QUESTIONS_PER_RUN || 50),
    adjudicatorMax: Number(process.env.CROSS_ADJUDICATOR_MAX || 20),
    // Mặc định có trần để không "cháy ví" nếu 2 model lệch nhiều; đặt 0 để tắt trần.
    maxCostUSD,
    adjudicator,
  };
}

function solved(s) {
  return s?.status === "solved" && s.answer !== null && String(s.answer ?? "").trim() !== "";
}

function answerOf(s) {
  return solved(s) ? String(s.answer).trim() : null;
}

function fmtModel(s, name, isEssay = false) {
  if (!s) return `${name}: không có kết quả`;
  if (solved(s)) return `${name}: ${isEssay ? "gợi ý" : "chọn"} ${String(s.answer).trim()}`;
  return `${name}: không kết luận (${s.status || "không rõ"})`;
}

function snippet(s) {
  const t = String(s?.reasoningSummary || "").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, 240) : "";
}

function buildEvidence({ primary, secondary, expectedAnswer, codeAnswer, primaryModel, secondaryModel, conclusion, isEssay = false }) {
  const lines = [
    fmtModel(primary, primaryModel, isEssay),
    fmtModel(secondary, secondaryModel, isEssay),
    expectedAnswer ? `Đáp án GV: ${expectedAnswer}` : "Đề không kèm đáp án",
  ];
  if (codeAnswer) lines.push(`Solver code: ${codeAnswer}`);
  const p = snippet(primary);
  const s = snippet(secondary);
  if (p) lines.push(`Lập luận ${primaryModel}: ${p}`);
  if (s) lines.push(`Lập luận ${secondaryModel}: ${s}`);
  if (conclusion) lines.push(conclusion);
  return lines.join("\n").slice(0, 1100);
}

function result(base) {
  return {
    verdict: "needs_review",
    severity: null,
    category: "ai_cross_needs_review",
    evidence: "",
    suggested_answer: "",
    fix_suggestion: "Chưa đủ căn cứ để kết luận — GV xem xét.",
    confidence: "thấp",
    verification_method: "llm-suggest",
    ...base,
  };
}

export function crossCheckSolution({
  primary,
  secondary,
  expectedAnswer = "",
  codeResult = null,
  primaryModel = "Gemini",
  secondaryModel = "DeepSeek",
  isEssay = false,
  questionKind = "",
} = {}) {
  const kind = ["mcq", "true_false", "short_answer", "essay"].includes(questionKind)
    ? questionKind
    : (isEssay ? "essay" : "mcq");
  const effectiveIsEssay = kind === "essay";
  const expRaw = String(expectedAnswer ?? "").trim();
  const exp = kind === "mcq" ? normLetter(expRaw) : null;
  const pa = answerOf(primary);
  const sa = answerOf(secondary);
  const pLetter = kind === "mcq" ? normLetter(pa) : null;
  const sLetter = kind === "mcq" ? normLetter(sa) : null;
  const pCanonical = kind === "true_false" ? (normalizeTrueFalseAnswer(pa) || pa) : (exp ? pLetter : pa);
  const sCanonical = kind === "true_false" ? (normalizeTrueFalseAnswer(sa) || sa) : (exp ? sLetter : sa);
  const codeAnswer = kind === "mcq" ? (normLetter(codeResult?.matchLetter) || null) : null;
  const evidenceBase = { primary, secondary, expectedAnswer: expRaw, codeAnswer, primaryModel, secondaryModel, isEssay: effectiveIsEssay };

  // ---------- Có đáp án GV ----------
  if (expRaw) {
    if (pa == null && sa == null) {
      return result({
        verdict: "needs_review",
        severity: null,
        category: "ai_cross_needs_review",
        evidence: buildEvidence({
          ...evidenceBase,
          conclusion: "Cả 2 model đều không kết luận được. Không tạo kết luận.",
        }),
      });
    }

    if (effectiveIsEssay) {
      const bothSolved = pa != null && sa != null;
      return result({
        verdict: bothSolved ? "match" : "partial",
        severity: null,
        category: "ai_cross_essay_ok",
        evidence: buildEvidence({
          ...evidenceBase,
          conclusion: bothSolved
            ? "Câu tự luận: cả 2 model độc lập đã giải để đối chiếu tham khảo."
            : "Câu tự luận: mới có 1 model giải được để tham khảo.",
        }),
      });
    }

    const pMatches = pa != null && answersMatch(pa, expRaw, kind);
    const sMatches = sa != null && answersMatch(sa, expRaw, kind);

    if (pMatches && sMatches) {
      return result({
        verdict: "match",
        severity: null,
        category: "ai_cross_match",
        evidence: buildEvidence({ ...evidenceBase, conclusion: "Cả 2 model độc lập đều khớp đáp án GV." }),
      });
    }

    if (pa != null && sa != null) {
      // 2 model cùng chọn một đáp án khác GV.
      const same = kind === "short_answer"
        ? shortAnswerMatches(pa, sa)
        : (kind === "true_false"
          ? answersMatch(pa, sa, "true_false")
          : (exp ? Boolean(pLetter && sLetter && pLetter === sLetter) : normText(pa) === normText(sa)));
      if (same) {
        const alt = pCanonical || pa;
        if (codeAnswer && codeAnswer === exp) {
          return result({
            verdict: "model_error",
            severity: "hint",
            category: "ai_cross_model_error",
            evidence: buildEvidence({
              ...evidenceBase,
              conclusion: `Cả 2 model cùng chọn ${alt}, nhưng solver code tính ra ${codeAnswer} (khớp GV). Nghiêng về đáp án GV; GV xác nhận lại.`,
            }),
            confidence: "vừa",
          });
        }
        return result({
          verdict: "mismatch",
          severity: "review",
          category: "ai_cross_mismatch",
          evidence: buildEvidence({
            ...evidenceBase,
            conclusion: `Cả 2 model độc lập cùng chọn ${alt}, khác đáp án GV. Chưa kết luận bên nào đúng — GV kiểm tra lại.`,
          }),
          suggested_answer: alt,
          fix_suggestion: `GV kiểm tra lại đáp án dự kiến; 2 model độc lập cùng chọn ${alt} nhưng KHÔNG đủ căn cứ để khẳng định GV sai.`,
          confidence: "vừa",
        });
      }

      // 1 model khớp GV, 1 model lệch: chưa đủ căn cứ khẳng định GV sai.
      if (pMatches || sMatches) {
        const matched = pMatches ? pa : sa;
        const other = pMatches ? sa : pa;
        return result({
          verdict: "partial",
          severity: "hint",
          category: "ai_cross_partial",
          evidence: buildEvidence({
            ...evidenceBase,
            conclusion: `Một model khớp đáp án GV (${matched}), model còn lại chọn ${other}. Không đủ 2 nguồn độc lập cùng lệch.`,
          }),
          confidence: "thấp",
        });
      }

      // 2 model bất đồng và KHÔNG model nào khớp GV: nếu solver code khớp GV -> hạ model_error / hint.
      if (codeAnswer && exp && codeAnswer === exp) {
        return result({
          verdict: "model_error",
          severity: "hint",
          category: "ai_cross_model_error",
          evidence: buildEvidence({
            ...evidenceBase,
            conclusion: `Hai model không thống nhất (${pa} vs ${sa}), nhưng solver code tính ra ${codeAnswer} (khớp GV). Nghiêng về đáp án GV; GV xác nhận lại.`,
          }),
          confidence: "vừa",
        });
      }

      const codeFavors = codeAnswer && (codeAnswer === pLetter || codeAnswer === sLetter) ? codeAnswer : null;
      return result({
        verdict: "disagree",
        severity: "review",
        category: "ai_cross_disagree",
        evidence: buildEvidence({
          ...evidenceBase,
          conclusion: `Hai model không thống nhất${codeFavors ? `; solver code nghiêng về ${codeFavors}` : ""}. Không kết luận bên nào đúng.`,
        }),
        suggested_answer: codeFavors || "",
        fix_suggestion: "GV đối chiếu thủ công; hệ thống không kết luận thay GV.",
        confidence: codeFavors ? "vừa" : "thấp",
      });
    }

    // Chỉ 1 model giải được.
    const solvedOne = pa != null ? pa : sa;
    const solvedMatches = pa != null ? pMatches : sMatches;
    if (solvedMatches) {
      return result({
        verdict: "partial",
        severity: "hint",
        category: "ai_cross_partial",
        evidence: buildEvidence({
          ...evidenceBase,
          conclusion: "Một model khớp đáp án GV, model còn lại không kết luận được. Không đủ 2 nguồn độc lập.",
        }),
      });
    }
    if (codeAnswer && exp && codeAnswer === exp) {
      return result({
        verdict: "model_error",
        severity: "hint",
        category: "ai_cross_model_error",
        evidence: buildEvidence({
          ...evidenceBase,
          conclusion: `Một model chọn ${solvedOne} (khác GV), nhưng solver code tính ra ${codeAnswer} (khớp GV). Nghiêng về đáp án GV; GV xác nhận lại.`,
        }),
        confidence: "vừa",
      });
    }
    const solvedOneLetter = normLetter(solvedOne);
    if (codeAnswer && (codeAnswer === solvedOneLetter || codeAnswer === solvedOne)) {
      return result({
        verdict: "partial",
        severity: "review",
        category: "ai_cross_partial",
        evidence: buildEvidence({
          ...evidenceBase,
          conclusion: `Một model chọn ${solvedOne} (khác GV) và solver code cũng ra ${codeAnswer}. Cần GV kiểm tra.`,
        }),
        suggested_answer: solvedOneLetter || solvedOne,
        fix_suggestion: "GV kiểm tra lại đáp án dự kiến; solver code và một model cùng nghiêng về đáp án khác.",
        confidence: "vừa",
      });
    }
    return result({
      verdict: "partial",
      severity: "hint",
      category: "ai_cross_partial",
      evidence: buildEvidence({
        ...evidenceBase,
        conclusion: "Một model chọn đáp án khác GV, model còn lại không kết luận. Chưa đủ căn cứ.",
      }),
      confidence: "thấp",
    });
  }

  // ---------- Không có đáp án GV ----------
  if (pa == null && sa == null) {
    return result({
      verdict: "needs_review",
      severity: null,
      category: "ai_cross_needs_review",
      evidence: buildEvidence({
        ...evidenceBase,
        conclusion: "Cả 2 model đều không kết luận được. Không tạo kết luận.",
      }),
    });
  }
  if (pa != null && sa != null) {
    if (effectiveIsEssay) {
      return result({
        verdict: "match",
        severity: null,
        category: "ai_cross_essay_ok",
        evidence: buildEvidence({
          ...evidenceBase,
          conclusion: "Câu tự luận: cả 2 model độc lập đều đã giải và nhận xét hợp lệ (không so khớp chuỗi tuyệt đối như trắc nghiệm).",
        }),
      });
    }
    const same = kind === "short_answer"
      ? shortAnswerMatches(pa, sa)
      : (kind === "true_false"
        ? answersMatch(pa, sa, "true_false")
        : ((pLetter && sLetter) ? pLetter === sLetter : normText(pa) === normText(sa)));
    if (same) {
      const alt = pCanonical || pLetter || pa;
      return result({
        verdict: "suggest",
        severity: "hint",
        category: "ai_cross_suggest",
        evidence: buildEvidence({
          ...evidenceBase,
          conclusion: `Đề không kèm đáp án; cả 2 model độc lập cùng chọn ${alt}. Đây là gợi ý, GV chốt.`,
        }),
        suggested_answer: alt,
        fix_suggestion: "GV xác nhận đáp án trước khi dùng chính thức.",
        confidence: "vừa",
      });
    }
    return result({
      verdict: "disagree",
      severity: "hint",
      category: "ai_cross_disagree",
      evidence: buildEvidence({
        ...evidenceBase,
        conclusion: "Đề không kèm đáp án; 2 model không thống nhất. Chưa thể gợi ý đáp án.",
      }),
      fix_suggestion: "GV xem xét bổ sung đáp án hoặc làm rõ câu hỏi.",
      confidence: "thấp",
    });
  }

  return result({
    verdict: "needs_review",
    severity: null,
    category: "ai_cross_needs_review",
    evidence: buildEvidence({
      ...evidenceBase,
      conclusion: "Không đủ 2 lời giải độc lập để đối chiếu. Không tạo kết luận.",
    }),
  });
}

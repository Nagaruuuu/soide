// IndependentSolver: giải mù từng câu (1 câu/lượt), tái dùng AIProvider hiện có.
// Không batch như reviewer vì lời giải dài. Không gọi model thứ hai mặc định.
import { aiConfig, aiError, withTimeout } from "../aiReview/provider.js";
import { parseSolutionResponse, validateSolution } from "./schema.js";
import { sanitizeForSolving, assertBlind, buildSolverUser, SOLVER_SYSTEM } from "./prompt.js";
import { referencesBlock, questionTextOf } from "../knowledge/attach.js";
import { solveNumeric, optNumber } from "../solver/solver.js";
import { mapLimit } from "../util/mapLimit.js";
import { buildQuestionCacheKey, getCachedAiResult, setCachedAiResult, hashPromptTemplate, withInflightDedup, inflightKeyFor } from "../llm/cache.js";
import { SCHEMA_INDEPENDENT_SOLVER, SCHEMA_BATCH_INDEPENDENT_SOLVER } from "../llm/schemas.js";
import { getAiBatchSize, partitionIntoBatches, parseBatchItems, splitUsageProportionally, computeBatchMaxTokens } from "../llm/batchSolver.js";

const DEEP_SOLVER_HASH = hashPromptTemplate(SOLVER_SYSTEM);
const SOLVER_BATCH_SYSTEM = `${SOLVER_SYSTEM}\nCHẾ ĐỘ NHIỀU CÂU: Bạn nhận nhiều câu hỏi có trường "id" riêng. Giải ĐỘC LẬP từng câu và CHỈ trả JSON dạng {"items":[{"id":"<đúng id đầu vào>","questionNumber":1,"isQuestion":true,"status":"solved|ambiguous|insufficient_information|unsupported|failed","answer":"...","reasoningSummary":"...","assumptions":[],"alternativeAnswers":[],"verificationMethod":"computed|reference|model-reasoning","warnings":[]}, ...]} đủ mọi id.`;

export function solveConfig() {
  const base = aiConfig();
  return {
    ...base,
    maxQuestions: Number(process.env.LLM_MAX_SOLVE_QUESTIONS || 5),
    maxOutputTokens: Number(process.env.LLM_SOLVE_MAX_OUTPUT_TOKENS || base.maxOutputTokens),
    concurrency: Number(process.env.AI_SOLVE_CONCURRENCY || 3),
  };
}

function normLetter(s) {
  const m = String(s ?? "").trim().match(/^([A-F])(?![\p{L}\d])(?:\s*[).:\-–]|$)/iu);
  return m ? m[1].toUpperCase() : null;
}

// Bài số thuần mới kiểm chứng bằng code: có biểu thức số trong đề + mọi lựa
// chọn thuần số. Còn lại -> giữ verificationMethod của model, không kết luận.
export async function codeVerify(solution, cleanQuestion, precomputed = undefined) {
  const warnings = [...(solution.warnings || [])];
  if (solution.status !== "solved" || solution.answer === null) return { solution, codeChecked: false };
  const optKeys = ["opt_a", "opt_b", "opt_c", "opt_d"];
  if (String(cleanQuestion?.opt_e || "").trim()) optKeys.push("opt_e");
  if (String(cleanQuestion?.opt_f || "").trim()) optKeys.push("opt_f");
  const letters = "ABCDEF".slice(0, optKeys.length);
  const nums = optKeys.map((k) => optNumber(cleanQuestion[k]));
  if (nums.some((v) => v == null)) return { solution, codeChecked: false };
  const code = precomputed !== undefined ? precomputed : await solveNumeric(cleanQuestion).catch(() => null);
  if (!code || typeof code.value !== "number" || code.unavailable) return { solution, codeChecked: false };
  // Ưu tiên phân giải chữ cái phương án (A..F) TRƯỚC khi lùi về optNumber trực tiếp.
  const letter = normLetter(solution.answer);
  const idx = letter ? letters.indexOf(letter) : -1;
  const aiVal = (idx >= 0 ? nums[idx] : null) ?? optNumber(solution.answer);
  if (aiVal == null) return { solution, codeChecked: false };
  if (Math.abs(aiVal - code.value) < 1e-9) {
    return { solution: { ...solution, verificationMethod: "computed" }, codeChecked: true };
  }
  warnings.push(`Máy tính lại ra ${code.value} (${code.steps || "không rõ bước"}), khác đáp án model chọn — model có thể tính nhẩm sai.`);
  const nextMethod = solution.verificationMethod === "computed" ? "model-reasoning" : solution.verificationMethod;
  return { solution: { ...solution, verificationMethod: nextMethod, warnings }, codeChecked: true };
}

async function callAttempt(provider, user, cfg) {
  const thinkEnv = process.env.GEMINI_SOLVE_THINKING_BUDGET;
  const thinkingBudget = thinkEnv != null && thinkEnv !== "" ? thinkEnv : 0;
  const maxRetries = Number(cfg.maxRetries ?? process.env.AI_HTTP_MAX_RETRIES ?? 2);
  if (provider?.managesPerAttemptTimeout) {
    return provider.completeJSON({
      system: SOLVER_SYSTEM,
      user,
      maxTokens: cfg.maxOutputTokens,
      timeoutMs: cfg.timeoutMs,
      responseSchema: SCHEMA_INDEPENDENT_SOLVER,
      thinkingBudget,
      maxRetries,
    });
  }
  const { signal, done } = withTimeout(cfg.timeoutMs);
  try {
    return await provider.completeJSON({
      system: SOLVER_SYSTEM,
      user,
      maxTokens: cfg.maxOutputTokens,
      signal,
      responseSchema: SCHEMA_INDEPENDENT_SOLVER,
      thinkingBudget,
      maxRetries,
    });
  } finally {
    done();
  }
}

// Giải MỘT câu bằng một provider. Tách khỏi vòng lặp để cross-check gọi song song
// 2 model mà vẫn dùng chung đúng một rào chắn mù.
// Trả { solution, usage } khi thành công; { error, usage, skipped } khi lỗi.
export async function solveOne({ question, scope = {}, provider, cfg = solveConfig(), citations = null, codeResult = undefined } = {}) {
  if (!provider) throw aiError("NO_KEY", "Chưa có AIProvider (thiếu LLM_API_KEY hoặc cấu hình).", 400, false);
  const num = question?._num ?? question?.ord ?? null;
  const usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, latencyMs: 0, calls: 0 };
  const sanitized = sanitizeForSolving(question, scope);
  let user = buildSolverUser(sanitized);
  // rào chắn mù: serialize đúng payload sắp gửi, chỉ báo rò rỉ nếu secret KHÔNG vốn có sẵn trong nội dung câu/phương án
  const payload = JSON.stringify({ q: sanitized.question, scope: sanitized.scope });
  const qVisibleText = [
    sanitized.question.content,
    sanitized.question.opt_a, sanitized.question.opt_b, sanitized.question.opt_c,
    sanitized.question.opt_d, sanitized.question.opt_e, sanitized.question.opt_f,
  ].filter(Boolean).join("\n");
  const secretsToGuard = [question.expected_answer, question.explanation]
    .filter((s) => s && !qVisibleText.includes(String(s).trim()));
  const leaks = assertBlind(payload, secretsToGuard, user);
  if (leaks.length) {
    return { error: aiError("BLIND_LEAK", "Chặn giải để chống lộ đáp án.", 400, false), usage, skipped: { questionNumber: num, reason: `Chặn giải để chống lộ đáp án (${leaks.length} dấu vết).` } };
  }
  if (citations?.length) {
    // Trích dẫn gắn SAU rào chắn mù. Dùng citations đã retrieve 1 lần cho cả đề
    // thay vì gọi lại embedding cho từng model.
    const block = referencesBlock(citations);
    if (block) user += "\n" + block;
  }
  if (Math.ceil((SOLVER_SYSTEM.length + user.length) / 4) > cfg.maxInputTokens) {
    return { error: aiError("INPUT_TOO_LONG", "Prompt vượt giới hạn token.", 413, false), usage, skipped: { questionNumber: num, reason: "Prompt vượt LLM_MAX_INPUT_TOKENS." } };
  }
  const cacheMode = `deep-solve:${sanitized.scope?.questionType || "choice"}`;
  const cacheModel = cfg?.model || provider?.name || "";
  const cacheKey = buildQuestionCacheKey({
    mode: cacheMode,
    provider: cfg?.provider || provider?.name || "",
    model: cacheModel,
    promptHash: DEEP_SOLVER_HASH,
    question: sanitized.question,
    citations,
  });
  const cached = getCachedAiResult(cacheKey);
  if (cached) {
    const parsedCached = { ...cached };
    delete parsedCached.usage;
    if (num != null) parsedCached.questionNumber = num;
    const { solution, codeChecked } = await codeVerify(parsedCached, sanitized.question, codeResult);
    return {
      solution: { ...solution, questionNumber: num ?? solution.questionNumber, codeChecked },
      usage: cached.usage || { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, latencyMs: 0, calls: 0, cacheHit: true },
    };
  }
  const rawOut = await withInflightDedup(inflightKeyFor(cacheKey, { provider, baseUrl: cfg?.baseUrl }), async () => {
    const cachedAgain = getCachedAiResult(cacheKey);
    if (cachedAgain) {
      const parsedCached = { ...cachedAgain };
      delete parsedCached.usage;
      return {
        solution: parsedCached,
        usage: cachedAgain.usage || { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, latencyMs: 0, calls: 0, cacheHit: true },
      };
    }
    try {
      const res = await callAttempt(provider, user, cfg);
      addUsage(usage, res);
      let parsed;
      try {
        parsed = parseSolutionResponse(res.text);
      } catch (e) {
        if (e.code === "LLM_BAD_JSON") {
          // Fresh timeout cho lượt retry
          const retry = await callAttempt(provider, user + "\nCHỈ trả JSON hợp lệ, không thêm chữ ngoài JSON.", cfg);
          addUsage(usage, retry);
          parsed = parseSolutionResponse(retry.text);
        } else throw e;
      }
      if (parsed.status !== "failed") {
        setCachedAiResult(cacheKey, { model: cacheModel, mode: cacheMode, result: parsed });
      }
      return { solution: parsed, usage };
    } catch (e) {
      if (e?.calls) usage.calls += e.calls;
      if (e?.retries) usage.retries = (usage.retries || 0) + e.retries;
      if (e?.rateLimited) usage.rateLimited = (usage.rateLimited || 0) + e.rateLimited;
      else if (e?.code === "RATE_LIMITED") usage.rateLimited = (usage.rateLimited || 0) + 1;
      return { error: e, usage };
    }
  });
  if (rawOut?.solution) {
    const baseSol = { ...rawOut.solution };
    if (num != null) baseSol.questionNumber = num;
    const { solution, codeChecked } = await codeVerify(baseSol, sanitized.question, codeResult);
    return {
      solution: { ...solution, questionNumber: num ?? solution.questionNumber, codeChecked },
      usage: rawOut.usage,
    };
  }
  return rawOut;
}

function addUsage(acc, res = {}) {
  acc.inputTokens += res.inputTokens || 0;
  acc.outputTokens += res.outputTokens || 0;
  acc.cachedInputTokens += res.cachedInputTokens || 0;
  acc.latencyMs += res.latencyMs || 0;
  acc.calls += res.calls ?? 1;
  acc.retries = (acc.retries || 0) + (res.retries || 0);
  acc.rateLimited = (acc.rateLimited || 0) + (res.rateLimited || 0);
}

function mergeUsage(base = {}, extra = null) {
  if (!extra) return base;
  return {
    inputTokens: (base.inputTokens || 0) + (extra.inputTokens || 0),
    outputTokens: (base.outputTokens || 0) + (extra.outputTokens || 0),
    cachedInputTokens: (base.cachedInputTokens || 0) + (extra.cachedInputTokens || 0),
    latencyMs: (base.latencyMs || 0) + (extra.latencyMs || 0),
    calls: (base.calls || 0) + (extra.calls || 0),
    batchCalls: (base.batchCalls || 0) + (extra.batchCalls || 0),
    retries: (base.retries || 0) + (extra.retries || 0),
    rateLimited: (base.rateLimited || 0) + (extra.rateLimited || 0),
    ...(base.cacheHit && !(extra.calls > 0) ? { cacheHit: true } : {}),
  };
}

// Giải mù nhiều câu theo batch cho chế độ Chuyên sâu:
// - Rào chắn mù `assertBlind` chạy riêng từng câu + toàn batch trước khi gửi (lỗi 1 câu chỉ chặn câu đó).
// - Tra cache từng câu trước (dùng chung cache key với `solveOne`).
// - Câu nào thiếu/lỗi schema trong batch tự động fallback về `solveOne` lẻ.
export async function solveBatch({ items = [], provider, cfg = solveConfig(), concurrency = 3 } = {}) {
  if (!provider) throw aiError("NO_KEY", "Chưa có AIProvider (thiếu LLM_API_KEY hoặc cấu hình).", 400, false);
  const outMap = new Map();
  if (!items.length) return outMap;

  const misses = [];
  for (let idx = 0; idx < items.length; idx++) {
    const rawItem = items[idx];
    const { question, scope = {}, citations = null, codeResult = undefined } = rawItem;
    const id = String(question?.id ?? question?._num ?? question?.ord ?? `q_${idx}`);
    const num = question?._num ?? question?.ord ?? null;
    const usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, latencyMs: 0, calls: 0 };

    const sanitized = sanitizeForSolving(question, scope);
    let user = buildSolverUser(sanitized);
    const preRefsUser = user;
    const payload = JSON.stringify({ q: sanitized.question, scope: sanitized.scope });
    const qVisibleText = [
      sanitized.question.content,
      sanitized.question.opt_a, sanitized.question.opt_b, sanitized.question.opt_c,
      sanitized.question.opt_d, sanitized.question.opt_e, sanitized.question.opt_f,
    ].filter(Boolean).join("\n");
    const secretsToGuard = [question.expected_answer, question.explanation]
      .filter((s) => s && !qVisibleText.includes(String(s).trim()));
    const leaks = assertBlind(payload, secretsToGuard, user);
    if (leaks.length) {
      outMap.set(id, {
        error: aiError("BLIND_LEAK", "Chặn giải để chống lộ đáp án.", 400, false),
        usage,
        skipped: { questionNumber: num, reason: `Chặn giải để chống lộ đáp án (${leaks.length} dấu vết).` },
      });
      continue;
    }
    if (citations?.length) {
      const block = referencesBlock(citations);
      if (block) user += "\n" + block;
    }
    if (Math.ceil((SOLVER_SYSTEM.length + user.length) / 4) > cfg.maxInputTokens) {
      outMap.set(id, {
        error: aiError("INPUT_TOO_LONG", "Prompt vượt giới hạn token.", 413, false),
        usage,
        skipped: { questionNumber: num, reason: "Prompt vượt LLM_MAX_INPUT_TOKENS." },
      });
      continue;
    }

    const cacheMode = `deep-solve:${sanitized.scope?.questionType || "choice"}`;
    const cacheModel = cfg?.model || provider?.name || "";
    const cacheKey = buildQuestionCacheKey({
      mode: cacheMode,
      provider: cfg?.provider || provider?.name || "",
      model: cacheModel,
      promptHash: DEEP_SOLVER_HASH,
      question: sanitized.question,
      citations,
    });
    const cached = getCachedAiResult(cacheKey);
    if (cached) {
      const parsedCached = { ...cached };
      delete parsedCached.usage;
      if (num != null) parsedCached.questionNumber = num;
      const { solution, codeChecked } = await codeVerify(parsedCached, sanitized.question, codeResult);
      outMap.set(id, {
        solution: { ...solution, questionNumber: num ?? solution.questionNumber, codeChecked },
        usage: cached.usage || { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, latencyMs: 0, calls: 0, cacheHit: true },
      });
      continue;
    }
    misses.push({
      ...rawItem,
      id,
      num,
      sanitized,
      user,
      preRefsUser,
      visibleText: qVisibleText,
      secretsToGuard,
      cacheMode,
      cacheModel,
      cacheKey,
      questionKind: sanitized.scope?.questionType || "choice",
    });
  }

  if (!misses.length) return outMap;

  const batchSize = getAiBatchSize(cfg);
  if (batchSize <= 1) {
    await mapLimit(misses, concurrency, async (it) => {
      outMap.set(it.id, await solveOne({ question: it.question, scope: it.scope, provider, cfg, citations: it.citations, codeResult: it.codeResult }));
    });
    return outMap;
  }

  const maxBatchChars = Math.min(10000, Math.max(2000, Math.floor((cfg.maxInputTokens || 6000) * 3)));
  const batches = partitionIntoBatches(misses, { batchSize, maxPromptChars: maxBatchChars });
  const fallbackList = [];

  await mapLimit(batches, concurrency, async (batch) => {
    if (batch.length === 1) {
      const it = batch[0];
      outMap.set(it.id, await solveOne({ question: it.question, scope: it.scope, provider, cfg, citations: it.citations, codeResult: it.codeResult }));
      return;
    }
    const batchPreRefs = `DANH SÁCH CÂU HỎI (${batch.length} câu, trả đủ từng id):\n\n`
      + batch.map((it) => `=== [id: ${it.id}] ===\n${it.preRefsUser}`).join("\n\n");
    const combinedVisible = batch.map((it) => it.visibleText).join("\n");
    const batchSecrets = batch
      .flatMap((it) => it.secretsToGuard || [])
      .filter((s) => s && !combinedVisible.includes(String(s).trim()));
    if (batchSecrets.length && assertBlind("", batchSecrets, batchPreRefs).length > 0) {
      for (const it of batch) fallbackList.push(it);
      return;
    }

    const batchUser = `DANH SÁCH CÂU HỎI (${batch.length} câu, trả đủ từng id):\n\n`
      + batch.map((it) => `=== [id: ${it.id}] ===\n${it.user}`).join("\n\n");
    const thinkEnv = process.env.GEMINI_SOLVE_THINKING_BUDGET;
    const thinkingBudget = thinkEnv != null && thinkEnv !== "" ? thinkEnv : 0;
    const maxTokens = computeBatchMaxTokens({
      baseMaxTokens: cfg.maxOutputTokens || 800,
      count: batch.length,
      kind: batch[0].questionKind,
      thinkingBudget,
    });
    const maxRetries = Number(cfg.maxRetries ?? process.env.AI_HTTP_MAX_RETRIES ?? 2);
    const batchTimeoutMs = Math.max(cfg.timeoutMs || 20000, 35000);

    const outerTimeout = provider?.managesPerAttemptTimeout ? null : withTimeout(batchTimeoutMs);
    try {
      const res = await provider.completeJSON({
        system: SOLVER_BATCH_SYSTEM,
        user: batchUser,
        maxTokens,
        ...(provider?.managesPerAttemptTimeout ? { timeoutMs: batchTimeoutMs } : { signal: outerTimeout.signal }),
        responseSchema: SCHEMA_BATCH_INDEPENDENT_SOLVER,
        thinkingBudget,
        maxRetries,
      });
      const batchUsage = {
        inputTokens: res.inputTokens || 0,
        outputTokens: res.outputTokens || 0,
        cachedInputTokens: res.cachedInputTokens || 0,
        latencyMs: res.latencyMs || 0,
        calls: res.calls ?? 1,
        retries: res.retries || 0,
        rateLimited: res.rateLimited || 0,
      };
      const rawMap = parseBatchItems(res.text, batch.map((it) => it.id));
      const resolved = [];
      const batchMissed = [];
      for (const it of batch) {
        const raw = rawMap.get(it.id);
        if (!raw) {
          batchMissed.push(it);
          continue;
        }
        try {
          const validated = validateSolution(raw);
          resolved.push({ it, validated });
        } catch {
          batchMissed.push(it);
        }
      }
      if (resolved.length > 0) {
        const shares = splitUsageProportionally(batchUsage, resolved.length);
        for (let idx = 0; idx < resolved.length; idx++) {
          const { it, validated } = resolved[idx];
          if (validated.status !== "failed") {
            setCachedAiResult(it.cacheKey, { model: it.cacheModel, mode: it.cacheMode, result: validated });
          }
          if (it.num != null) validated.questionNumber = it.num;
          const { solution, codeChecked } = await codeVerify(validated, it.sanitized.question, it.codeResult);
          outMap.set(it.id, {
            solution: { ...solution, questionNumber: it.num ?? solution.questionNumber, codeChecked },
            usage: shares[idx],
          });
        }
        for (const it of batchMissed) fallbackList.push(it);
      } else if (batchMissed.length > 0) {
        batchMissed.forEach((it, idx) => {
          fallbackList.push(idx === 0 ? { ...it, priorUsage: batchUsage } : it);
        });
      }
    } catch (e) {
      const errUsage = {
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        latencyMs: 0,
        calls: e?.calls || 0,
        retries: e?.retries || 0,
        rateLimited: e?.rateLimited || (e?.code === "RATE_LIMITED" ? 1 : 0),
      };
      if (e?.code === "RATE_LIMITED") {
        // Khi đã hết retry mà vẫn 429: không dội thêm fallback từng câu và chia telemetry chính xác (không nhân N lần)
        const shares = splitUsageProportionally(errUsage, batch.length);
        batch.forEach((it, idx) => {
          outMap.set(it.id, { error: e, usage: shares[idx] });
        });
      } else {
        batch.forEach((it, idx) => {
          fallbackList.push(idx === 0 ? { ...it, priorUsage: errUsage } : it);
        });
      }
    } finally {
      outerTimeout?.done();
    }
  });

  if (fallbackList.length > 0) {
    await mapLimit(fallbackList, concurrency, async (it) => {
      const res = await solveOne({ question: it.question, scope: it.scope, provider, cfg, citations: it.citations, codeResult: it.codeResult });
      if (it.priorUsage && (it.priorUsage.calls > 0 || it.priorUsage.inputTokens > 0 || it.priorUsage.retries > 0 || it.priorUsage.rateLimited > 0)) {
        outMap.set(it.id, { ...res, usage: mergeUsage(res?.usage || {}, it.priorUsage) });
      } else {
        outMap.set(it.id, res);
      }
    });
  }

  return outMap;
}

function costOf(usage, cfg) {
  const cached = Math.min(usage.cachedInputTokens || 0, usage.inputTokens || 0);
  const miss = Math.max(0, (usage.inputTokens || 0) - cached);
  const cachePrice = cfg.cacheHitPriceIn ?? cfg.priceIn ?? 0;
  return (miss / 1e6) * (cfg.priceIn || 0)
    + (cached / 1e6) * cachePrice
    + ((usage.outputTokens || 0) / 1e6) * (cfg.priceOut || 0);
}

export async function solveQuestions({ questions = [], scope = {}, reviewerConclusions = [], provider, cfg = solveConfig(), refProvider = null, citationsByQuestion = null, codeResultByQuestion = null } = {}) {
  if (!provider) throw aiError("NO_KEY", "Chưa có AIProvider (thiếu LLM_API_KEY hoặc cấu hình).", 400, false);
  void reviewerConclusions; // nhận để ký interface rõ ràng, nhưng KHÔNG dùng — chống lộ vào solver
  const solutions = [];
  const skipped = [];
  const usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, latencyMs: 0, calls: 0 };
  const list = questions.slice(0, cfg.maxQuestions);
  if (questions.length > cfg.maxQuestions) {
    skipped.push({ reason: `Chỉ giải ${cfg.maxQuestions}/${questions.length} câu (LLM_MAX_SOLVE_QUESTIONS).` });
  }
  let stopped = false;
  const results = await mapLimit(list, cfg.concurrency || 3, async (q) => {
    const num = q._num ?? q.ord ?? null;
    if (stopped) return { skipped: { questionNumber: num, reason: "AI giới hạn tốc độ — dừng cả đợt." } };
    let citations = null;
    if (citationsByQuestion) {
      citations = citationsByQuestion.get?.(q.id) ?? citationsByQuestion[q.id] ?? null;
    } else if (refProvider) {
      citations = await refProvider(questionTextOf(q), q).catch(() => []);
    }
    const codeResult = codeResultByQuestion
      ? (codeResultByQuestion.get?.(q.id) ?? codeResultByQuestion[q.id])
      : undefined;
    const out = await solveOne({ question: q, scope, provider, cfg, citations, codeResult });
    if (out.error?.code === "RATE_LIMITED") stopped = true;
    return out;
  });
  results.forEach((r, i) => {
    const q = list[i];
    const num = q?._num ?? q?.ord ?? null;
    const u = r?.usage || {};
    usage.inputTokens += u.inputTokens || 0;
    usage.outputTokens += u.outputTokens || 0;
    usage.cachedInputTokens += u.cachedInputTokens || 0;
    usage.latencyMs += u.latencyMs || 0;
    usage.calls += u.calls || 0;
    if (r?._error) {
      skipped.push({ questionNumber: num, reason: r._error?.code === "TIMEOUT" ? "AI timeout." : `Lỗi giải (${r._error?.code || "LLM_API_ERROR"}).` });
    } else if (r?.solution) solutions.push(r.solution);
    else if (r?.skipped) skipped.push(r.skipped);
    else if (r?.error) {
      skipped.push({ questionNumber: num, reason: r.error.code === "TIMEOUT" ? "AI timeout." : `Lỗi giải (${r.error.code || "LLM_API_ERROR"}).` });
    }
  });
  return { solutions, usage: { ...usage, costUSD: costOf(usage, cfg) }, skipped, meta: { model: provider.name } };
}

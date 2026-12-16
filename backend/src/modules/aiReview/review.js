// Điều phối AI review: nhận questions đã parse + issues validator, gọi AI theo
// batch nhỏ, parse strict, tính usage/cost, câu lỗi ghi skipped (không chặn đợt).
import { aiConfig, aiError, withTimeout } from "./provider.js";
import { parseAiResponse } from "./schema.js";
import { REVIEW_SYSTEM, buildBatchUser } from "./prompt.js";
import { referencesBlock, questionTextOf } from "../knowledge/attach.js";

const BATCH_SIZE = 2; // 1-3 câu/lượt gọi: rẻ + lỗi 1 batch không lan cả đề

function flagsFor(num, validatorIssues = []) {
  return validatorIssues.filter((i) => i.questionNumber === num).map((i) => i.ruleId);
}

export function costOf(usage, cfg = aiConfig()) {
  const cached = Math.min(usage.cachedInputTokens || 0, usage.inputTokens || 0);
  const miss = Math.max(0, (usage.inputTokens || 0) - cached);
  const cachePrice = cfg.cacheHitPriceIn ?? cfg.priceIn ?? 0;
  const costUSD = (miss / 1e6) * (cfg.priceIn || 0)
    + (cached / 1e6) * cachePrice
    + ((usage.outputTokens || 0) / 1e6) * (cfg.priceOut || 0);
  return { ...usage, costUSD };
}

async function callAttempt(provider, user, cfg) {
  const maxRetries = Number(cfg.maxRetries ?? process.env.AI_HTTP_MAX_RETRIES ?? 2);
  if (provider?.managesPerAttemptTimeout) {
    return provider.completeJSON({ system: REVIEW_SYSTEM, user, maxTokens: cfg.maxOutputTokens, timeoutMs: cfg.timeoutMs, maxRetries });
  }
  const { signal, done } = withTimeout(cfg.timeoutMs);
  try {
    return await provider.completeJSON({ system: REVIEW_SYSTEM, user, maxTokens: cfg.maxOutputTokens, signal, maxRetries });
  } finally {
    done();
  }
}

export async function reviewQuestions({ questions = [], validatorIssues = [], provider, cfg = aiConfig(), refProvider = null } = {}) {
  if (!provider) throw aiError("NO_KEY", "Chưa có AIProvider (thiếu LLM_API_KEY hoặc cấu hình).", 400, false);
  const findings = [];
  const skipped = [];
  const usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, latencyMs: 0, calls: 0 };
  const list = questions.slice(0, cfg.maxQuestions);
  if (questions.length > cfg.maxQuestions) {
    skipped.push({ reason: `Chỉ review ${cfg.maxQuestions}/${questions.length} câu đầu (LLM_MAX_QUESTIONS).` });
  }
  for (let i = 0; i < list.length; i += BATCH_SIZE) {
    const batch = list.slice(i, i + BATCH_SIZE);
    const items = batch.map((q) => ({ q, flags: flagsFor(q._num ?? q.ord, validatorIssues) }));
    if (refProvider) {
      // trích dẫn RAG opt-in: lấy song song, lỗi thì bỏ qua (AI chạy như cũ)
      const all = await Promise.all(items.map(({ q }) =>
        refProvider(questionTextOf(q), q).catch(() => [])
      ));
      items.forEach((it, idx) => { it.refsBlock = referencesBlock(all[idx]); });
    }
    // Nếu batch 2 câu kèm RAG vượt maxInputTokens -> tự tách chạy từng câu (BATCH_SIZE=1) trước khi skip.
    const subBatches = (items.length > 1 && systemTokens(buildBatchUser(items)) > cfg.maxInputTokens)
      ? items.map((it) => [it])
      : [items];

    let rateLimited = false;
    for (let sIdx = 0; sIdx < subBatches.length; sIdx++) {
      const sub = subBatches[sIdx];
      const subQs = sub.map((it) => it.q);
      const user = buildBatchUser(sub);
      if (systemTokens(user) > cfg.maxInputTokens) {
        for (const q of subQs) skipped.push({ questionNumber: q._num ?? q.ord, reason: "Prompt vượt LLM_MAX_INPUT_TOKENS." });
        continue;
      }
      try {
        const res = await callAttempt(provider, user, cfg);
        usage.inputTokens += res.inputTokens || 0;
        usage.outputTokens += res.outputTokens || 0;
        usage.cachedInputTokens += res.cachedInputTokens || 0;
        usage.latencyMs += res.latencyMs || 0;
        usage.calls += 1;
        let parsed;
        try {
          parsed = parseAiResponse(res.text);
        } catch (e) {
          if (e.code === "LLM_BAD_JSON") {
            // retry đúng 1 lần với timeout MỚI riêng cho attempt 2
            const retry = await callAttempt(
              provider,
              user + '\nCHỈ trả JSON hợp lệ, không thêm chữ ngoài JSON.',
              cfg
            );
            usage.inputTokens += retry.inputTokens || 0;
            usage.outputTokens += retry.outputTokens || 0;
            usage.cachedInputTokens += retry.cachedInputTokens || 0;
            usage.latencyMs += retry.latencyMs || 0;
            usage.calls += 1;
            parsed = parseAiResponse(retry.text);
          } else throw e;
        }
        const nums = new Set(subQs.map((q) => q._num ?? q.ord));
        for (const f of parsed) {
          // Số câu lạ (AI bịa) -> skipped, KHÔNG gán nhầm sang câu khác
          if (!nums.has(f.questionNumber)) {
            skipped.push({
              questionNumber: f.questionNumber ?? null,
              reason: "AI trả số câu không thuộc nhóm đang xét — bỏ qua để tránh gán nhầm.",
            });
            continue;
          }
          findings.push({ ...f });
        }
      } catch (e) {
        for (const q of subQs) {
          skipped.push({
            questionNumber: q._num ?? q.ord,
            reason: e.code === "TIMEOUT" ? "AI timeout." : e.code === "RATE_LIMITED" ? "AI giới hạn tốc độ." : `Lỗi AI (${e.code || "LLM_API_ERROR"}).`,
          });
        }
        if (e.code === "RATE_LIMITED") {
          // Đưa toàn bộ các câu chưa xử lý còn lại (trong subBatches kế tiếp và phần còn lại của list) vào skipped.
          for (let remS = sIdx + 1; remS < subBatches.length; remS++) {
            for (const { q } of subBatches[remS]) {
              skipped.push({ questionNumber: q._num ?? q.ord, reason: "rate_limit" });
            }
          }
          for (const remQ of list.slice(i + batch.length)) {
            skipped.push({ questionNumber: remQ._num ?? remQ.ord, reason: "rate_limit" });
          }
          rateLimited = true;
          break;
        }
        // lỗi khác: tiếp batch sau
      }
    }
    if (rateLimited) break;
  }
  return { findings, usage: costOf(usage, cfg), skipped, meta: { model: provider.name, batchSize: BATCH_SIZE } };
}

function systemTokens(user) {
  return Math.ceil((REVIEW_SYSTEM.length + String(user).length) / 4);
}

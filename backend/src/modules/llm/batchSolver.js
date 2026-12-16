// Gom nhiều câu hỏi cache-miss cùng loại (questionKind) vào 1 lượt gọi AI giải mù,
// map kết quả nghiêm ngặt theo `id`, phân bổ usage chính xác và hỗ trợ fallback giải lẻ từng câu thiếu.
import { parseJsonLoose } from "./provider.js";

export function getAiBatchSize(cfg = null) {
  const raw = cfg?.batchSize ?? process.env.AI_BATCH_SIZE;
  if (raw == null || String(raw).trim() === "") return 6;
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n <= 1) return 1;
  return Math.min(12, n);
}

function estimateItemChars(item) {
  const q = item?.q || item?.question || {};
  const baseLen = [q.content, q.opt_a, q.opt_b, q.opt_c, q.opt_d, q.opt_e, q.opt_f]
    .reduce((s, v) => s + String(v ?? "").length, 0);
  const cits = Array.isArray(item?.citations) ? item.citations : [];
  const citLen = cits.reduce((s, c) => s + String(c?.content ?? "").length + 80, 0);
  return baseLen + citLen + 120;
}

export function partitionIntoBatches(items = [], { batchSize = 6, maxPromptChars = 10000 } = {}) {
  const list = Array.from(items || []);
  if (!list.length) return [];
  const cap = Math.max(1, Math.floor(Number(batchSize) || 1));
  if (cap <= 1) return list.map((it) => [it]);

  // Nhóm theo questionKind / questionType để mọi câu trong 1 batch dùng chung schema & prompt
  const groups = new Map();
  for (const it of list) {
    const k = String(it?.questionKind || it?.scope?.questionType || "mcq");
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }

  const batches = [];
  for (const groupItems of groups.values()) {
    let cur = [];
    let curChars = 0;
    for (const it of groupItems) {
      const sz = estimateItemChars(it);
      if (cur.length > 0 && (cur.length >= cap || curChars + sz > maxPromptChars)) {
        batches.push(cur);
        cur = [];
        curChars = 0;
      }
      cur.push(it);
      curChars += sz;
    }
    if (cur.length > 0) batches.push(cur);
  }
  return batches;
}

// Parse JSON batch -> Map<id, rawItem>, CHỈ nhận các id nằm trong expectedIds và bỏ qua trùng lặp.
export function parseBatchItems(text, expectedIds = []) {
  const allowed = new Set(expectedIds.map((id) => String(id)));
  const parsed = parseJsonLoose(text);
  const arr = Array.isArray(parsed?.items) ? parsed.items : (Array.isArray(parsed) ? parsed : []);
  const out = new Map();
  for (const item of arr) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const id = item.id != null ? String(item.id).trim() : "";
    if (!id || !allowed.has(id) || out.has(id)) continue;
    out.set(id, item);
  }
  return out;
}

// Chia đều token/latency cho N câu đã giải từ cùng 1 HTTP batch call sao cho tổng giữ nguyên 100% chính xác.
export function splitUsageProportionally(totalUsage = {}, count = 1) {
  const n = Math.max(1, Math.floor(count));
  const inTot = totalUsage.inputTokens || 0;
  const outTot = totalUsage.outputTokens || 0;
  const cachedTot = totalUsage.cachedInputTokens || 0;
  const latTot = totalUsage.latencyMs || 0;
  const callsTot = totalUsage.calls ?? 1;
  const retriesTot = totalUsage.retries || 0;
  const rlTot = totalUsage.rateLimited || 0;

  const baseIn = Math.floor(inTot / n);
  const baseOut = Math.floor(outTot / n);
  const baseCached = Math.floor(cachedTot / n);
  const baseLat = Math.floor(latTot / n);

  return Array.from({ length: n }, (_, idx) => ({
    inputTokens: baseIn + (idx === 0 ? inTot - baseIn * n : 0),
    outputTokens: baseOut + (idx === 0 ? outTot - baseOut * n : 0),
    cachedInputTokens: baseCached + (idx === 0 ? cachedTot - baseCached * n : 0),
    latencyMs: baseLat + (idx === 0 ? latTot - baseLat * n : 0),
    calls: idx === 0 ? callsTot : 0,
    batchCalls: idx === 0 ? 1 : 0,
    retries: idx === 0 ? retriesTot : 0,
    rateLimited: idx === 0 ? rlTot : 0,
  }));
}

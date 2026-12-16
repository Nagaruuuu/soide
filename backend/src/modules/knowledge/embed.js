// Embedding đa engine, chọn bằng EMBED_PROVIDER. Mặc định "hash": offline,
// 0đ, đủ cho pilot; "gemini": ngữ nghĩa thật, tốn phí; "mock": test.
// Không lộ key ra frontend — mọi gọi ở server.
import { aiError, withTimeout } from "../aiReview/provider.js";
import { buildEmbedCacheKey, getCachedEmbedding, setCachedEmbedding } from "../llm/cache.js";

export const EMBED_DIM = 512;

export function embedConfig() {
  const llmIsGemini = String(process.env.LLM_PROVIDER || "gemini").toLowerCase() === "gemini";
  return {
    provider: process.env.EMBED_PROVIDER || "hash",
    model: process.env.EMBED_MODEL || "text-embedding-004",
    apiKey: process.env.EMBED_API_KEY || (llmIsGemini ? (process.env.LLM_API_KEY || "") : ""),
    baseUrl: process.env.EMBED_BASE_URL || (llmIsGemini && process.env.LLM_BASE_URL ? process.env.LLM_BASE_URL : "https://generativelanguage.googleapis.com"),
    timeoutMs: Number(process.env.LLM_TIMEOUT_MS || 20000),
    maxChunks: Number(process.env.EMBED_MAX_CHUNKS || 2000),
    maxChars: Number(process.env.EMBED_MAX_CHARS || 2000000),
    pricePer1kChars: Number(process.env.EMBED_PRICE_PER_1K_CHARS || 0), // USD/1k ký tự
    // T17: nhiều câu 1 lượt — thử :batchEmbedContents trước, hỏng thì rơi về
    // gọi song song giới hạn. EMBED_BATCH_REQUESTS=0 để tắt hẳn batch endpoint.
    batchRequests: String(process.env.EMBED_BATCH_REQUESTS || "1") !== "0",
    embedConcurrency: Number(process.env.EMBED_CONCURRENCY || 8),
  };
}

// Hash embedding: char 3-gram -> dim buckets, L2-norm. Deterministic, offline.
// Giới hạn đã biết: chỉ khớp từ vựng/từ láy, khái niệm diễn đạt khác dễ trượt.
export function hashEmbed(text = "", dim = EMBED_DIM) {
  const v = new Float32Array(dim);
  const s = String(text ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!s) return Array.from(v);
  const grams = new Set();
  for (let i = 0; i < s.length; i++) {
    for (const n of [2, 3, 4]) {
      if (i + n <= s.length) grams.add(s.slice(i, i + n));
    }
  }
  for (const g of grams) {
    let h = 2166136261;
    for (let i = 0; i < g.length; i++) { h ^= g.codePointAt(i); h = Math.imul(h, 16777619); }
    v[(h >>> 0) % dim] += 1;
  }
  let norm = 0;
  for (let i = 0; i < dim; i++) norm += v[i] * v[i];
  norm = Math.sqrt(norm) || 1;
  return Array.from(v, (x) => x / norm);
}

export function cosine(a = [], b = []) {
  const n = Math.min(a.length, b.length);
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < n; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

// Chuẩn hóa vector provider về EMBED_DIM + L2 norm (cắt/pad) cho mọi engine.
function normalizeVector(values) {
  if (!Array.isArray(values) || !values.length) {
    throw aiError("LLM_BAD_JSON", "Embedding trả về rỗng.", 502, true);
  }
  const v = values.slice(0, EMBED_DIM);
  while (v.length < EMBED_DIM) v.push(0);
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

// Gọi 1 chuỗi (đường tuần tự, luôn hoạt động).
async function embedOne(text, cfg) {
  const doFetch = cfg.fetch || globalThis.fetch;
  const { signal, done } = withTimeout(cfg.timeoutMs, cfg.signal);
  try {
    const url = `${cfg.baseUrl.replace(/\/$/, "")}/v1beta/models/${encodeURIComponent(cfg.model)}:embedContent`;
    const res = await doFetch(url, {
      method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": cfg.apiKey }, signal,
      body: JSON.stringify({
        content: { parts: [{ text: String(text).slice(0, 8000) }] },
        outputDimensionality: EMBED_DIM,
      }),
    });
    const data = await res.json().catch((err) => {
      if (err?.name === "AbortError") throw err;
      return {};
    });
    if (res.status === 429) throw aiError("RATE_LIMITED", "Embedding giới hạn tốc độ.", 429, true);
    if (!res.ok) throw aiError("LLM_API_ERROR", `Embedding lỗi HTTP ${res.status}.`, 502, res.status >= 500);
    return normalizeVector(data?.embedding?.values);
  } catch (e) {
    if (e?.name === "AbortError") throw aiError("TIMEOUT", "Embedding quá thời gian.", 504, true);
    throw e;
  } finally {
    done();
  }
}

// Nhiều chuỗi trong 1 HTTP request (Google :batchEmbedContents).
// Rẻ hơn và nhanh hơn gọi tuần tự, nhưng endpoint này có thể không bật cho mọi
// model/tài khoản -> khi lỗi (404/400) caller tự rơi về đường song song từ batch bị lỗi.
async function embedBatch(texts, cfg) {
  const doFetch = cfg.fetch || globalThis.fetch;
  const url = `${cfg.baseUrl.replace(/\/$/, "")}/v1beta/models/${encodeURIComponent(cfg.model)}:batchEmbedContents`;
  const requests = texts.map((t) => ({
    model: `models/${cfg.model}`,
    content: { parts: [{ text: String(t).slice(0, 8000) }] },
    outputDimensionality: EMBED_DIM,
  }));
  const { signal, done } = withTimeout(cfg.timeoutMs, cfg.signal);
  try {
    const res = await doFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": cfg.apiKey },
      signal,
      body: JSON.stringify({ requests }),
    });
    const data = await res.json().catch((err) => {
      if (err?.name === "AbortError") throw err;
      return {};
    });
    if (res.status === 429) throw aiError("RATE_LIMITED", "Embedding giới hạn tốc độ.", 429, true);
    if (!res.ok) {
      const e = new Error(`batchEmbedContents lỗi HTTP ${res.status}.`);
      e.code = res.status === 404 ? "NOT_FOUND" : "LLM_API_ERROR";
      e.status = res.status;
      e.httpStatus = res.status;
      e.retryable = res.status >= 500;
      e.isAiError = true;
      throw e;
    }
    const list = data?.embeddings;
    if (!Array.isArray(list) || list.length !== texts.length) {
      throw aiError("LLM_BAD_JSON", "batchEmbedContents trả sai số phần tử.", 502, true);
    }
    return list.map((e) => normalizeVector(e?.values));
  } catch (e) {
    if (e?.name === "AbortError") throw aiError("TIMEOUT", "Embedding quá thời gian.", 504, true);
    throw e;
  } finally {
    done();
  }
}

async function geminiEmbed(texts, cfg) {
  if (!cfg.apiKey) throw aiError("NO_KEY", "Chưa cấu hình EMBED_API_KEY (hoặc LLM_API_KEY).", 400, false);
  if (!texts.length) return { vectors: [], chars: 0 };
  const chars = texts.reduce((s, t) => s + String(t).length, 0);

  const out = new Array(texts.length);
  let resumeFrom = 0;

  // 1) Nhiều chuỗi -> chia tối đa 100 phần tử/lượt cho :batchEmbedContents.
  if (texts.length > 1 && cfg.batchRequests !== false) {
    try {
      for (let i = 0; i < texts.length; i += 100) {
        const part = await embedBatch(texts.slice(i, i + 100), cfg);
        for (let j = 0; j < part.length; j++) out[i + j] = part[j];
        resumeFrom = i + part.length;
      }
      return { vectors: out, chars };
    } catch (e) {
      // Chỉ fallback sang embedOne khi endpoint batch không được hỗ trợ (400/404),
      // và chỉ tiếp tục từ vị trí batch bị lỗi (resumeFrom) để không lặp lại các batch đã xong.
      if (e?.status === 400 || e?.status === 404 || e?.code === "NOT_FOUND") {
        // rơi xuống đường song song từ resumeFrom
      } else {
        throw e;
      }
    }
  }
  if (texts.length === 1) return { vectors: [await embedOne(texts[0], cfg)], chars };

  // 2) Song song có giới hạn từ vị trí resumeFrom
  const remaining = texts.length - resumeFrom;
  if (remaining > 0) {
    const limit = Math.max(1, Number(cfg.embedConcurrency || 8));
    let next = resumeFrom;
    async function worker() {
      while (next < texts.length) {
        const i = next++;
        out[i] = await embedOne(texts[i], cfg);
      }
    }
    await Promise.all(Array.from({ length: Math.min(limit, remaining) }, worker));
  }
  return { vectors: out, chars };
}

// texts[] -> { vectors[][], costUSD, chars }. Mock: vector giả ổn định theo text.
export async function embedTexts(texts = [], cfg = embedConfig()) {
  // Cho phép override một phần (vd { signal } từ pipeline RAG) mà không mất cấu hình.
  cfg = { ...embedConfig(), ...(cfg || {}) };
  const totalChars = texts.reduce((s, t) => s + String(t ?? "").length, 0);
  if (cfg.maxChars > 0 && totalChars > cfg.maxChars) {
    throw aiError("INPUT_TOO_LONG", `Tổng độ dài văn bản (${totalChars} ký tự) vượt giới hạn ${cfg.maxChars} (EMBED_MAX_CHARS).`, 413, false);
  }
  if (cfg.provider === "mock") {
    return {
      vectors: texts.map((t) => hashEmbed("mock:" + t).map((x) => -x)),
      costUSD: 0, chars: totalChars, engine: "mock",
    };
  }
  if (cfg.provider === "hash") {
    return { vectors: texts.map((t) => hashEmbed(t)), costUSD: 0, chars: totalChars, engine: "hash" };
  }
  if (cfg.provider === "gemini") {
    if (cfg.useCache && texts.length) {
      const vectors = new Array(texts.length);
      const missMap = new Map(); // cacheKey -> { text, indices: number[] }
      let cacheHits = 0;
      for (let i = 0; i < texts.length; i++) {
        const t = String(texts[i] ?? "");
        const ck = buildEmbedCacheKey({
          provider: "gemini",
          model: cfg.model,
          dim: EMBED_DIM,
          baseUrl: cfg.baseUrl,
          taskType: cfg.taskType || "",
          text: t,
        });
        const hit = getCachedEmbedding(ck);
        if (hit) {
          vectors[i] = hit;
          cacheHits++;
        } else {
          let entry = missMap.get(ck);
          if (!entry) {
            entry = { key: ck, text: t, indices: [] };
            missMap.set(ck, entry);
          }
          entry.indices.push(i);
        }
      }
      const misses = [...missMap.values()];
      let billedChars = 0;
      if (misses.length) {
        const r = await geminiEmbed(misses.map((m) => m.text), cfg);
        billedChars = r.chars;
        misses.forEach((m, idx) => {
          const vec = r.vectors[idx];
          setCachedEmbedding(m.key, { model: cfg.model, vector: vec });
          for (const origIdx of m.indices) vectors[origIdx] = vec;
        });
      }
      return {
        vectors,
        chars: billedChars,
        costUSD: (billedChars / 1000) * cfg.pricePer1kChars,
        engine: `gemini/${cfg.model}`,
        cacheHits,
      };
    }
    const r = await geminiEmbed(texts, cfg);
    return { ...r, costUSD: (r.chars / 1000) * cfg.pricePer1kChars, engine: `gemini/${cfg.model}`, cacheHits: 0 };
  }
  throw aiError("BAD_CONFIG", `EMBED_PROVIDER "${cfg.provider}" không hỗ trợ (hash|gemini|mock).`, 400, false);
}

// --- Lưu vector: BLOB float32 thay cho JSON string (T13) ---
// JSON string 512 số/chunk ~ 5-8KB; BLOB float32 đúng 2KB và parse tức thì.
export function packVector(vec = []) {
  if (!Array.isArray(vec) && !ArrayBuffer.isView(vec)) return null;
  const f = vec instanceof Float32Array ? vec : Float32Array.from(vec);
  if (!f.length) return null;
  return new Uint8Array(f.buffer, f.byteOffset, f.byteLength);
}

export function unpackVector(blob) {
  if (!blob || !blob.byteLength || blob.byteLength < 4) return null;
  // BLOB phải chia hết cho 4, tránh đọc lệch byte
  if (blob.byteLength % 4 !== 0) return null;
  const f = new Float32Array(blob.byteLength / 4);
  const u = new Uint8Array(f.buffer);
  u.set(new Uint8Array(blob.buffer ?? blob, blob.byteOffset ?? 0, blob.byteLength));
  return f;
}

// Cosine thẳng trên BLOB float32 với buffer TÁI DÙNG.
// Trả null khi BLOB rỗng hoặc hỏng alignment/byteLength để caller fallback về JSON embedding.
export function cosineBlob(qv, blob, scratch = null) {
  if (!qv || !qv.length || !blob || !blob.byteLength || blob.byteLength < 4 || blob.byteLength % 4 !== 0) return null;
  const buf = blob.buffer ?? blob;
  const off = blob.byteOffset ?? 0;
  // Nếu BLOB nằm trên ranh giới 4 byte thì view Float32Array TRỰC TIẾP, khỏi copy.
  if (off % 4 === 0) {
    const direct = new Float32Array(buf, off, blob.byteLength / 4);
    return cosine(qv, direct);
  }
  // Ngược lại (lệch byte) thì copy vào buffer tái dùng để tránh cấp phát mỗi dòng.
  const n = blob.byteLength / 4;
  const v = scratch && scratch.length === n ? scratch : new Float32Array(n);
  const u = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  u.set(new Uint8Array(buf, off, blob.byteLength));
  return cosine(qv, v);
}

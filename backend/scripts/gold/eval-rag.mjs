// ĐO CHẤT LƯỢNG RAG trên gold-set. Chạy: node scripts/gold/eval-rag.mjs [gold-draft.json]
//
// Ba câu hỏi câu trả lời phải trả lời được, và chỉ câu thứ ba mới là câu hỏi khó:
//
//  1. CÓ tìm được đoạn đúng không?          -> hit@1 / hit@3 / MRR
//  2. Nhãn chương có đúng không?            -> chapter accuracy (chỉ đo được khi đoạn
//                                             nguồn nằm ở đầu một bài)
//  3. CÓ DÁM BỊA khi không có nguồn không?  -> false-positive rate trên câu ngoài miền
//
// (3) là điều khoá niềm tin của sản phẩm. Một RAG "hit@1 = 90%" nhưng bịa trích dẫn
// cho câu hỏi ngoài sách thì GV bị đánh lừa ngay lần đầu.
//
// Ngoài ra script quét nhiều ngưỡng để tìm điểm cắt hợp lý cho RAG_MIN_SCORE và
// RAG_MIN_TOP_SCORE — hiện hai ngưỡng này là tự đặt, chưa có căn cứ.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "dotenv/config";
import { initDb, db } from "../../src/db/db.js";
import { retrieve, ragConfig } from "../../src/modules/knowledge/retrieve.js";
import { embedConfig } from "../../src/modules/knowledge/embed.js";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const file = process.argv[2] || path.join(DIR, "gold-draft.json");
if (!fs.existsSync(file)) {
  console.error(`Không thấy ${file}. Chạy build-draft.mjs trước.`);
  process.exit(1);
}
const gold = JSON.parse(fs.readFileSync(file, "utf8"));
initDb();

// Chặn sớm một cái sai hiểm: quên dotenv thì EMBED_PROVIDER rơi về "hash"
// (offline, chỉ so khớp từ), điểm cosine ~0.03 và MỌI chỉ số đo ra đều vô nghĩa —
// kể cả "0% bịa trích dẫn" chỉ đúng do may mắn, vì không có gì đạt ngưỡng cả.
if (embedConfig().provider !== "gemini") {
  console.error(`CẢNH BÁO: đang đo với engine embedding "${embedConfig().provider}" chứ không phải gemini.`);
  console.error("Số liệu dưới đây KHÔNG đại diện chất lượng thật. Hãy kiểm tra backend/.env.");
  if (!process.env.GOLD_ALLOW_OFFLINE) process.exit(1);
}

const book = db.prepare("SELECT subject, grade FROM textbooks LIMIT 1").get();
const subject = book?.subject ?? "Tin học";
const grade = book?.grade ?? "10";

const inDomain = gold.items.filter((i) => i.kind === "in_domain");
const outDomain = gold.items.filter((i) => i.kind === "out_domain");
console.log(`Gold-set: ${inDomain.length} câu trong sách + ${outDomain.length} câu ngoài sách`);
console.log(`Sách: ${gold.book?.title ?? "?"} | lọc theo môn "${subject}", lớp "${grade}"`);
console.log(`Ngưỡng hiện tại: minScore=${ragConfig().minScore}, minTopScore=${ragConfig().minTopScore}`);
const reviewed = gold.items.filter((i) => i.reviewed).length;
console.log(`Đã GV duyệt: ${reviewed}/${gold.items.length}` + (reviewed < gold.items.length ? "  <-- CHƯA DUYỆT HẾT, số dưới đây là sơ bộ" : ""));
console.log("");

// ---- chạy truy vấn thật ----
const results = [];
for (const item of [...inDomain, ...outDomain]) {
  const r = await retrieve({
    query: item.question,
    subject,
    grade,
    topK: 5,
    // Tắt ngưỡng để lấy ĐIỀU chỉnh thô; quét ngưỡng làm ở phần sau.
    minScore: -1,
    minTopScore: -1,
  });
  const hits = r.citations || [];
  let rank = -1;
  if (item.gold?.chunk_id) rank = hits.findIndex((h) => h.id === item.gold.chunk_id) + 1;
  results.push({ item, hits, rank, status: r.status, reason: r.reason });
  if (process.env.GOLD_DEBUG) {
    console.log(`  [${item.kind}] top=${hits[0]?.score ?? "-"} id=${String(hits[0]?.id).slice(0, 8)} gold=${String(item.gold?.chunk_id).slice(0, 8)} :: ${item.question.slice(0, 50)}`);
  }
}

// ---- chỉ số ----
function metricsFor(minScore, minTop) {
  let hit1 = 0, hit3 = 0, mrrSum = 0, evaluated = 0, chapterOk = 0;
  let fp = 0, answered = 0, abstained = 0;
  for (const x of results) {
    const top = x.hits.find((h) => h.score >= minScore);
    if (x.item.kind === "out_domain") {
      if (top && top.score >= minTop) fp++;
      else abstained++;
      continue;
    }
    evaluated++;
    const rank = top ? x.hits.indexOf(top) + 1 : -1;
    const goldRank = x.item.gold?.chunk_id ? x.hits.findIndex((h) => h.id === x.item.gold.chunk_id) + 1 : -1;
    if (top && goldRank > 0) {
      const r = x.hits.indexOf(top) + 1;
      if (r === 1) hit1++;
      if (r <= 3) hit3++;
      mrrSum += 1 / r;
    }
    // Chương: so nhãn của đoạn đúng với chương gốc.
    if (x.item.gold?.chunk_id) {
      const goldChunk = db.prepare("SELECT chapter FROM chunks WHERE id=?").get(x.item.gold.chunk_id);
      if (goldChunk?.chapter && top?.chapter === goldChunk.chapter) chapterOk++;
    }
  }
  return {
    hit1: evaluated ? hit1 / evaluated : 0,
    hit3: evaluated ? hit3 / evaluated : 0,
    mrr: evaluated ? mrrSum / evaluated : 0,
    chapter: evaluated ? chapterOk / evaluated : 0,
    fpRate: outDomain.length ? fp / outDomain.length : 0,
    abstained,
  };
}

const cur = metricsFor(ragConfig().minScore, ragConfig().minTopScore);
const pct = (v) => (v * 100).toFixed(0) + "%";
console.log("=== 1. TRUY VẤN TRONG SÁCH (đo recall) ===");
console.log(`  hit@1  : ${pct(cur.hit1)}   (đoạn đúng ở vị trí 1)`);
console.log(`  hit@3  : ${pct(cur.hit3)}`);
console.log(`  MRR    : ${cur.mrr.toFixed(3)}`);
console.log(`  chương đúng: ${pct(cur.chapter)}`);
console.log("");
console.log("=== 2. CÂU NGOÀI SÁCH (đo có bịa không) ===");
console.log(`  bịa trích dẫn: ${pct(cur.fpRate)}  (mục tiêu: 0%)`);
console.log(`  từ chối trả lời: ${cur.abstained}/${outDomain.length}`);

// ---- quét ngưỡng ----
console.log("");
const inScores = results.filter((x) => x.item.kind === "in_domain").map((x) => x.hits[0]?.score ?? 0).sort((a, b) => a - b);
const outScores = results.filter((x) => x.item.kind === "out_domain").map((x) => x.hits[0]?.score ?? 0).sort((a, b) => a - b);
const q = (arr, p) => (arr.length ? arr[Math.min(arr.length - 1, Math.floor((arr.length - 1) * p))] : 0);
console.log("=== PHÂN PHỐI ĐIỂM (để xem hai nhóm có tách được không) ===");
console.log(`  trong sách (${inScores.length}) : thấp nhất ${q(inScores, 0).toFixed(3)} | p10 ${q(inScores, 0.1).toFixed(3)} | trung vị ${q(inScores, 0.5).toFixed(3)} | cao nhất ${q(inScores, 1).toFixed(3)}`);
console.log(`  ngoài sách  (${outScores.length}) : thấp nhất ${q(outScores, 0).toFixed(3)} | p10 ${q(outScores, 0.1).toFixed(3)} | trung vị ${q(outScores, 0.5).toFixed(3)} | cao nhất ${q(outScores, 1).toFixed(3)}`);
console.log("");

console.log("=== 3. QUÉT NGƯỠNG (tìm điểm cắt cho RAG_MIN_SCORE / RAG_MIN_TOP_SCORE) ===");
console.log("  minTop | hit@1 | hit@3 | chương | bịa(ngoài sách) | từ chối");
const rows = [];
for (const minTop of [0.5, 0.55, 0.6, 0.65, 0.7, 0.72, 0.75, 0.78, 0.8, 0.85, 0.9]) {
  const m = metricsFor(-1, minTop);
  rows.push({ minTop, ...m });
  console.log(
    "  " + String(minTop).padEnd(6) + " | " + pct(m.hit1).padEnd(5) + " | " + pct(m.hit3).padEnd(5) + " | " +
    pct(m.chapter).padEnd(6) + " | " + pct(m.fpRate).padEnd(14) + " | " + m.abstained
  );
}
const safe = rows.filter((r) => r.fpRate === 0);
console.log("");
if (safe.length) {
  const best = safe[0];
  console.log(`Ngưỡng an toàn: RAG_MIN_TOP_SCORE >= ${best.minTop}`);
  console.log(`  đổi lại: hit@1 ${pct(best.hit1)}, hit@3 ${pct(best.hit3)}, chương đúng ${pct(best.chapter)}`);
} else {
  console.log("KHÔNG có ngưỡng nào loại hết trích dẫn bịa trong khoảng đã quét.");
  console.log("  -> chỉ siết ngưỡng KHÔNG đủ: cần thêm tín hiệu khác (vd: độ trùng từ khóa,");
  console.log("     hoặc hỏi lại mô hình 'đoạn này có đủ để trả lời không').");
}

// ---- vài ca sai để soi ----
console.log("");
console.log("=== 4. VÀI CA SAI (để soi, không phải để khoe) ===");
const wrong = results.filter((x) => x.item.kind === "in_domain" && x.rank !== 1).slice(0, 5);
if (!wrong.length) console.log("  không có ca nào sai ở top-1.");
for (const x of wrong) {
  const top = x.hits[0];
  console.log(`  - "${x.item.question.slice(0, 76)}"`);
  console.log(`      đoạn đúng có id ${x.item.gold?.chunk_id?.slice(0, 8)} (thứ hạng ${x.rank || "không có"})`);
  console.log(`      top-1 trả về: ${(top?.chapter || "-")} | điểm ${top?.score ?? "-"}`);
}
const bia = results.filter((x) => x.item.kind === "out_domain" && x.rank === -1 && x.hits[0] && x.hits[0].score >= ragConfig().minTopScore);
if (bia.length) {
  console.log("");
  console.log(`  CẢNH BÁO: ${bia.length} câu ngoài sách vẫn bị gán trích dẫn:`);
  for (const x of bia.slice(0, 3)) console.log(`    - "${x.item.question.slice(0, 70)}" -> ${x.hits[0].chapter} (${x.hits[0].score})`);
}
// Chạy giới hạn N việc song song, GIỮ ĐÚNG THỨ TỰ kết quả.
// Dùng cho: solver sandbox (spawn tiến trình Python) và gọi LLM (I/O chậm).
// Vì sao cần: chạy tuần tự thì đề 50 câu mất 50 × độ trễ một lượt gọi.
// Vì sao có giới hạn: quá nhiều luồng sẽ đụng rate limit (429) và tự dồn cơn lũ retry.
//
// `fn(item, index)` được bọc try/catch: hàm một câu lỗi KHÔNG được làm hỏng cả đề —
// lỗi trả về `{ _error }` để caller tự xử lý (thường là ghi nhận "chưa thể kết luận").
export async function mapLimit(items = [], limit = 4, fn) {
  const list = Array.from(items);
  const results = new Array(list.length);
  if (!list.length) return results;
  const n = Math.max(1, Math.min(Number(limit) || 1, list.length));
  let next = 0;
  async function worker() {
    while (next < list.length) {
      const i = next++;
      try {
        results[i] = await fn(list[i], i);
      } catch (e) {
        results[i] = { _error: e };
      }
    }
  }
  await Promise.all(Array.from({ length: n }, worker));
  return results;
}
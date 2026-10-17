// Khoá so khớp cho bộ lọc môn/lớp/bộ sách.
//
// Vì sao cần: GV gõ tay nên cùng một môn sẽ xuất hiện dưới nhiều dạng
// ("Tin học", "tin học", "Tin hoc", "tin_hoc"). So khớp chuỗi thô thì RAG im lặng
// trả về 0 trích dẫn — GV chỉ thấy "chưa có nguồn", không hiểu là do lệch tên môn.
// Chuẩn hoá 1 lần lúc nạp rồi lưu vào cột riêng: SQL không cần hỗ trợ unaccent
// (SQLite không có), và truy vấn vẫn dùng index được.

export function normKey(v) {
  return String(v ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

export const KEY_FIELDS = ["subject", "grade", "book_series"];
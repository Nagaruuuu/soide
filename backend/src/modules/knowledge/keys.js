// Khoá so khớp cho bộ lọc môn/lớp/bộ sách.
//
// Vì sao cần: GV gõ tay nên cùng một môn sẽ xuất hiện dưới nhiều dạng
// ("Tin học", "tin học", "Tin hoc", "tin_hoc") hoặc biến thể i/y tiếng Việt
// ("Địa lí" vs "Địa lý", "Vật lí" vs "Vật lý", "Sinh lí" vs "Sinh lý", "Mĩ thuật" vs "Mỹ thuật").
// Chuẩn hoá 1 lần lúc nạp rồi lưu vào cột riêng: SQL không cần hỗ trợ unaccent
// (SQLite không có), và truy vấn vẫn dùng index được.

const SUBJECT_IY_CANON = [
  [/diali/g, "dialy"],
  [/vatli/g, "vatly"],
  [/sinhli/g, "sinhly"],
  [/tamli/g, "tamly"],
  [/hoali/g, "hoaly"],
  [/mithuat/g, "mythuat"],
  [/mihoc/g, "myhoc"],
  [/^li$/, "ly"],
];

export function normKey(v) {
  let s = String(v ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
  for (const [re, rep] of SUBJECT_IY_CANON) {
    s = s.replace(re, rep);
  }
  return s;
}

export const KEY_FIELDS = ["subject", "grade", "book_series"];

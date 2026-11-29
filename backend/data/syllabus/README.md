# Thư mục Mục lục Chương trình THPT (CT GDPT 2018)

Thư mục này chứa file `.json` mục lục (tên chủ đề/chương và tên bài học) cho các môn & khối lớp THPT (10, 11, 12).
- Hệ thống tự đọc tất cả file `.json` trong thư mục này (trừ `schema.example.json`).
- Không chứa toàn văn SGK có bản quyền, chỉ chứa danh mục tên chương/bài công khai để kiểm tra lỗi vượt phạm vi chương trình (`ngoai_pham_vi_sgk`).
- Có thể tạo file trực tiếp theo mẫu `schema.example.json` hoặc nạp qua API `POST /api/admin/syllabus` (yêu cầu quyền Admin).

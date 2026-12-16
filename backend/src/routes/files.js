// POST /api/files/extract — trích xuất text thuần code, không AI, không gửi ra ngoài.
import { Router } from "express";
import { uploadSmall, EXTRACT_ROUTE_MAX_MB, truncateFilenamePreservingExt } from "../middleware/upload.js";
import { extractFromBuffer } from "../modules/extract/extract.js";
import { detectFileType } from "../modules/extract/fileTypes.js";
import { allowServerOcr } from "../config.js";

const r = Router();

r.post("/files/extract", (req, res, next) => {
  uploadSmall(req, res, async (multerErr) => {
    try {
      if (multerErr) {
        if (multerErr.code === "LIMIT_FILE_SIZE") {
          return res.status(413).json({ error_code: "FILE_TOO_LARGE", message_vi: `File đề thi vượt giới hạn ${EXTRACT_ROUTE_MAX_MB}MB (route trích nhanh). Hãy tách nhỏ file.`, retryable: false });
        }
        if (multerErr.code === "LIMIT_UNEXPECTED_FILE") {
          return res.status(400).json({ error_code: "EMPTY_FILE", message_vi: "Chưa chọn file (field `file`).", retryable: false });
        }
        if (String(multerErr.code || "").startsWith("LIMIT_")) {
          return res.status(413).json({ error_code: "FILE_TOO_LARGE", message_vi: "File gửi lên vượt giới hạn cho phép.", retryable: false });
        }
        return next(multerErr);
      }
      if (!req.file?.buffer) {
        const e = new Error("Chưa chọn file (field `file`).");
        e.code = "EMPTY_FILE"; e.status = 400;
        throw e;
      }
      // Kiểm tra tên nguy hiểm (path traversal) trên tên GỐC trước khi cắt ngắn
      const rawName = String(req.file.originalname || "");
      if (rawName.includes("..") || rawName.includes("/") || rawName.includes("\\") || rawName.includes("\0")) {
        const e = new Error("Tên file không hợp lệ.");
        e.code = "UNSUPPORTED_TYPE"; e.status = 415;
        throw e;
      }
      const originalName = truncateFilenamePreservingExt(rawName, 200);
      const out = await extractFromBuffer(req.file.buffer, { originalName, mimetype: req.file.mimetype, allowOcr: allowServerOcr() });
      const detected = detectFileType({ buffer: req.file.buffer, originalName, mimetype: req.file.mimetype });
      res.json({ ...out, next: { hint: "Dán `text` vào exam_text của POST /api/checks để chạy parser/rules hiện có.", detected } });
    } catch (e) {
      next(e);
    } finally {
      // Luôn giải phóng buffer ngay cả khi xảy ra lỗi để GC thu hồi sớm
      if (req.file) req.file.buffer = null;
    }
  });
});

export default r;

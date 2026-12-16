// Đọc ZIP central directory + kiểm tra bung nén có chặn ngưỡng (bounded inflate)
// để chặn zip-bomb (kể cả header giả mạo kích thước) TRƯỚC khi mammoth/JSZip bung RAM.
import { inflateRawSync } from "node:zlib";
import { extractError } from "./fileTypes.js";

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const DEFAULT_MAX_UNCOMPRESSED = 256 * 1024 * 1024;
const DEFAULT_MAX_ENTRIES = 100000;

function findEocd(buffer) {
  // EOCD nằm trong 64KB cuối (cộng comment tối đa 64KB) và phải khớp chính xác độ dài comment.
  const start = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= start; i--) {
    if (buffer.readUInt32LE(i) === EOCD_SIG) {
      const commentLen = buffer.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buffer.length) return i;
    }
  }
  return -1;
}

export function inspectZip(
  buffer,
  { maxUncompressedBytes = DEFAULT_MAX_UNCOMPRESSED, maxZipEntries = DEFAULT_MAX_ENTRIES } = {},
) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw extractError("ZIP_INVALID", "File ZIP quá nhỏ hoặc không hợp lệ.", 422);
  }
  const eocd = findEocd(buffer);
  if (eocd < 0) {
    throw extractError("ZIP_INVALID", "Không đọc được cấu trúc file (có thể bị hỏng).", 422);
  }

  const diskNum = buffer.readUInt16LE(eocd + 4);
  const cdStartDisk = buffer.readUInt16LE(eocd + 6);
  const diskEntries = buffer.readUInt16LE(eocd + 8);
  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const cenSize = buffer.readUInt32LE(eocd + 12);
  const cenOffset = buffer.readUInt32LE(eocd + 16);

  // Từ chối ZIP64 markers (0xFFFF / 0xFFFFFFFF)
  if (
    diskNum === 0xffff ||
    cdStartDisk === 0xffff ||
    diskEntries === 0xffff ||
    totalEntries === 0xffff ||
    cenSize === 0xffffffff ||
    cenOffset === 0xffffffff
  ) {
    throw extractError("ZIP_INVALID", "Không hỗ trợ định dạng ZIP64 hoặc cấu trúc ZIP không hợp lệ.", 422);
  }

  // Từ chối ZIP đa đĩa hoặc số mục không đồng nhất
  if (diskNum !== 0 || cdStartDisk !== 0 || diskEntries !== totalEntries) {
    throw extractError("ZIP_INVALID", "Cấu trúc file ZIP đa đĩa không hợp lệ.", 422);
  }

  // Từ chối offset lệch / Central Directory không khớp EOCD
  if (cenOffset >= buffer.length || cenOffset + cenSize > eocd || cenOffset + cenSize !== eocd) {
    throw extractError("ZIP_INVALID", "Cấu trúc Central Directory của file ZIP không hợp lệ.", 422);
  }

  // Fail-closed nếu không có mục nào hoặc byte đầu tại cenOffset không phải CEN_SIG
  if (totalEntries === 0 || cenOffset + 46 > eocd || buffer.readUInt32LE(cenOffset) !== CEN_SIG) {
    throw extractError("ZIP_INVALID", "File ZIP rỗng hoặc Central Directory bị hỏng.", 422);
  }

  if (totalEntries > maxZipEntries) {
    throw extractError("FILE_TOO_COMPLEX", `File có ${totalEntries} mục nén, vượt giới hạn ${maxZipEntries}.`, 413);
  }

  const cenEnd = cenOffset + cenSize;
  let pos = cenOffset;
  let uncompressedBytes = 0;
  let count = 0;

  while (pos + 46 <= cenEnd && buffer.readUInt32LE(pos) === CEN_SIG) {
    const method = buffer.readUInt16LE(pos + 10);
    const compSize = buffer.readUInt32LE(pos + 20);
    const uncompSize = buffer.readUInt32LE(pos + 24);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localHeaderOffset = buffer.readUInt32LE(pos + 42);

    const nextPos = pos + 46 + nameLen + extraLen + commentLen;
    if (nextPos > cenEnd) {
      throw extractError("ZIP_INVALID", "Mục Central Directory bị cắt cụt hoặc sai độ dài.", 422);
    }

    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      throw extractError("ZIP_INVALID", "Không hỗ trợ mục ZIP64 trong file.", 422);
    }

    if (compSize > 0 && uncompSize === 0) {
      throw extractError("ZIP_BOMB", "Phát hiện mục nén bất thường trong file ZIP (nghi ngờ zip-bomb).", 413);
    }
    if (uncompSize > maxUncompressedBytes || uncompressedBytes + uncompSize > maxUncompressedBytes) {
      const mb = Math.round((uncompressedBytes + uncompSize) / 1024 / 1024);
      throw extractError("ZIP_BOMB", `File bung nén khoảng ${mb}MB, vượt giới hạn cho phép. Hãy tách nhỏ file.`, 413);
    }

    if (localHeaderOffset + 30 > cenOffset || buffer.readUInt32LE(localHeaderOffset) !== LFH_SIG) {
      throw extractError("ZIP_INVALID", "Local File Header của file ZIP không hợp lệ.", 422);
    }
    const lfhNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const lfhExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataStart > cenOffset || dataEnd > cenOffset) {
      throw extractError("ZIP_INVALID", "Dữ liệu mục nén vượt ngoài phạm vi file ZIP.", 422);
    }

    let actualUncomp = uncompSize;
    if (method === 0) {
      if (compSize !== uncompSize) {
        throw extractError("ZIP_INVALID", "Mục không nén (STORED) có kích thước không khớp.", 422);
      }
    } else if (method === 8) {
      if (compSize > 0) {
        const remaining = maxUncompressedBytes - uncompressedBytes;
        const compSlice = buffer.subarray(dataStart, dataEnd);
        let inflated;
        try {
          inflated = inflateRawSync(compSlice, { maxOutputLength: remaining });
        } catch (err) {
          if (err?.code === "ERR_BUFFER_TOO_LARGE") {
            throw extractError("ZIP_BOMB", "Phát hiện zip-bomb: dữ liệu bung nén thực tế vượt giới hạn cho phép.", 413);
          }
          throw extractError("ZIP_INVALID", "Luồng nén DEFLATE trong file ZIP bị hỏng.", 422);
        }
        actualUncomp = inflated.length;
        if (actualUncomp > remaining) {
          throw extractError("ZIP_BOMB", "Phát hiện zip-bomb: dữ liệu bung nén thực tế vượt giới hạn cho phép.", 413);
        }
        if (actualUncomp > uncompSize) {
          throw extractError("ZIP_BOMB", "Phát hiện zip-bomb: kích thước bung nén thực tế lớn hơn khai báo header.", 413);
        }
        if (actualUncomp !== uncompSize) {
          throw extractError("ZIP_INVALID", "Kích thước bung nén trong header ZIP không khớp dữ liệu thực tế.", 422);
        }
      }
    } else {
      throw extractError("ZIP_INVALID", `Phương thức nén ZIP (${method}) không được hỗ trợ.`, 422);
    }

    uncompressedBytes += actualUncomp;
    count++;
    pos = nextPos;

    if (count > maxZipEntries) {
      throw extractError("FILE_TOO_COMPLEX", `File có hơn ${maxZipEntries} mục nén, vượt giới hạn ${maxZipEntries}.`, 413);
    }
  }

  if (count === 0 || count !== totalEntries || pos !== cenEnd) {
    throw extractError("ZIP_INVALID", "Số mục Central Directory của file ZIP không khớp khai báo.", 422);
  }

  return { entries: count, declaredEntries: totalEntries, uncompressedBytes };
}

export function guardZipBomb(buffer, { maxUncompressedBytes, maxZipEntries }) {
  const info = inspectZip(buffer, { maxUncompressedBytes, maxZipEntries });
  if (info.entries > maxZipEntries) {
    throw extractError("FILE_TOO_COMPLEX", `File có ${info.entries} mục nén, vượt giới hạn ${maxZipEntries}.`, 413);
  }
  if (info.uncompressedBytes > maxUncompressedBytes) {
    const mb = Math.round(info.uncompressedBytes / 1024 / 1024);
    throw extractError("ZIP_BOMB", `File bung nén khoảng ${mb}MB, vượt giới hạn cho phép. Hãy tách nhỏ file.`, 413);
  }
  return info;
}

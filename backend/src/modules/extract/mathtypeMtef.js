// Giải mã công thức MathType (OLE2 Compound Document -> stream "Equation Native" -> MTEF -> LaTeX/text).
// Cho phép đọc trực tiếp công thức Toán/Lý/Hóa nhúng trong file .docx (word/embeddings/oleObject*.bin)
// mà mammoth.extractRawText() bỏ qua hoàn toàn.

const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;

/**
 * Đọc một stream theo tên từ buffer OLE2 Compound File (.bin).
 * Trả về Buffer hoặc null nếu không hợp lệ / không tìm thấy.
 */
export function extractOleStream(buf, streamName = "Equation Native") {
  if (!Buffer.isBuffer(buf) || buf.length < 512) return null;
  if (!buf.subarray(0, 8).equals(OLE2_MAGIC)) return null;

  const sectorShift = buf.readUInt16LE(30);
  const miniSectorShift = buf.readUInt16LE(32);
  if (sectorShift < 6 || sectorShift > 16 || miniSectorShift < 4 || miniSectorShift > sectorShift) {
    return null;
  }
  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << miniSectorShift;

  const maxSectors = Math.ceil(Math.max(0, buf.length - 512) / sectorSize);
  if (maxSectors <= 0) return null;

  const numFatSectors = buf.readUInt32LE(44);
  const firstDirSector = buf.readUInt32LE(48);
  const miniStreamCutoff = buf.readUInt32LE(56) || 4096;
  const firstMiniFatSector = buf.readUInt32LE(60);
  const firstDifatSector = buf.readUInt32LE(68);
  const numDifatSectors = buf.readUInt32LE(72);

  if (firstDirSector >= maxSectors) return null;

  const entriesPerFat = sectorSize / 4;
  const maxFatEntries = Math.min(maxSectors + entriesPerFat, 1_048_576);
  const maxFatSectors = Math.min(maxSectors, 4096);
  const cappedNumFatSectors = Math.min(numFatSectors, maxFatSectors);
  const cappedNumDifatSectors = Math.min(numDifatSectors, maxSectors);

  const sectorOffset = (secId) => 512 + secId * sectorSize;
  const readSector = (secId) => {
    if (secId < 0 || secId >= maxSectors) return null;
    const off = sectorOffset(secId);
    if (off < 0 || off + sectorSize > buf.length) return null;
    return buf.subarray(off, off + sectorSize);
  };

  // 1. Thu thập danh sách các FAT sector IDs từ DIFAT (có chặn biên và từ chối sector ID vượt phạm vi)
  const fatSectorIds = [];
  for (let i = 0; i < 109 && fatSectorIds.length < cappedNumFatSectors; i++) {
    const id = buf.readUInt32LE(76 + i * 4);
    if (id === FREESECT || id === ENDOFCHAIN) continue;
    if (id >= maxSectors) return null;
    fatSectorIds.push(id);
    if (fatSectorIds.length * entriesPerFat > maxFatEntries) return null;
  }
  let difatSec = firstDifatSector;
  let difatGuard = 0;
  const seenDifat = new Set();
  while (
    difatSec !== ENDOFCHAIN &&
    difatSec !== FREESECT &&
    !seenDifat.has(difatSec) &&
    difatGuard++ < cappedNumDifatSectors + 2 &&
    fatSectorIds.length < cappedNumFatSectors
  ) {
    if (difatSec >= maxSectors) return null;
    seenDifat.add(difatSec);
    const sec = readSector(difatSec);
    if (!sec) break;
    const perSec = sectorSize / 4 - 1;
    for (let i = 0; i < perSec && fatSectorIds.length < cappedNumFatSectors; i++) {
      const id = sec.readUInt32LE(i * 4);
      if (id === FREESECT || id === ENDOFCHAIN) continue;
      if (id >= maxSectors) return null;
      fatSectorIds.push(id);
      if (fatSectorIds.length * entriesPerFat > maxFatEntries) return null;
    }
    difatSec = sec.readUInt32LE(sectorSize - 4);
  }

  if (fatSectorIds.length === 0) return null;

  // 2. Xây dựng bảng FAT (chặn cứng dung lượng tối đa <= 4MB)
  const totalFatEntries = fatSectorIds.length * entriesPerFat;
  if (totalFatEntries > maxFatEntries) return null;
  const fat = new Uint32Array(totalFatEntries);
  for (let i = 0; i < fatSectorIds.length; i++) {
    const sec = readSector(fatSectorIds[i]);
    if (!sec) continue;
    for (let j = 0; j < entriesPerFat; j++) {
      fat[i * entriesPerFat + j] = sec.readUInt32LE(j * 4);
    }
  }

  const readChain = (startSec, maxBytes = 1024 * 1024) => {
    const chunks = [];
    let cur = startSec;
    let total = 0;
    const seen = new Set();
    while (cur !== ENDOFCHAIN && cur !== FREESECT && cur < fat.length && !seen.has(cur) && total < maxBytes) {
      seen.add(cur);
      const sec = readSector(cur);
      if (!sec) break;
      chunks.push(sec);
      total += sec.length;
      cur = fat[cur];
    }
    return Buffer.concat(chunks);
  };

  // 3. Đọc Directory entries (mỗi entry 128 bytes)
  const dirBuf = readChain(firstDirSector);
  if (!dirBuf.length) return null;

  const targetLower = streamName.toLowerCase();
  let rootEntry = null;
  let targetEntry = null;

  for (let off = 0; off + 128 <= dirBuf.length; off += 128) {
    const entry = dirBuf.subarray(off, off + 128);
    const objType = entry[66]; // 5 = Root, 2 = Stream
    const nameLen = entry.readUInt16LE(64);
    if (nameLen < 2 || nameLen > 64) continue;
    const name = entry.subarray(0, nameLen - 2).toString("utf16le");
    const startSec = entry.readUInt32LE(116);
    const size = entry.readUInt32LE(120);
    if (objType === 5 && !rootEntry) {
      rootEntry = { name, startSec, size };
    } else if (objType === 2 && name.toLowerCase() === targetLower) {
      targetEntry = { name, startSec, size };
      break;
    }
  }
  if (!targetEntry) return null;

  // 4. Nếu size < miniStreamCutoff, đọc từ MiniStream trong Root Entry
  if (targetEntry.size < miniStreamCutoff && rootEntry && firstMiniFatSector !== ENDOFCHAIN && firstMiniFatSector !== FREESECT) {
    const miniStream = readChain(rootEntry.startSec).subarray(0, rootEntry.size);
    const miniFatBuf = readChain(firstMiniFatSector);
    const miniFat = new Uint32Array(Math.floor(miniFatBuf.length / 4));
    for (let i = 0; i < miniFat.length; i++) miniFat[i] = miniFatBuf.readUInt32LE(i * 4);

    const chunks = [];
    let cur = targetEntry.startSec;
    let total = 0;
    const seen = new Set();
    while (cur !== ENDOFCHAIN && cur !== FREESECT && cur < miniFat.length && !seen.has(cur) && total < targetEntry.size) {
      seen.add(cur);
      const off = cur * miniSectorSize;
      if (off >= miniStream.length) break;
      const take = Math.min(miniSectorSize, miniStream.length - off);
      chunks.push(miniStream.subarray(off, off + take));
      total += miniSectorSize;
      cur = miniFat[cur];
    }
    return Buffer.concat(chunks).subarray(0, targetEntry.size);
  }

  return readChain(targetEntry.startSec, targetEntry.size + sectorSize).subarray(0, targetEntry.size);
}

// Bảng ánh xạ ký tự Toán học từ Unicode / MTCode sang biểu diễn đọc được
const CHAR_MAP = {
  0x2264: "≤",
  0x2265: "≥",
  0x2260: "≠",
  0x2248: "≈",
  0x2208: "∈",
  0x2209: "∉",
  0x2282: "⊂",
  0x2283: "⊃",
  0x2286: "⊆",
  0x2287: "⊇",
  0x222a: "∪",
  0x2229: "∩",
  0x2205: "∅",
  0x221e: "∞",
  0x00d7: "×",
  0x00f7: "÷",
  0x00b1: "±",
  0x2213: "∓",
  0x2200: "∀",
  0x2203: "∃",
  0x21d2: "⇒",
  0x21d4: "⇔",
  0x2192: "→",
  0x2212: "-",
  0x22c5: "·",
  0x00b7: "·",
  0x2026: "...",
  0x22ef: "...",
  0x03b1: "α",
  0x03b2: "β",
  0x03b3: "γ",
  0x03b4: "δ",
  0x0394: "Δ",
  0x03b8: "θ",
  0x03bb: "λ",
  0x03c0: "π",
  0x03c3: "σ",
  0x03c6: "φ",
  0x03c9: "ω",
  0x211d: "ℝ",
  0x211b: "ℝ",
  0x2115: "ℕ",
  0x2124: "ℤ",
  0x211a: "ℚ",
  0x2223: "|",
  // Physics & Math THPT symbols
  0x03a9: "Ω",
  0x2126: "Ω",
  0x03bc: "μ",
  0x00b5: "μ",
  0x03b5: "ε",
  0x03f5: "ε",
  0x03c1: "ρ",
  0x03b7: "η",
  0x03c4: "τ",
  0x03a6: "Φ",
  0x03a8: "Ψ",
  0x03c8: "ψ",
  0x03bd: "ν",
  0x03ba: "κ",
  0x03c7: "χ",
  0x03b6: "ζ",
  0x03be: "ξ",
  0x03a3: "Σ",
  0x03a0: "Π",
  0x039b: "Λ",
  0x0393: "Γ",
  0x0398: "Θ",
  0x00b0: "°",
  0x2032: "′",
  0x2033: "″",
  0x2220: "∠",
  0x22a5: "⊥",
  0x2225: "∥",
  0x25b3: "△",
  0x2206: "△",
  0x2261: "≡",
  0x221d: "∝",
  0x223c: "∼",
  0x2245: "≅",
  0x2202: "∂",
  0x2207: "∇",
  0x2190: "←",
  0x2194: "↔",
  0x21cc: "⇌",
  0x2191: "↑",
  0x2193: "↓",
  0x20d7: "\u20d7",
};

function applyEmbells(base, embells) {
  let res = base;
  for (const emb of embells) {
    switch (emb) {
      case 2:
        res = `\\dot{${res}}`;
        break;
      case 3:
        res = `\\ddot{${res}}`;
        break;
      case 5:
        res = `${res}'`;
        break;
      case 6:
        res = `${res}''`;
        break;
      case 8:
        res = `\\tilde{${res}}`;
        break;
      case 9:
        res = `\\hat{${res}}`;
        break;
      case 11:
        res = `\\vec{${res}}`;
        break;
      case 12:
        res = `\\overleftarrow{${res}}`;
        break;
      case 13:
        res = `\\overleftrightarrow{${res}}`;
        break;
      case 17:
        res = `\\bar{${res}}`;
        break;
      case 18:
        res = `\\underline{${res}}`;
        break;
      case 20:
        res = `${res}'''`;
        break;
      case 21:
        res = `\\widehat{${res}}`;
        break;
      default:
        break;
    }
  }
  return res;
}

function mapMathChar(code) {
  if (!code || code === 0xffff) return "";
  if (CHAR_MAP[code]) return CHAR_MAP[code];
  if (code >= 0x20 && code <= 0x7e) return String.fromCharCode(code);
  if (code >= 0x00a0 && code <= 0x2fff) return String.fromCharCode(code);
  return "";
}

/**
 * Đọc chuỗi MTEF (sau 28-byte EQNOLEFILEHDR) sang biểu thức toán học.
 */
export function parseMtefToText(eqNativeBuf) {
  if (!Buffer.isBuffer(eqNativeBuf) || eqNativeBuf.length < 10) return "";
  // EQNOLEFILEHDR: 2 bytes đầu là cbHdr (thường = 28)
  const cbHdr = eqNativeBuf.readUInt16LE(0);
  const start = cbHdr >= 4 && cbHdr < eqNativeBuf.length ? cbHdr : 28;
  const buf = eqNativeBuf.subarray(start);
  if (buf.length < 6) return "";

  const mtefVer = buf[0];
  let pos = mtefVer >= 5 ? 5 : 4;
  if (mtefVer >= 5) {
    // MTEF v5: 5 bytes header -> null-terminated app key (VD: "DSMT6\0" / "DSMT7\0") -> 1 byte equation options
    while (pos < buf.length && buf[pos] !== 0) pos++;
    if (pos < buf.length) pos++; // skip \0
    if (pos < buf.length) pos++; // skip 1 byte equation options (0=display, 1=inline)
  }

  const readNudge = () => {
    if (pos + 2 > buf.length) return;
    const dx = buf.readInt8(pos++);
    const dy = buf.readInt8(pos++);
    if (dx === -128 && dy === -128 && pos + 4 <= buf.length) {
      pos += 4; // long nudge
    }
  };

  const skipNullStr = () => {
    while (pos < buf.length && buf[pos] !== 0) pos++;
    if (pos < buf.length) pos++;
  };

  // Đọc count giá trị nibble-encoded (mỗi giá trị kết thúc bằng nibble 0xF) trong EQN_PREFS
  const skipNibbleArray = () => {
    if (pos >= buf.length) return;
    const count = buf[pos++];
    let done = 0;
    let hiTurn = true;
    let curByte = 0;
    while (done < count && pos <= buf.length) {
      let nib;
      if (hiTurn) {
        if (pos >= buf.length) break;
        curByte = buf[pos++];
        nib = (curByte >> 4) & 0x0f;
      } else {
        nib = curByte & 0x0f;
      }
      hiTurn = !hiTurn;
      if (nib === 0x0f) done++;
    }
  };

  const skipEqnPrefs = () => {
    if (pos >= buf.length) return;
    pos++; // options
    skipNibbleArray(); // sizes
    skipNibbleArray(); // spaces
    if (pos >= buf.length) return;
    const nStyles = buf[pos++];
    for (let i = 0; i < nStyles && pos < buf.length; i++) {
      const fontIdx = buf[pos++];
      if (fontIdx !== 0 && pos < buf.length) pos++; // char style
    }
  };

  // Đọc danh sách EMBELL đính kèm một CHAR (kết thúc bởi END = 0) và trả về mảng mã embellishment.
  const readEmbellList = () => {
    const embells = [];
    let guard = 0;
    while (pos < buf.length && guard++ < 64) {
      const tag = buf[pos++];
      if (tag === 0) break;
      if (tag === 6) {
        const eOpts = buf[pos++] ?? 0;
        if (eOpts & 0x08) readNudge();
        if (pos >= buf.length) break;
        embells.push(buf[pos++]);
      } else {
        pos--;
        readObjectList(4, false);
        break;
      }
    }
    return embells;
  };

  // Đọc một danh sách các object (kết thúc bởi END = 0).
  // Nếu collectLines=true (dùng cho TMPL), trả về mảng chuỗi ứng với từng LINE con bên trong template.
  const readObjectList = (maxDepth = 16, collectLines = false) => {
    if (maxDepth <= 0) return collectLines ? [] : "";
    let out = "";
    const lines = [];
    let guard = 0;
    while (pos < buf.length && guard++ < 5000) {
      const tagByte = buf[pos++];

      if (tagByte === 0) {
        // END
        break;
      } else if (tagByte === 1) {
        // LINE
        const opts = buf[pos++] ?? 0;
        if (opts & 0x08) readNudge();
        if (opts & 0x04) pos += 2; // line spacing
        if (opts & 0x02) {
          // ruler record follows: 2 bytes + stops
          if (pos + 2 <= buf.length) {
            const nStops = buf[pos] ?? 0;
            pos += 2 + nStops * 3;
          }
        }
        let lineText = "";
        if (!(opts & 0x01)) {
          lineText = readObjectList(maxDepth - 1, false);
        }
        if (collectLines) lines.push(lineText);
        else out += lineText;
      } else if (tagByte === 2) {
        // CHAR (MTEF v5): opts, [nudge], typeface, [mtcode if !(opts & 0x20)], [enc8 if opts & 0x04], [enc16 if opts & 0x10], [embell if opts & 0x01]
        const opts = buf[pos++] ?? 0;
        if (opts & 0x08) readNudge();
        if (pos >= buf.length) break;
        const typeface = buf[pos++];
        void typeface;
        let ch = 0;
        if (!(opts & 0x20)) {
          if (pos + 2 > buf.length) break;
          ch = buf.readUInt16LE(pos);
          pos += 2;
        }
        // Trong MTEF v5: bit 0x04 = CHAR_ENC_CHAR_8 (1 byte), bit 0x10 = CHAR_ENC_CHAR_16 (2 bytes) nằm TRƯỚC CHAR_EMBELL (0x01)
        let enc8 = 0;
        let enc16 = 0;
        if (opts & 0x04) {
          if (pos >= buf.length) break;
          enc8 = buf[pos++];
        }
        if (opts & 0x10) {
          if (pos + 2 > buf.length) break;
          enc16 = buf.readUInt16LE(pos);
          pos += 2;
        }
        const embells = (opts & 0x01) ? readEmbellList() : [];
        let mapped = mapMathChar(ch);
        if (!mapped && enc8 >= 0x20 && enc8 <= 0x7e) mapped = String.fromCharCode(enc8);
        if (!mapped && enc16) mapped = mapMathChar(enc16);
        if (mapped && embells.length) {
          mapped = applyEmbells(mapped, embells);
        }
        if (collectLines) lines.push(mapped);
        else out += mapped;
      } else if (tagByte === 3) {
        // TMPL: chứa danh sách các LINE (slots), kết thúc bởi 1 END duy nhất của TMPL
        const opts = buf[pos++] ?? 0;
        if (opts & 0x08) readNudge();
        if (pos >= buf.length) break;
        const selector = buf[pos++];
        let variation = buf[pos++] ?? 0;
        if (variation & 0x80) {
          variation = ((variation & 0x7f) << 8) | (buf[pos++] ?? 0);
        }
        const tmplOpts = buf[pos++] ?? 0;
        void tmplOpts;

        const slots = readObjectList(maxDepth - 1, true);
        let tmplOut = "";
        if (selector >= 0 && selector <= 9) {
          const body = slots[0] ?? "";
          const pairs = {
            0: ["⟨", "⟩"], 1: ["(", ")"], 2: ["{", "}"], 3: ["[", "]"],
            4: ["|", "|"], 5: ["‖", "‖"], 6: ["⌊", "⌋"], 7: ["⌈", "⌉"],
            8: ["⟦", "⟧"], 9: ["(", "]"],
          };
          const [defL, defR] = pairs[selector] || ["(", ")"];
          // MTEF v5 lưu sẵn ký tự ngoặc trái/phải ở các phần tử sau body trong TMPL
          const l = slots.length >= 2 ? slots[1] : ((variation & 0x01) || slots.length === 1 ? defL : "");
          const r = slots.length >= 3 ? slots[2] : ((variation & 0x02) || slots.length === 1 ? defR : "");
          tmplOut = `${l}${body}${r}`;
        } else if (selector === 10) {
          // ROOT: slot[0] = radicand, slot[1] = index
          const radicand = slots[0] ?? "";
          const index = slots[1] ?? "";
          tmplOut = index ? `root(${index})(${radicand})` : `sqrt(${radicand})`;
        } else if (selector === 11) {
          // FRACT: slot[0] = num, slot[1] = den
          const num = slots[0] ?? "";
          const den = slots[1] ?? "";
          const nW = /[+\-\s]/.test(num) ? `(${num})` : num;
          const dW = /[+\-\s]/.test(den) ? `(${den})` : den;
          tmplOut = `${nW}/${dW}`;
        } else if (selector === 12) {
          // UNDERBAR
          const body = slots[0] ?? "";
          tmplOut = body ? `\\underline{${body}}` : "";
        } else if (selector === 13) {
          // OVERBAR
          const body = slots[0] ?? "";
          tmplOut = body ? `\\overline{${body}}` : "";
        } else if (selector === 14) {
          const sub = slots[0] ?? "";
          tmplOut = sub.length > 1 ? `_{${sub}}` : `_${sub}`;
        } else if (selector === 15) {
          const sup = slots[0] ?? "";
          tmplOut = sup.length > 1 ? `^{${sup}}` : `^${sup}`;
        } else if (selector === 16) {
          const sub = slots[0] ?? "";
          const sup = slots[1] ?? "";
          tmplOut = `_{${sub}}^{${sup}}`;
        } else if (selector === 17) {
          // OVER/UNDER ARROW (vector or reaction arrow)
          const body = slots.find((s) => s && !/^[→←↔⇒⇔]$/.test(s.trim())) ?? "";
          tmplOut = body ? `\\vec{${body}}` : "→";
        } else if (selector === 18) {
          // INTEGRAL: slot[0] = integrand, slot[1] = lower, slot[2] = upper
          const integrand = slots[0] ?? "";
          const isIntSym = (s) => /^[∫∬∭∮∯∰]$/.test(s.trim());
          const lower = slots[1] && !isIntSym(slots[1]) ? slots[1] : "";
          const upper = slots[2] && !isIntSym(slots[2]) ? slots[2] : "";
          tmplOut = `∫${lower ? `_{${lower}}` : ""}${upper ? `^{${upper}}` : ""}${integrand ? `(${integrand})` : ""}`;
        } else if (selector === 19 || selector === 20) {
          // SUM (19) / PROD (20): slot[0] = body, slot[1] = lower, slot[2] = upper
          const sym = selector === 19 ? "∑" : "∏";
          const body = slots[0] ?? "";
          const lower = slots[1] && slots[1].trim() !== sym ? slots[1] : "";
          const upper = slots[2] && slots[2].trim() !== sym ? slots[2] : "";
          tmplOut = `${sym}${lower ? `_{${lower}}` : ""}${upper ? `^{${upper}}` : ""}${body ? `(${body})` : ""}`;
        } else if (selector >= 21 && selector <= 27) {
          const syms = { 21: "∑", 22: "∏", 23: "∐", 24: "⋃", 25: "⋂", 26: "∫", 27: "∑" };
          tmplOut = `${syms[selector] || ""}(${slots.filter(Boolean).join(", ")})`;
        } else if (selector === 30) {
          // PRE-SUB
          const sub = slots[0] ?? "";
          tmplOut = sub ? `_{${sub}}` : "";
        } else if (selector === 31) {
          // PRE-SUP
          const sup = slots[0] ?? "";
          tmplOut = sup ? `^{${sup}}` : "";
        } else if (selector === 32) {
          // PRE-SUB+SUP (Physics nuclear notation e.g. ^{235}_{92}U)
          const sub = slots[0] ?? "";
          const sup = slots[1] ?? "";
          tmplOut = `${sup ? `^{${sup}}` : ""}${sub ? `_{${sub}}` : ""}`;
        } else if (selector === 34) {
          // VECTOR template
          const body = slots[0] ?? "";
          tmplOut = body ? `\\vec{${body}}` : "";
        } else if (selector === 35) {
          // HAT / ANGLE template
          const body = slots[0] ?? "";
          tmplOut = body ? (body.length > 1 ? `\\widehat{${body}}` : `\\hat{${body}}`) : "";
        } else if (selector === 36) {
          // ARC template
          const body = slots[0] ?? "";
          tmplOut = body ? `\\overparen{${body}}` : "";
        } else if (selector === 38) {
          // STRIKETHROUGH / CANCEL (keep body)
          tmplOut = slots[0] ?? "";
        } else {
          tmplOut = slots.join("");
        }
        if (collectLines) lines.push(tmplOut);
        else out += tmplOut;
      } else if (tagByte === 4) {
        // PILE
        const opts = buf[pos++] ?? 0;
        if (opts & 0x08) readNudge();
        pos += 2;
        if (opts & 0x02 && pos + 2 <= buf.length) {
          const nStops = buf[pos] ?? 0;
          pos += 2 + nStops * 3;
        }
        const pileLines = readObjectList(maxDepth - 1, true);
        const pileOut = pileLines.filter(Boolean).join("; ");
        if (collectLines) lines.push(pileOut);
        else out += pileOut;
      } else if (tagByte === 5) {
        // MATRIX: valign(1), h_just(1), v_just(1), rows(1), cols(1), row_parts, col_parts, object list
        const opts = buf[pos++] ?? 0;
        if (opts & 0x08) readNudge();
        if (pos + 5 > buf.length) break;
        const rows = buf[pos + 3];
        const cols = buf[pos + 4];
        pos += 5;
        const partBytes = Math.ceil((rows + 1) / 4) + Math.ceil((cols + 1) / 4);
        if (pos + partBytes > buf.length) break;
        pos += partBytes;
        const matLines = readObjectList(maxDepth - 1, true);
        const matOut = `[${matLines.filter(Boolean).join("; ")}]`;
        if (collectLines) lines.push(matOut);
        else out += matOut;
      } else if (tagByte === 6) {
        // EMBELL
        const opts = buf[pos++] ?? 0;
        if (opts & 0x08) readNudge();
        pos++;
      } else if (tagByte >= 10 && tagByte <= 15) {
        // FULL, HALF, SUB, SUB2, SYM, SUBSYM
      } else if (tagByte === 16) {
        // COLOR
        pos++;
      } else if (tagByte === 17) {
        // FONT_DEF (0x11): enc_def_id (1 byte) + font name (null-terminated)
        pos++;
        skipNullStr();
      } else if (tagByte === 18) {
        // EQN_PREFS (0x12)
        skipEqnPrefs();
      } else if (tagByte === 19) {
        // ENCODING_DEF (0x13): encoding name (null-terminated)
        skipNullStr();
      } else if (tagByte === 20) {
        // COLOR_DEF (0x14)
        const opts = buf[pos++] ?? 0;
        pos += (opts & 0x01) ? 8 : 6;
        if (opts & 0x02) skipNullStr();
      } else if (tagByte === 8) {
        pos += 2;
      } else if (tagByte === 9) {
        const lsize = buf[pos++] ?? 0;
        if (lsize === 100) pos += 2;
        else if (lsize === 101) pos += 3;
        else pos += 1;
      } else {
        break;
      }
    }
    return collectLines ? lines : out;
  };

  return readObjectList(16).replace(/\s+/g, " ").trim();
}

export function extractMathTypeFromOle(oleBinBuffer) {
  const eqStream = extractOleStream(oleBinBuffer, "Equation Native");
  if (!eqStream) return "";
  return parseMtefToText(eqStream);
}

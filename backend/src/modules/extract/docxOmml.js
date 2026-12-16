// Trích xuất văn bản DOCX có giữ công thức Toán OMML (<m:oMath>) và MathType (<w:object> -> oleObject.bin).
// mammoth.extractRawText() bỏ qua hoàn toàn thẻ <m:oMath>/<m:t> và <w:object> khiến công thức biến mất.
import JSZip from "jszip";
import { extractMathTypeFromOle } from "./mathtypeMtef.js";

const ENTITY_MAP = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  "#39": "'",
};

function decodeXml(s) {
  return String(s || "").replace(/&(nbsp|amp|lt|gt|quot|apos|#39|#(\d+)|#x([0-9a-f]+));/gi, (match, token, dec, hex) => {
    if (dec !== undefined) {
      const cp = Number.parseInt(dec, 10);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    if (hex !== undefined) {
      const cp = Number.parseInt(hex, 16);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    return ENTITY_MAP[token.toLowerCase()] ?? match;
  });
}

/**
 * Tìm vị trí thẻ đóng khớp với tagName kể từ sau thẻ mở đầu tiên.
 */
function findClosingTag(xml, tagName, fromIdx) {
  const openRe = new RegExp(`<${tagName}(?:\\s(?:"[^"]*"|'[^']*'|[^>"'])*)?\\/?>`, "g");
  const closeStr = `</${tagName}>`;
  let depth = 1;
  let pos = fromIdx;
  while (depth > 0 && pos < xml.length) {
    openRe.lastIndex = pos;
    const nextOpen = openRe.exec(xml);
    const nextClose = xml.indexOf(closeStr, pos);
    if (nextClose === -1) return -1;
    if (nextOpen && nextOpen.index < nextClose) {
      if (!nextOpen[0].endsWith("/>")) depth++;
      pos = nextOpen.index + nextOpen[0].length;
    } else {
      depth--;
      if (depth === 0) return nextClose;
      pos = nextClose + closeStr.length;
    }
  }
  return -1;
}

/**
 * Trích xuất nội dung tất cả các thẻ con trực tiếp có tên tagName (bỏ qua thẻ lồng sâu hơn).
 */
function extractDirectChildren(xml, tagName) {
  const results = [];
  let pos = 0;
  const openRe = /<([a-zA-Z0-9_:-]+)(?:\s(?:"[^"]*"|'[^']*'|[^>"'])*)?\/?>/g;
  while (pos < xml.length) {
    openRe.lastIndex = pos;
    const m = openRe.exec(xml);
    if (!m) break;
    const tag = m[1];
    const afterOpen = m.index + m[0].length;
    if (m[0].endsWith("/>")) {
      if (tag === tagName) results.push("");
      pos = afterOpen;
      continue;
    }
    const closeIdx = findClosingTag(xml, tag, afterOpen);
    if (closeIdx === -1) {
      pos = afterOpen;
      continue;
    }
    if (tag === tagName) {
      results.push(xml.slice(afterOpen, closeIdx));
    }
    pos = closeIdx + tag.length + 3;
  }
  return results;
}

/**
 * Trích xuất nội dung của một thẻ con trực tiếp đầu tiên theo tên thẻ.
 */
function extractChildInner(xml, tagName) {
  const kids = extractDirectChildren(xml, tagName);
  return kids.length > 0 ? kids[0] : "";
}

/**
 * Đọc giá trị thuộc tính m:val="..." của một thẻ con trong khối *Pr. Trả về null nếu không tồn tại.
 */
function readOmmlPropVal(prXml, childTag) {
  if (!prXml) return null;
  const re = new RegExp(`<${childTag}\\b[^>]*\\bm:val=(?:"([^"]*)"|'([^']*)')`);
  const m = prXml.match(re);
  return m ? decodeXml(m[1] ?? m[2] ?? "") : null;
}

function formatOmmlAccent(base, chr) {
  if (!base) return "";
  if (chr === "\u20d7" || chr === "\u2192" || chr === "→" || chr === "\u20d1") {
    return `\\vec{${base}}`;
  }
  if (chr === "\u20d6" || chr === "\u2190" || chr === "←") {
    return `\\overleftarrow{${base}}`;
  }
  if (chr === "\u20e1" || chr === "\u2194" || chr === "↔") {
    return `\\overleftrightarrow{${base}}`;
  }
  if (chr === "\u0304" || chr === "\u0305" || chr === "\u00af" || chr === "¯" || chr === "_") {
    return `\\overline{${base}}`;
  }
  if (chr === "\u0302" || chr === "^" || chr === "\u02c6") {
    return base.length > 1 ? `\\widehat{${base}}` : `\\hat{${base}}`;
  }
  if (chr === "\u0303" || chr === "~" || chr === "\u02dc") {
    return `\\tilde{${base}}`;
  }
  if (chr === "\u0307" || chr === "\u02d9") {
    return `\\dot{${base}}`;
  }
  if (chr === "\u0308") {
    return `\\ddot{${base}}`;
  }
  if (chr === "\u2322" || chr === "\u23dc" || chr === "\u0311" || chr === "\u0361") {
    return `\\overparen{${base}}`;
  }
  return base;
}

const SKIP_OMML_PR_TAGS = new Set([
  "m:accPr", "m:barPr", "m:eqArrPr", "m:limLowPr", "m:limUppPr",
  "m:funcPr", "m:sPrePr", "m:sSubSupPr", "m:groupChrPr", "m:boxPr",
  "m:borderBoxPr", "m:mPr", "m:naryPr", "m:dPr", "m:phantPr",
  "m:rPr", "m:ctrlPr", "m:fPr", "m:radPr", "m:sSupPr", "m:sSubPr",
  "m:oMathParaPr", "m:argPr", "m:mcPr", "m:mathPr",
]);

/**
 * Chuyển đổi một khối XML OMML (<m:oMath> hoặc phần tử con) sang chuỗi toán học đọc được.
 */
export function ommlToText(xml) {
  let out = "";
  let pos = 0;
  while (pos < xml.length) {
    const nextTag = xml.indexOf("<m:", pos);
    if (nextTag === -1) break;

    const tagMatch = xml.slice(nextTag).match(/^<(m:[a-zA-Z0-9]+)(?:\s(?:"[^"]*"|'[^']*'|[^>"'])*)?\/?>/);
    if (!tagMatch) {
      pos = nextTag + 3;
      continue;
    }
    const fullTag = tagMatch[1];
    const selfClosing = tagMatch[0].endsWith("/>");
    const afterOpen = nextTag + tagMatch[0].length;

    if (selfClosing) {
      pos = afterOpen;
      continue;
    }

    const closeIdx = findClosingTag(xml, fullTag, afterOpen);
    if (closeIdx === -1) {
      pos = afterOpen;
      continue;
    }
    const inner = xml.slice(afterOpen, closeIdx);
    const afterClose = closeIdx + fullTag.length + 3; // </m:...>

    if (fullTag === "m:t") {
      out += decodeXml(inner);
    } else if (fullTag === "m:f") {
      const num = ommlToText(extractChildInner(inner, "m:num")).trim();
      const den = ommlToText(extractChildInner(inner, "m:den")).trim();
      const nWrap = /[+\-\s]/.test(num) ? `(${num})` : num;
      const dWrap = /[+\-\s]/.test(den) ? `(${den})` : den;
      out += `${nWrap}/${dWrap}`;
    } else if (fullTag === "m:sSup") {
      const base = ommlToText(extractChildInner(inner, "m:e")).trim();
      const sup = ommlToText(extractChildInner(inner, "m:sup")).trim();
      out += sup.length > 1 ? `${base}^{${sup}}` : `${base}^${sup}`;
    } else if (fullTag === "m:sSub") {
      const base = ommlToText(extractChildInner(inner, "m:e")).trim();
      const sub = ommlToText(extractChildInner(inner, "m:sub")).trim();
      out += sub.length > 1 ? `${base}_{${sub}}` : `${base}_${sub}`;
    } else if (fullTag === "m:sSubSup") {
      const base = ommlToText(extractChildInner(inner, "m:e")).trim();
      const sub = ommlToText(extractChildInner(inner, "m:sub")).trim();
      const sup = ommlToText(extractChildInner(inner, "m:sup")).trim();
      out += `${base}_{${sub}}^{${sup}}`;
    } else if (fullTag === "m:sPre") {
      const sub = ommlToText(extractChildInner(inner, "m:sub")).trim();
      const sup = ommlToText(extractChildInner(inner, "m:sup")).trim();
      const base = ommlToText(extractChildInner(inner, "m:e")).trim();
      out += `${sup ? `^{${sup}}` : ""}${sub ? `_{${sub}}` : ""}${base}`;
    } else if (fullTag === "m:rad") {
      const deg = ommlToText(extractChildInner(inner, "m:deg")).trim();
      const base = ommlToText(extractChildInner(inner, "m:e")).trim();
      out += deg ? `root(${deg})(${base})` : `sqrt(${base})`;
    } else if (fullTag === "m:acc") {
      const accPr = extractChildInner(inner, "m:accPr");
      const chr = readOmmlPropVal(accPr, "m:chr") ?? "\u0302";
      const base = ommlToText(extractChildInner(inner, "m:e")).trim();
      out += formatOmmlAccent(base, chr);
    } else if (fullTag === "m:bar") {
      const barPr = extractChildInner(inner, "m:barPr");
      const barPos = (readOmmlPropVal(barPr, "m:pos") ?? "top").toLowerCase();
      const base = ommlToText(extractChildInner(inner, "m:e")).trim();
      if (base) {
        out += barPos === "bot" ? `\\underline{${base}}` : `\\overline{${base}}`;
      }
    } else if (fullTag === "m:limLow") {
      const base = ommlToText(extractChildInner(inner, "m:e")).trim();
      const lim = ommlToText(extractChildInner(inner, "m:lim")).trim();
      out += lim ? `${base}_{${lim}}` : base;
    } else if (fullTag === "m:limUpp") {
      const base = ommlToText(extractChildInner(inner, "m:e")).trim();
      const lim = ommlToText(extractChildInner(inner, "m:lim")).trim();
      out += lim ? `${base}^{${lim}}` : base;
    } else if (fullTag === "m:func") {
      const fName = ommlToText(extractChildInner(inner, "m:fName")).trim();
      const arg = ommlToText(extractChildInner(inner, "m:e")).trim();
      if (!arg) out += fName;
      else if (arg.startsWith("(") || arg.startsWith("[")) out += `${fName}${arg}`;
      else out += `${fName}(${arg})`;
    } else if (fullTag === "m:eqArr") {
      const eqs = extractDirectChildren(inner, "m:e")
        .map((e) => ommlToText(e).trim())
        .filter(Boolean);
      out += eqs.join("; ");
    } else if (fullTag === "m:d") {
      const dPr = extractChildInner(inner, "m:dPr");
      const beg = readOmmlPropVal(dPr, "m:begChr") ?? "(";
      const end = readOmmlPropVal(dPr, "m:endChr") ?? ")";
      const sep = readOmmlPropVal(dPr, "m:sepChr") ?? "|";
      const elems = extractDirectChildren(inner, "m:e");
      let body;
      if (elems.length > 0) {
        body = elems.map((e) => ommlToText(e).trim()).join(sep);
      } else {
        const bodyWithoutPr = stripTopLevelTag(inner, "m:dPr");
        body = ommlToText(bodyWithoutPr);
      }
      out += `${beg}${body}${end}`;
    } else if (fullTag === "m:m") {
      const rows = extractDirectChildren(inner, "m:mr")
        .map((mr) =>
          extractDirectChildren(mr, "m:e")
            .map((cell) => ommlToText(cell).trim())
            .join(", "),
        )
        .filter(Boolean);
      out += rows.join("; ");
    } else if (fullTag === "m:groupChr") {
      const groupPr = extractChildInner(inner, "m:groupChrPr");
      const chr = readOmmlPropVal(groupPr, "m:chr") ?? "\u23df";
      const rawPos = readOmmlPropVal(groupPr, "m:pos");
      const isOverbarChr = chr === "\u0304" || chr === "\u0305" || chr === "\u00af" || chr === "¯" || chr === "\u203e";
      const gPos = (rawPos ?? (isOverbarChr ? "top" : "bot")).toLowerCase();
      const base = ommlToText(extractChildInner(inner, "m:e")).trim();
      if (base) {
        if (chr === "→" || chr === "\u2192" || chr === "\u20d7" || chr === "\u20d1") {
          out += `\\vec{${base}}`;
        } else if (chr === "←" || chr === "\u2190" || chr === "\u20d6") {
          out += `\\overleftarrow{${base}}`;
        } else if (chr === "↔" || chr === "\u2194" || chr === "\u20e1") {
          out += `\\overleftrightarrow{${base}}`;
        } else if (isOverbarChr || chr === "_" || chr === "\u2500" || chr === "-" || chr === "—") {
          out += gPos === "bot" ? `\\underline{${base}}` : `\\overline{${base}}`;
        } else {
          out += base;
        }
      }
    } else if (fullTag === "m:nary") {
      const naryPr = extractChildInner(inner, "m:naryPr");
      const chr = readOmmlPropVal(naryPr, "m:chr") ?? "∫";
      const sub = ommlToText(extractChildInner(inner, "m:sub")).trim();
      const sup = ommlToText(extractChildInner(inner, "m:sup")).trim();
      const body = ommlToText(extractChildInner(inner, "m:e")).trim();
      out += `${chr}${sub ? `_{${sub}}` : ""}${sup ? `^{${sup}}` : ""}(${body})`;
    } else if (SKIP_OMML_PR_TAGS.has(fullTag) || fullTag.endsWith("Pr")) {
      // Bỏ qua metadata định dạng OMML (*Pr)
    } else {
      // Các container khác (m:e, m:r, m:box, m:borderBox, m:oMath, m:oMathPara, v.v.)
      out += ommlToText(inner);
    }

    pos = afterClose;
  }
  return out;
}

/**
 * Đọc file word/_rels/document.xml.rels để map rId -> Target (vd: "embeddings/oleObject1.bin", "media/image1.png").
 */
async function loadDocxRels(zip) {
  const relsFile = zip.file("word/_rels/document.xml.rels");
  const map = new Map();
  if (!relsFile) return map;
  const relsXml = await relsFile.async("string");
  const re = /<Relationship\b[^>]*>/g;
  let m;
  while ((m = re.exec(relsXml)) !== null) {
    const tag = m[0];
    const idM = tag.match(/\bId="([^"]+)"/);
    const tgtM = tag.match(/\bTarget="([^"]+)"/);
    if (idM && tgtM) {
      let target = tgtM[1].replace(/^\/+/, "").replace(/^(\.\.\/)+/, "");
      if (!target.startsWith("word/")) target = `word/${target}`;
      map.set(idM[1], target);
    }
  }
  return map;
}

/**
 * Loại bỏ các khối thẻ cấp ngoài cùng theo tên thẻ (an toàn với thẻ lồng nhau).
 */
function stripTopLevelTag(xml, tagName) {
  let out = "";
  let pos = 0;
  const openRe = new RegExp(`<${tagName}(?:\\s[^>]*)?(\\/?)>`, "g");
  const closeLen = tagName.length + 3;
  while (pos < xml.length) {
    openRe.lastIndex = pos;
    const m = openRe.exec(xml);
    if (!m) {
      out += xml.slice(pos);
      break;
    }
    out += xml.slice(pos, m.index);
    const afterOpen = m.index + m[0].length;
    if (m[1] === "/") {
      pos = afterOpen;
      continue;
    }
    const closeIdx = findClosingTag(xml, tagName, afterOpen);
    if (closeIdx === -1) {
      pos = afterOpen;
      continue;
    }
    pos = closeIdx + closeLen;
  }
  return out;
}

/**
 * Trích xuất đệ quy tất cả đoạn <w:p> bên trong các khối <w:txbxContent> (TextBox trong drawing/pict).
 */
async function extractTextBoxText(containerXml, ctx, depth = 0) {
  if (depth > 8 || !containerXml || !containerXml.includes("<w:txbxContent")) return "";
  const allLines = [];
  let scanPos = 0;
  const openRe = /<w:txbxContent(?:\s[^>]*)?(\/?)>/g;
  const closeLen = "</w:txbxContent>".length;
  while (scanPos < containerXml.length) {
    openRe.lastIndex = scanPos;
    const m = openRe.exec(containerXml);
    if (!m) break;
    const afterOpen = m.index + m[0].length;
    if (m[1] === "/") {
      scanPos = afterOpen;
      continue;
    }
    const closeIdx = findClosingTag(containerXml, "w:txbxContent", afterOpen);
    if (closeIdx === -1) {
      scanPos = afterOpen;
      continue;
    }
    const inner = containerXml.slice(afterOpen, closeIdx);
    const pLines = await extractParagraphs(inner, ctx, depth + 1);
    allLines.push(...pLines);
    scanPos = closeIdx + closeLen;
  }
  return allLines.join("\n").trim();
}

/**
 * Đọc lần lượt các đoạn <w:p> cấp ngoài cùng trong một khối XML.
 */
async function extractParagraphs(xmlFragment, ctx, depth = 0) {
  if (depth > 8 || !xmlFragment) return [];
  const lines = [];
  let scanPos = 0;
  const openPRe = /<w:p(?:\s[^>]*)?(\/?)>/g;
  while (scanPos < xmlFragment.length) {
    openPRe.lastIndex = scanPos;
    const pm = openPRe.exec(xmlFragment);
    if (!pm) break;
    const afterOpen = pm.index + pm[0].length;
    if (pm[1] === "/") {
      scanPos = afterOpen;
      continue;
    }
    const closeIdx = findClosingTag(xmlFragment, "w:p", afterOpen);
    if (closeIdx === -1) {
      scanPos = afterOpen;
      continue;
    }
    const line = await extractParagraphText(xmlFragment.slice(afterOpen, closeIdx), ctx, depth);
    if (line) lines.push(line);
    scanPos = closeIdx + 6;
  }
  return lines;
}

/**
 * Đọc một đoạn <w:p> theo đúng thứ tự xuất hiện của <w:t>, <w:tab>, <w:br>, <m:oMath>, <w:object>, <w:pict> và <w:drawing>.
 */
async function extractParagraphText(pXml, ctx, depth = 0) {
  let out = "";
  let pos = 0;
  const tokenRe = /<(w:t(?=[>\s/])|w:tab(?=[>\s/])|w:br(?=[>\s/])|m:oMath(?:Para)?(?=[>\s/])|w:object(?=[>\s/])|w:pict(?=[>\s/])|w:drawing(?=[>\s/]))/g;

  while (pos < pXml.length) {
    tokenRe.lastIndex = pos;
    const tok = tokenRe.exec(pXml);
    if (!tok) break;
    const idx = tok.index;
    const kind = tok[1];

    if (kind === "w:t") {
      const m = pXml.slice(idx).match(/^<w:t(?:\s[^>]*)?(\/?)>(?:([\s\S]*?)<\/w:t>)?/);
      if (m && m[1] === "/") {
        pos = idx + m[0].length;
      } else if (m && m[2] != null) {
        out += decodeXml(m[2]);
        pos = idx + m[0].length;
      } else {
        pos = idx + 4;
      }
    } else if (kind === "w:tab") {
      const m = pXml.slice(idx).match(/^<w:tab(?:\s[^>]*)?(?:\/>|><\/w:tab>)/);
      if (m) {
        out += "\t";
        pos = idx + m[0].length;
      } else {
        pos = idx + 6;
      }
    } else if (kind === "w:br") {
      const m = pXml.slice(idx).match(/^<w:br(?:\s[^>]*)?(?:\/>|><\/w:br>)/);
      if (m) {
        out += "\n";
        pos = idx + m[0].length;
      } else {
        pos = idx + 5;
      }
    } else if (kind === "m:oMath" || kind === "m:oMathPara") {
      const tagMatch = pXml.slice(idx).match(/^<(m:oMath(?:Para)?)(?:\s[^>]*)?(\/?)>/);
      if (!tagMatch) {
        pos = idx + kind.length + 1;
        continue;
      }
      const afterOpen = idx + tagMatch[0].length;
      if (tagMatch[2] === "/") {
        pos = afterOpen;
        continue;
      }
      const tag = tagMatch[1];
      const closeIdx = findClosingTag(pXml, tag, afterOpen);
      if (closeIdx === -1) {
        pos = afterOpen;
        continue;
      }
      const mathText = ommlToText(pXml.slice(afterOpen, closeIdx)).trim();
      if (mathText) {
        if (out && !/[\s(\[{]$/.test(out)) out += " ";
        out += mathText + " ";
        ctx.stats.ommlCount++;
      }
      pos = closeIdx + tag.length + 3;
    } else if (kind === "w:object" || kind === "w:pict") {
      const openM = pXml.slice(idx).match(/^<(w:(?:object|pict))(?:\s[^>]*)?(\/?)>/);
      if (!openM) {
        pos = idx + kind.length + 1;
        continue;
      }
      const afterOpen = idx + openM[0].length;
      if (openM[2] === "/") {
        pos = afterOpen;
        continue;
      }
      const tag = openM[1];
      const closeIdx = findClosingTag(pXml, tag, afterOpen);
      if (closeIdx === -1) {
        pos = afterOpen;
        continue;
      }
      const objInner = pXml.slice(afterOpen, closeIdx);
      const oleM = objInner.match(/<o:OLEObject\b[^>]*\br:id="([^"]+)"/);
      let formula = "";
      if (oleM && ctx.rels.has(oleM[1])) {
        const target = ctx.rels.get(oleM[1]);
        const binFile = ctx.zip.file(target);
        if (binFile) {
          const binBuf = await binFile.async("nodebuffer");
          formula = extractMathTypeFromOle(binBuf);
          if (formula) ctx.stats.mathtypeDecoded++;
        }
      }
      const tbText = tag === "w:pict" ? await extractTextBoxText(objInner, ctx, depth) : "";
      if (formula) {
        if (out && !/[\s(\[{]$/.test(out)) out += " ";
        out += formula + " ";
      }
      if (tbText) {
        if (out && !/[\s(\[{]$/.test(out)) out += tbText.includes("\n") ? "\n" : " ";
        out += tbText + (tbText.includes("\n") ? "\n" : " ");
      }
      if (!formula && !tbText) {
        ctx.stats.unresolvedObjects++;
      }
      pos = closeIdx + tag.length + 3;
    } else if (kind === "w:drawing") {
      const openM = pXml.slice(idx).match(/^<w:drawing(?:\s[^>]*)?(\/?)>/);
      if (!openM) {
        pos = idx + 10;
        continue;
      }
      const afterOpen = idx + openM[0].length;
      if (openM[2] === "/") {
        pos = afterOpen;
        continue;
      }
      const closeIdx = findClosingTag(pXml, "w:drawing", afterOpen);
      if (closeIdx === -1) {
        pos = afterOpen;
        continue;
      }
      const drawInner = pXml.slice(afterOpen, closeIdx);
      const tbText = await extractTextBoxText(drawInner, ctx, depth);
      const drawWithoutTxbx = drawInner.includes("<w:txbxContent")
        ? stripTopLevelTag(drawInner, "w:txbxContent")
        : drawInner;
      const blipM = drawWithoutTxbx.match(/<a:blip\b[^>]*\br:embed="([^"]+)"/);
      let imgLabel = "";
      if (blipM && ctx.rels.has(blipM[1])) {
        const target = ctx.rels.get(blipM[1]);
        const fileName = target.split("/").pop() || "hinh";
        if (ctx.visionFn && /\.(png|jpe?g|webp)$/i.test(target)) {
          const imgFile = ctx.zip.file(target);
          if (imgFile) {
            const imgBuf = await imgFile.async("nodebuffer");
            const desc = await ctx.visionFn(imgBuf, target).catch(() => "");
            imgLabel = desc ? `[Hình ảnh: ${desc}]` : `[Hình ảnh đính kèm: ${fileName}]`;
          }
        } else {
          imgLabel = `[Hình ảnh đính kèm: ${fileName}]`;
        }
        ctx.stats.images++;
      }
      if (tbText) {
        if (out && !/[\s(\[{]$/.test(out)) out += tbText.includes("\n") ? "\n" : " ";
        out += tbText + (tbText.includes("\n") ? "\n" : " ");
      }
      if (imgLabel) {
        if (out && !/[\s(\[{]$/.test(out)) out += " ";
        out += imgLabel + " ";
      }
      pos = closeIdx + "</w:drawing>".length;
    }
  }
  return out.replace(/[ \t]+/g, " ").trim();
}

/**
 * Kiểm tra nếu DOCX có chứa công thức <m:oMath>, MathType <w:object>, hoặc <w:drawing>
 * thì trích xuất toàn bộ văn bản kèm công thức.
 * Trả về null nếu là văn bản thuần (để caller dùng mammoth như bình thường).
 */
export async function extractDocxWithOmml(buffer, { visionFn = null } = {}) {
  const zip = await JSZip.loadAsync(buffer);
  const docFile = zip.file("word/document.xml");
  if (!docFile) return null;
  const xml = await docFile.async("string");
  const hasOmml = xml.includes("<m:oMath");
  const hasOle = xml.includes("<w:object") || xml.includes("<o:OLEObject") || xml.includes("<w:pict");
  const hasDrawing = xml.includes("<w:drawing");
  if (!hasOmml && !hasOle && !hasDrawing) return null;

  const rels = await loadDocxRels(zip);
  const ctx = {
    zip,
    rels,
    visionFn,
    stats: { ommlCount: 0, mathtypeDecoded: 0, unresolvedObjects: 0, images: 0 },
  };

  // Loại bỏ <mc:Fallback> bên trong <mc:AlternateContent> để không đếm trùng ảnh/công thức với <mc:Choice>
  const cleanXml = xml.replace(/<mc:Fallback\b[\s\S]*?<\/mc:Fallback>/g, "");
  const lines = await extractParagraphs(cleanXml, ctx, 0);
  const text = lines.join("\n").trim();
  return { text, stats: ctx.stats };
}

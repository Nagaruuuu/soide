/**
 * Pure Math & Physics segmentation and LaTeX normalization helpers for KaTeX.
 *
 * Designed for Vietnamese Math, Physics, and Chemistry exams (explicit LaTeX
 * delimiters as well as OMML / MathType / plain-text formulas without `$`),
 * with strict false-positive guards for Vietnamese prose, dates, currency,
 * URLs, filenames, choice labels, and snake_case identifiers.
 */

export const KATEX_MACROS = {
  "\\overparen": "\\overset{\\frown}{#1}",
  "\\wideparen": "\\overset{\\frown}{#1}",
  "\\arc": "\\overset{\\frown}{#1}",
  "\\degree": "^\\circ",
};

const TWO_ARG_LATEX = new Set([
  "frac", "dfrac", "tfrac", "binom", "overset", "underset", "stackrel",
]);

const OPT_BRACKET_LATEX = new Set([
  "sqrt", "root", "xrightarrow", "xleftarrow",
]);

const ONE_ARG_LATEX = new Set([
  "vec", "overrightarrow", "overleftarrow", "overleftrightarrow",
  "overline", "underline", "bar", "hat", "widehat", "tilde", "widetilde",
  "dot", "ddot", "overparen", "wideparen", "arc",
  "text", "mathrm", "mathbf", "mathit", "mathbb", "mathcal", "operatorname",
]);

const PREFIX_TAKING_LATEX = new Set([
  "int", "iint", "iiint", "oint", "sum", "prod",
  "lim", "limsup", "liminf",
  "sin", "cos", "tan", "cot", "sec", "csc",
  "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh",
  "log", "ln", "lg", "exp", "det", "gcd",
  "alpha", "beta", "gamma", "delta", "epsilon", "varepsilon", "zeta", "eta",
  "theta", "vartheta", "iota", "kappa", "lambda", "mu", "nu", "xi", "pi",
  "varpi", "rho", "varrho", "sigma", "varsigma", "tau", "upsilon", "phi",
  "varphi", "chi", "psi", "omega",
  "Gamma", "Delta", "Theta", "Lambda", "Xi", "Pi", "Sigma", "Upsilon",
  "Phi", "Psi", "Omega",
]);

const LATEX_BINARY_OPS = new Set([
  "times", "div", "cdot", "pm", "mp",
  "le", "leq", "ge", "geq", "ne", "neq", "approx", "equiv", "sim", "simeq", "cong", "propto",
  "to", "rightarrow", "leftarrow", "leftrightarrow",
  "Rightarrow", "Leftarrow", "Leftrightarrow", "iff", "implies",
  "in", "notin", "subset", "subseteq", "supset", "supseteq",
  "cup", "cap", "perp", "parallel",
]);

const STANDALONE_LATEX = new Set([
  ...PREFIX_TAKING_LATEX,
  ...LATEX_BINARY_OPS,
  "infty", "emptyset", "varnothing",
  "forall", "exists", "nexists", "neg", "land", "lor",
  "angle", "measuredangle", "triangle",
  "circ", "degree", "partial", "nabla", "hbar", "ell",
  "cdots", "ldots", "dots", "quad", "qquad",
]);

const ALL_LATEX_COMMANDS = new Set([
  ...TWO_ARG_LATEX,
  ...OPT_BRACKET_LATEX,
  ...ONE_ARG_LATEX,
  ...STANDALONE_LATEX,
]);

const MATH_FUNC_NAMES = new Set([
  "sin", "cos", "tan", "cot", "sec", "csc", "log", "ln", "lg", "lim", "exp",
]);

// Common unaccented 2-3 letter Vietnamese & English words that should NOT be
// absorbed as algebraic monomials when expanding across an operator.
const PROSE_STOPWORDS = new Set([
  "cho", "khi", "hay", "sau", "nay", "xem", "sao", "van", "con", "hai", "mot",
  "nam", "noi", "qua", "roi", "ten", "the", "tim", "toi", "tra", "tri", "xin",
  "yeu", "ban", "can", "den", "nen", "cau", "bai", "lop", "muc", "so",
  "la", "va", "co", "ta", "ra", "ma", "do", "di", "vi", "em", "an", "bo",
  "ca", "da", "ga", "ha", "ho", "ke", "le", "lo", "me", "mo", "na", "no",
  "sa", "se", "te", "ti", "to", "tu", "ve", "vo", "xa", "xe",
  "and", "for", "not", "but", "are", "was", "has", "all", "one", "two", "use",
  "the", "in", "on", "at", "of", "or", "by", "is", "it", "as", "if", "be",
  "we", "he", "my", "up", "go",
]);

const LABEL_WORDS_BEFORE_NUMBER = new Set([
  "câu", "bài", "phần", "mục", "bước", "trang", "hình", "lớp", "năm", "ngày",
  "tháng", "số", "chương", "đề", "cụm", "nhóm", "phương", "án", "đáp",
]);

const BINARY_OP_LATEX = {
  "×": "\\times",
  "÷": "\\div",
  "·": "\\cdot",
  "≤": "\\le",
  "≥": "\\ge",
  "≠": "\\ne",
  "≈": "\\approx",
  "±": "\\pm",
  "∓": "\\mp",
  "→": "\\to",
  "←": "\\leftarrow",
  "↔": "\\leftrightarrow",
  "⇒": "\\Rightarrow",
  "⇐": "\\Leftarrow",
  "⇔": "\\Leftrightarrow",
  "∈": "\\in",
  "∉": "\\notin",
  "∪": "\\cup",
  "∩": "\\cap",
  "⊂": "\\subset",
  "⊆": "\\subseteq",
  "⊃": "\\supset",
  "⊇": "\\supseteq",
  "⊥": "\\perp",
  "∥": "\\parallel",
  "≡": "\\equiv",
  "∝": "\\propto",
};

const SYMBOL_LATEX = {
  "α": "\\alpha",
  "β": "\\beta",
  "γ": "\\gamma",
  "δ": "\\delta",
  "Δ": "\\Delta",
  "ε": "\\varepsilon",
  "ϵ": "\\epsilon",
  "ζ": "\\zeta",
  "η": "\\eta",
  "θ": "\\theta",
  "ϑ": "\\vartheta",
  "ι": "\\iota",
  "κ": "\\kappa",
  "λ": "\\lambda",
  "μ": "\\mu",
  "µ": "\\mu",
  "ν": "\\nu",
  "ξ": "\\xi",
  "π": "\\pi",
  "ρ": "\\rho",
  "σ": "\\sigma",
  "τ": "\\tau",
  "φ": "\\varphi",
  "ϕ": "\\phi",
  "Φ": "\\Phi",
  "χ": "\\chi",
  "ψ": "\\psi",
  "Ψ": "\\Psi",
  "ω": "\\omega",
  "Ω": "\\Omega",
  "Γ": "\\Gamma",
  "Λ": "\\Lambda",
  "Σ": "\\Sigma",
  "Π": "\\Pi",
  "∞": "\\infty",
  "∅": "\\emptyset",
  "∀": "\\forall",
  "∃": "\\exists",
  "∠": "\\angle",
  "∫": "\\int",
  "∑": "\\sum",
  "∏": "\\prod",
};

const VIET_DIACRITIC_RE = /[À-ỹ]/;
const WORD_CHAR_RE = /[A-Za-zÀ-ỹ0-9_]/;
const DIFFERENTIAL_RE = /^d[xyztsurθφ](?![A-Za-zÀ-ỹ0-9_])/;

function isEscaped(str, idx) {
  let bs = 0;
  for (let k = idx - 1; k >= 0 && str[k] === "\\"; k--) bs++;
  return bs % 2 === 1;
}

function findMatchingClose(str, openIdx, openCh, closeCh) {
  if (openIdx < 0 || openIdx >= str.length || str[openIdx] !== openCh) return -1;
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    const ch = str[i];
    if (ch === "\\" && i + 1 < str.length) {
      const next = str[i + 1];
      if (next === openCh || next === closeCh || next === "\\") {
        i++;
        continue;
      }
    }
    if (ch === openCh) {
      depth++;
    } else if (ch === closeCh) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findMatchingOpen(str, closeIdx, openCh, closeCh) {
  if (closeIdx < 0 || closeIdx >= str.length || str[closeIdx] !== closeCh) return -1;
  let depth = 0;
  for (let i = closeIdx; i >= 0; i--) {
    const ch = str[i];
    if ((ch === openCh || ch === closeCh) && isEscaped(str, i)) continue;
    if (ch === closeCh) {
      depth++;
    } else if (ch === openCh) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function skipHSpaces(str, idx) {
  while (idx < str.length && (str[idx] === " " || str[idx] === "\t")) idx++;
  return idx;
}

function skipHSpacesBack(str, idx) {
  while (idx > 0 && (str[idx - 1] === " " || str[idx - 1] === "\t")) idx--;
  return idx;
}

function replaceBalancedRoot(str) {
  let out = "";
  let i = 0;
  while (i < str.length) {
    if (
      str.startsWith("root", i) &&
      (i === 0 || !/[\\A-Za-z]/.test(str[i - 1]))
    ) {
      const p1 = skipHSpaces(str, i + 4);
      if (str[p1] === "(") {
        const c1 = findMatchingClose(str, p1, "(", ")");
        if (c1 !== -1) {
          const p2 = skipHSpaces(str, c1 + 1);
          if (str[p2] === "(") {
            const c2 = findMatchingClose(str, p2, "(", ")");
            if (c2 !== -1) {
              const idxArg = replaceBalancedRadicals(str.slice(p1 + 1, c1).trim());
              const radArg = replaceBalancedRadicals(str.slice(p2 + 1, c2).trim());
              out += `\\sqrt[${idxArg}]{${radArg}}`;
              i = c2 + 1;
              continue;
            }
          }
        }
      }
    }
    out += str[i];
    i++;
  }
  return out;
}

function replaceBalancedSqrt(str) {
  let out = "";
  let i = 0;
  while (i < str.length) {
    if (
      str.startsWith("sqrt", i) &&
      (i === 0 || !/[\\A-Za-z]/.test(str[i - 1]))
    ) {
      const p1 = skipHSpaces(str, i + 4);
      if (str[p1] === "(") {
        const c1 = findMatchingClose(str, p1, "(", ")");
        if (c1 !== -1) {
          const inner = replaceBalancedRadicals(str.slice(p1 + 1, c1).trim());
          out += `\\sqrt{${inner}}`;
          i = c1 + 1;
          continue;
        }
      }
    } else if (str[i] === "√") {
      const next = str[i + 1];
      if (next === "(") {
        const c1 = findMatchingClose(str, i + 1, "(", ")");
        if (c1 !== -1) {
          const inner = replaceBalancedRadicals(str.slice(i + 2, c1).trim());
          out += `\\sqrt{${inner}}`;
          i = c1 + 1;
          continue;
        }
      } else if (next === "{") {
        const c1 = findMatchingClose(str, i + 1, "{", "}");
        if (c1 !== -1) {
          const inner = replaceBalancedRadicals(str.slice(i + 2, c1).trim());
          out += `\\sqrt{${inner}}`;
          i = c1 + 1;
          continue;
        }
      } else {
        const m = str.slice(i + 1).match(/^(\d+|[A-Za-zα-ωΑ-Ω])/);
        if (m) {
          out += `\\sqrt{${m[1]}}`;
          i += 1 + m[1].length;
          continue;
        }
      }
    }
    out += str[i];
    i++;
  }
  return out;
}

function replaceBalancedRadicals(str) {
  return replaceBalancedSqrt(replaceBalancedRoot(str));
}

/**
 * Normalize OMML / MathType / Unicode math tokens into clean KaTeX LaTeX,
 * while preserving already-valid LaTeX commands untouched.
 */
export function normalizeToLatex(expr) {
  if (expr == null) return "";
  let s = String(expr).trim();
  if (!s) return "";

  // 1. Balanced radicals: root(n)(x), sqrt(x), √(...)
  s = replaceBalancedRadicals(s);

  // 2. Scientific notation multiplication dot before 10^ (e.g. 1,6.10^{-19}, 3.10^8)
  s = s.replace(/(\d+(?:[.,]\d+)?)\s*\.\s*(10\s*\^)/g, "$1 \\cdot $2");

  // 3. Vietnamese decimal comma inside numbers (1,6 -> 1{,}6; idempotent; skips lists like 1,2,3)
  s = s.replace(/(^|[^\d,])(\d+),(\d+)(?![\d,])/g, "$1$2{,}$3");

  // 4. Nuclear reaction coefficient before pre-script (3^1_0n -> 3{}^1_0n)
  s = s.replace(
    /(^|[^\w^_])(\d+)(\^(?:\{[^}]+\}|[+-]?\d+)_(?:\{[^}]+\}|[+-]?\d+)(?:[A-Z][a-z]?|[npeαγβ]))/g,
    "$1$2{}$3"
  );

  // 5. Unbraced signed or multi-digit exponents & subscripts (10^-6 -> 10^{-6}, keeps 10^8)
  s = s.replace(/\^([+-]\d+|\d{2,})(?![0-9{])/g, "^{$1}");
  s = s.replace(/_([+-]\d+|\d{2,})(?![0-9{])/g, "_{$1}");

  // 6. Plain lim_ -> \lim_ (do not double-escape \lim_)
  s = s.replace(/(^|[^\\a-zA-Z])lim_/g, "$1\\lim_");

  // 7. Degree sign and Unicode minus
  s = s.replace(/\^?°/g, "^\\circ");
  s = s.replace(/−/g, "-");

  // 8. Single-pass replacement for Unicode operators, relations, Greek letters & n-ary symbols
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (Object.prototype.hasOwnProperty.call(BINARY_OP_LATEX, ch)) {
      const cmd = BINARY_OP_LATEX[ch];
      const prevOut = out.length > 0 ? out[out.length - 1] : "";
      const nextIn = i + 1 < s.length ? s[i + 1] : "";
      if (prevOut && !/[\s([{^_]/.test(prevOut)) out += " ";
      out += cmd;
      if (nextIn && !/[\s)\]}^_,;]/.test(nextIn)) out += " ";
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(SYMBOL_LATEX, ch)) {
      const cmd = SYMBOL_LATEX[ch];
      const nextIn = i + 1 < s.length ? s[i + 1] : "";
      out += cmd;
      if (nextIn && /[a-zA-Z]/.test(nextIn)) out += " ";
      continue;
    }
    out += ch;
  }

  return out;
}

// ---------------------------------------------------------------------------
// Pass 2 helpers: Shield non-math spans, find strong anchors, expand & merge
// ---------------------------------------------------------------------------

function computeShieldedRanges(text) {
  const ranges = [];
  const patterns = [
    // URLs
    /https?:\/\/[^\s<>()]+|www\.[^\s<>()]+/gi,
    // Windows file paths (e.g. C:\Users\alpha)
    /\b[A-Za-z]:\\[^\s<>()]+/g,
    // Emails
    /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g,
    // Filenames with extensions (e.g. de_thi_10.docx, huong_dan.pdf)
    /\b[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.(?:docx?|xlsx?|pptx?|pdf|png|jpe?g|gif|svg|webp|txt|csv|json|xml|html?|css|jsx?|tsx?|mjs|py|zip|rar)\b/gi,
    // Multi-underscore snake_case identifiers (dap_an_sai, ai_wrong_key)
    /\b[a-z0-9]+(?:_[a-z0-9]+){2,}\b/g,
    // 2+ lowercase letter prefix snake_case (question_id, max_value, log_file)
    /\b[a-z]{2,}_[a-z0-9_]+\b/g,
  ];

  for (const re of patterns) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const val = m[0];
      // Do not shield LaTeX commands with subscripts (e.g. \int_0^1, \sum_i, \lim_n)
      if (m.index > 0 && text[m.index - 1] === "\\") continue;
      // Do not shield genuine math log_2 / log_a / lim_n
      if (/^(?:log|lim)_(?:\d+|[a-zA-Z])$/.test(val)) continue;
      ranges.push([m.index, m.index + val.length]);
    }
  }

  if (ranges.length <= 1) return ranges;
  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [ranges[0]];
  for (let i = 1; i < ranges.length; i++) {
    const prev = merged[merged.length - 1];
    if (ranges[i][0] <= prev[1]) {
      if (ranges[i][1] > prev[1]) prev[1] = ranges[i][1];
    } else {
      merged.push(ranges[i]);
    }
  }
  return merged;
}

function isInsideShielded(idx, shielded) {
  for (let k = 0; k < shielded.length; k++) {
    if (idx < shielded[k][0]) return false;
    if (idx < shielded[k][1]) return true;
  }
  return false;
}

function overlapsShielded(start, end, shielded) {
  for (let k = 0; k < shielded.length; k++) {
    if (shielded[k][0] >= end) return false;
    if (shielded[k][1] > start) return true;
  }
  return false;
}

function readScriptUnit(str, idx) {
  if (idx >= str.length) return -1;
  const ch = str[idx];
  if (ch !== "^" && ch !== "_") return -1;
  const next = str[idx + 1];
  if (!next) return -1;
  if (next === "{") {
    const close = findMatchingClose(str, idx + 1, "{", "}");
    return close !== -1 ? close + 1 : -1;
  }
  if (next === "\\") {
    const m = str.slice(idx + 2).match(/^[A-Za-z]+/);
    if (m && ALL_LATEX_COMMANDS.has(m[0])) {
      return idx + 2 + m[0].length;
    }
    return -1;
  }
  const numMatch = str.slice(idx + 1).match(/^[+-]?\d+/);
  if (numMatch) {
    return idx + 1 + numMatch[0].length;
  }
  if (ch === "_") {
    // Allow 2 uppercase letters (U_AB) or single letter not continuing into lowercase prose
    const up2 = str.slice(idx + 1).match(/^[A-Z]{2}(?![A-Za-zÀ-ỹ_])/);
    if (up2) return idx + 3;
    const single = str.slice(idx + 1).match(/^[A-Za-zα-ωΑ-Ω](?![A-Za-zÀ-ỹ_])/);
    if (single) return idx + 2;
    return -1;
  }
  // Superscript single letter or Greek
  const singleSup = str.slice(idx + 1).match(/^[A-Za-zα-ωΑ-Ω](?![A-Za-zÀ-ỹ])/);
  if (singleSup) return idx + 2;
  return -1;
}

function readAttachedScripts(str, idx) {
  let pos = idx;
  let seenSup = false;
  let seenSub = false;
  for (let step = 0; step < 2 && pos < str.length; step++) {
    const ch = str[pos];
    if (ch === "^" && !seenSup) {
      const nextPos = readScriptUnit(str, pos);
      if (nextPos === -1) break;
      pos = nextPos;
      seenSup = true;
    } else if (ch === "_" && !seenSub) {
      const nextPos = readScriptUnit(str, pos);
      if (nextPos === -1) break;
      pos = nextPos;
      seenSub = true;
    } else {
      break;
    }
  }
  return pos;
}

function looksMathInsideParens(inner) {
  const trimmed = inner.trim();
  if (!trimmed || trimmed.length > 80) return false;
  if (trimmed.includes("\n")) return false;
  // Reject prose containing multi-letter Vietnamese words outside braces
  const words = trimmed.match(/[A-Za-zÀ-ỹ]+/g) || [];
  for (const w of words) {
    if (VIET_DIACRITIC_RE.test(w)) return false;
    if (w.length >= 4 && !MATH_FUNC_NAMES.has(w) && w !== "sqrt" && w !== "root" && !ALL_LATEX_COMMANDS.has(w)) {
      return false;
    }
    if (w.length >= 2 && PROSE_STOPWORDS.has(w.toLowerCase()) && w !== w.toUpperCase()) {
      return false;
    }
  }
  return true;
}

function matchLatexCommandAt(str, i) {
  if (str[i] !== "\\") return -1;
  if (i > 0 && (str[i - 1] === ":" || isEscaped(str, i))) return -1;
  const m = str.slice(i + 1).match(/^[A-Za-z]+/);
  if (!m) return -1;
  const cmd = m[0];
  if (!ALL_LATEX_COMMANDS.has(cmd)) return -1;

  let pos = i + 1 + cmd.length;

  if (TWO_ARG_LATEX.has(cmd)) {
    const p1 = skipHSpaces(str, pos);
    if (str[p1] !== "{") return -1;
    const c1 = findMatchingClose(str, p1, "{", "}");
    if (c1 === -1) return -1;
    const p2 = skipHSpaces(str, c1 + 1);
    if (str[p2] !== "{") return -1;
    const c2 = findMatchingClose(str, p2, "{", "}");
    if (c2 === -1) return -1;
    pos = c2 + 1;
  } else if (OPT_BRACKET_LATEX.has(cmd)) {
    let p = skipHSpaces(str, pos);
    if (str[p] === "[") {
      const cb = findMatchingClose(str, p, "[", "]");
      if (cb === -1) return -1;
      p = skipHSpaces(str, cb + 1);
    }
    if (str[p] !== "{") return -1;
    const c1 = findMatchingClose(str, p, "{", "}");
    if (c1 === -1) return -1;
    pos = c1 + 1;
  } else if (ONE_ARG_LATEX.has(cmd)) {
    const p1 = skipHSpaces(str, pos);
    if (str[p1] !== "{") return -1;
    const c1 = findMatchingClose(str, p1, "{", "}");
    if (c1 === -1) return -1;
    pos = c1 + 1;
  }

  pos = readAttachedScripts(str, pos);
  return pos;
}

function matchAnchorAt(str, i, shielded) {
  if (isInsideShielded(i, shielded)) return -1;
  const ch = str[i];

  // 1. Explicit LaTeX command outside $
  if (ch === "\\") {
    const end = matchLatexCommandAt(str, i);
    if (end !== -1 && !overlapsShielded(i, end, shielded)) return end;
  }

  // 2. Nuclear physics pre-script: ^{235}_{92}U, ^4_2He, 3^1_0n, _{92}^{235}U
  if ((ch === "^" || ch === "_" || (ch >= "0" && ch <= "9")) && (i === 0 || !WORD_CHAR_RE.test(str[i - 1]))) {
    const nucRe =
      /^(?:\d+)?(?:\^(?:\{[^}]+\}|[+-]?\d+)_(?:\{[^}]+\}|[+-]?\d+)|_(?:\{[^}]+\}|[+-]?\d+)\^(?:\{[^}]+\}|[+-]?\d+))(?:\\(?:text|mathrm)\{[A-Za-z]+\}|[A-Z][a-z]?|[npeαγβ])(?![A-Za-zÀ-ỹ0-9_])/;
    const nm = str.slice(i).match(nucRe);
    if (nm && !overlapsShielded(i, i + nm[0].length, shielded)) {
      return i + nm[0].length;
    }
  }

  // 3. Scientific notation: 1,6.10^{-19}, 3.10^8, 6,625×10^{-34}, 10^{-6}, 10^-6
  if (ch >= "0" && ch <= "9" && (i === 0 || !/[A-Za-zÀ-ỹ0-9_.]/.test(str[i - 1]))) {
    const sciRe = /^(?:\d+(?:[.,]\d+)?\s*(?:[×·*]|\.)\s*)?10\^(?:\{[^}]+\}|[+-]?\d+)(?![0-9])/;
    const sm = str.slice(i).match(sciRe);
    if (sm && !overlapsShielded(i, i + sm[0].length, shielded)) {
      return i + sm[0].length;
    }
  }

  // 4. OMML / MathType radicals & n-ary
  if (ch === "r" && str.startsWith("root", i) && (i === 0 || !/[\\A-Za-zÀ-ỹ0-9_]/.test(str[i - 1]))) {
    const p1 = skipHSpaces(str, i + 4);
    if (str[p1] === "(") {
      const c1 = findMatchingClose(str, p1, "(", ")");
      if (c1 !== -1) {
        const p2 = skipHSpaces(str, c1 + 1);
        if (str[p2] === "(") {
          const c2 = findMatchingClose(str, p2, "(", ")");
          if (c2 !== -1 && !overlapsShielded(i, c2 + 1, shielded)) return c2 + 1;
        }
      }
    }
  }

  if (ch === "s" && str.startsWith("sqrt", i) && (i === 0 || !/[\\A-Za-zÀ-ỹ0-9_]/.test(str[i - 1]))) {
    const p1 = skipHSpaces(str, i + 4);
    if (str[p1] === "(") {
      const c1 = findMatchingClose(str, p1, "(", ")");
      if (c1 !== -1 && !overlapsShielded(i, c1 + 1, shielded)) return c1 + 1;
    }
  }

  if (ch === "√") {
    const next = str[i + 1];
    if (next === "(") {
      const c1 = findMatchingClose(str, i + 1, "(", ")");
      if (c1 !== -1) return c1 + 1;
    } else if (next === "{") {
      const c1 = findMatchingClose(str, i + 1, "{", "}");
      if (c1 !== -1) return c1 + 1;
    } else {
      const rm = str.slice(i + 1).match(/^(\d+|[A-Za-zα-ωΑ-Ω])/);
      if (rm) return i + 1 + rm[1].length;
    }
  }

  if (ch === "∫" || ch === "∑" || ch === "∏") {
    let pos = readAttachedScripts(str, i + 1);
    const p1 = skipHSpaces(str, pos);
    if (str[p1] === "(") {
      const c1 = findMatchingClose(str, p1, "(", ")");
      if (c1 !== -1 && looksMathInsideParens(str.slice(p1 + 1, c1))) {
        pos = c1 + 1;
      }
    }
    if (!overlapsShielded(i, pos, shielded)) return pos;
  }

  if (ch === "l" && str.startsWith("lim_", i) && (i === 0 || !/[\\A-Za-zÀ-ỹ0-9_]/.test(str[i - 1]))) {
    const nextPos = readScriptUnit(str, i + 3);
    if (nextPos !== -1 && !overlapsShielded(i, nextPos, shielded)) return nextPos;
  }

  // 5. Parenthesized expression with exponent/subscript: (a+b)^2, (x-1)^{n+1}
  if (ch === "(") {
    const close = findMatchingClose(str, i, "(", ")");
    if (close !== -1 && (str[close + 1] === "^" || str[close + 1] === "_")) {
      if (looksMathInsideParens(str.slice(i + 1, close))) {
        const end = readAttachedScripts(str, close + 1);
        if (end > close + 1 && !overlapsShielded(i, end, shielded)) return end;
      }
    }
  }

  // 6. Inline algebraic/symbolic token with ^ or _ (supports optional numeric coeff like 3x^2, 0,5at^2, 2v_0)
  if (i === 0 || !/[A-Za-zÀ-ỹ0-9_\\]/.test(str[i - 1])) {
    const baseMatch = str
      .slice(i)
      .match(/^(?:(\d+(?:[.,]\d+)?)?(sin|cos|tan|cot|log|ln|[A-Za-zα-ωΑ-Ω]{1,3})|(\d+))(?=[_^])/);
    if (baseMatch) {
      const fullBase = baseMatch[0];
      const letterBase = baseMatch[2] || "";
      const isPureNumBase = Boolean(baseMatch[3]);
      const opIdx = i + fullBase.length;
      const opCh = str[opIdx];

      if (opCh === "^") {
        const end = readAttachedScripts(str, opIdx);
        if (end > opIdx && !overlapsShielded(i, end, shielded)) return end;
      } else if (opCh === "_" && !isPureNumBase) {
        const isBraced = str[opIdx + 1] === "{";
        const isSingleLetterOrLog = letterBase.length === 1 || letterBase === "log";
        if (isBraced || isSingleLetterOrLog) {
          const end = readAttachedScripts(str, opIdx);
          if (end > opIdx && str[end] !== "_" && !overlapsShielded(i, end, shielded)) {
            return end;
          }
        }
      }
    }
  }

  return -1;
}

function matchBinaryOpForward(str, idx) {
  const p = skipHSpaces(str, idx);
  if (p >= str.length || str[p] === "\n" || str[p] === "\r") return -1;
  if (str[p] === "\\") {
    const lm = str.slice(p + 1).match(/^([A-Za-z]+)(?![A-Za-z])/);
    if (lm && LATEX_BINARY_OPS.has(lm[1])) return p + 1 + lm[1].length;
  }
  const two = str.slice(p, p + 3);
  if (two === "<=>") return p + 3;
  const d2 = str.slice(p, p + 2);
  if (d2 === "<=" || d2 === ">=" || d2 === "!=" || d2 === "->" || d2 === "=>") return p + 2;
  const ch = str[p];
  if (
    ch === "=" || ch === "+" || ch === "-" || ch === "−" ||
    ch === "*" || ch === "/" || ch === "<" || ch === ">" ||
    Object.prototype.hasOwnProperty.call(BINARY_OP_LATEX, ch)
  ) {
    return p + 1;
  }
  return -1;
}

function matchBinaryOpBackward(str, endIdx) {
  const p = skipHSpacesBack(str, endIdx);
  if (p <= 0) return -1;
  const lm = str.slice(0, p).match(/\\([A-Za-z]+)$/);
  if (lm && LATEX_BINARY_OPS.has(lm[1])) {
    const cmdStart = p - lm[0].length;
    if (!isEscaped(str, cmdStart)) return cmdStart;
  }
  if (p >= 3 && str.slice(p - 3, p) === "<=>") return p - 3;
  if (p >= 2) {
    const d2 = str.slice(p - 2, p);
    if (d2 === "<=" || d2 === ">=" || d2 === "!=" || d2 === "->" || d2 === "=>") return p - 2;
  }
  const ch = str[p - 1];
  if (
    ch === "=" || ch === "+" || ch === "-" || ch === "−" ||
    ch === "*" || ch === "/" || ch === "<" || ch === ">" ||
    Object.prototype.hasOwnProperty.call(BINARY_OP_LATEX, ch)
  ) {
    return p - 1;
  }
  return -1;
}

function isPrecededByLabelWord(str, termStart) {
  const before = skipHSpacesBack(str, termStart);
  if (before === termStart) return false; // no space before term
  const m = str.slice(0, before).match(/([A-Za-zÀ-ỹ]+)$/);
  if (!m) return false;
  return LABEL_WORDS_BEFORE_NUMBER.has(m[1].toLowerCase());
}

function isValidShortMathIdent(token) {
  if (!token) return false;
  if (VIET_DIACRITIC_RE.test(token)) return false;
  if (token.length === 1) return /[A-Za-zα-ωΑ-Ω]/.test(token);
  if (MATH_FUNC_NAMES.has(token)) return true;
  if (/^[A-Z]{2,3}$/.test(token)) return true;
  if (token.length <= 3 && /^[A-Za-zα-ωΑ-Ω]+$/.test(token)) {
    return !PROSE_STOPWORDS.has(token.toLowerCase());
  }
  return false;
}

function readMathTermForward(str, idx, shielded) {
  let pos = skipHSpaces(str, idx);
  if (pos >= str.length || str[pos] === "\n" || str[pos] === "\r") return -1;
  if (isInsideShielded(pos, shielded)) return -1;

  // Optional unary sign
  if (str[pos] === "-" || str[pos] === "+" || str[pos] === "±" || str[pos] === "−") {
    pos = skipHSpaces(str, pos + 1);
    if (pos >= str.length || str[pos] === "\n") return -1;
  }

  // First try any strong anchor
  const anchorEnd = matchAnchorAt(str, pos, shielded);
  if (anchorEnd !== -1) return anchorEnd;

  // Parenthesized / absolute value math group
  if (str[pos] === "(") {
    const close = findMatchingClose(str, pos, "(", ")");
    if (close !== -1 && looksMathInsideParens(str.slice(pos + 1, close))) {
      const end = readAttachedScripts(str, close + 1);
      if (!overlapsShielded(pos, end, shielded)) return end;
    }
    return -1;
  }

  if (str[pos] === "|") {
    const close = str.indexOf("|", pos + 1);
    if (close !== -1 && looksMathInsideParens(str.slice(pos + 1, close))) {
      const end = readAttachedScripts(str, close + 1);
      if (!overlapsShielded(pos, end, shielded)) return end;
    }
    return -1;
  }

  // Number (with optional decimal and optional tight variable suffix like 5x, 2as, 2ab, 2π, 60°)
  const numMatch = str
    .slice(pos)
    .match(/^\d+(?:[.,]\d+)?(?:°|(?=[\\(])|(?:[A-Za-zα-ωΑ-Ω]{1,3})(?![A-Za-zÀ-ỹ0-9_]))?/);
  if (numMatch) {
    const cand = numMatch[0];
    // Reject if immediately followed by Vietnamese letter (e.g. "2câu")
    const afterChar = str[pos + cand.length] || "";
    if (VIET_DIACRITIC_RE.test(afterChar)) return -1;
    let end = pos + cand.length;
    // Allow glued anchor right after coefficient (e.g. 2\pi, 2sqrt(x), 3x^2)
    if (end < str.length) {
      const glued = matchAnchorAt(str, end, shielded);
      if (glued !== -1) end = glued;
    }
    if (!overlapsShielded(pos, end, shielded)) return end;
  }

  // Single-letter or function-name followed by balanced parens, e.g. f(x), sin(x), cos(ωt)
  const fnMatch = str.slice(pos).match(/^([A-Za-zα-ωΑ-Ω]{1,3}'?)\(/);
  if (fnMatch) {
    const fnName = fnMatch[1].replace(/'$/, "");
    if (fnName.length === 1 || MATH_FUNC_NAMES.has(fnName)) {
      const openIdx = pos + fnMatch[1].length;
      const close = findMatchingClose(str, openIdx, "(", ")");
      if (close !== -1 && looksMathInsideParens(str.slice(openIdx + 1, close))) {
        const end = readAttachedScripts(str, close + 1);
        if (!overlapsShielded(pos, end, shielded)) return end;
      }
    }
  }

  // Short math variable / identifier (with optional prime or glued LaTeX like m\vec{a})
  const idMatch = str.slice(pos).match(/^([A-Za-zα-ωΑ-Ω]{1,3})('?)(?![A-Za-zÀ-ỹ0-9_])/);
  if (idMatch) {
    const tok = idMatch[1];
    let end = pos + idMatch[0].length;
    // Glued anchor right after single-letter coefficient (e.g. m\vec{a})
    if (tok.length === 1 && end < str.length && str[end] === "\\") {
      const glued = matchAnchorAt(str, end, shielded);
      if (glued !== -1 && !overlapsShielded(pos, glued, shielded)) return glued;
    }
    if (isValidShortMathIdent(tok)) {
      // If math function (sin, cos, tan, log, ln) followed by space + arg, consume arg too
      if (MATH_FUNC_NAMES.has(tok) && str[end] === " ") {
        const argEnd = readMathTermForward(str, end + 1, shielded);
        if (argEnd !== -1 && !overlapsShielded(pos, argEnd, shielded)) return argEnd;
      }
      if (!overlapsShielded(pos, end, shielded)) return end;
    }
  }

  return -1;
}

function readMathTermBackward(str, endIdx, shielded) {
  const end = skipHSpacesBack(str, endIdx);
  if (end <= 0 || str[end - 1] === "\n" || str[end - 1] === "\r") return -1;
  if (isInsideShielded(end - 1, shielded)) return -1;

  // Balanced (...) optionally preceded by function name like f(x), f'(x), sin(x)
  if (str[end - 1] === ")") {
    const open = findMatchingOpen(str, end - 1, "(", ")");
    if (open !== -1 && looksMathInsideParens(str.slice(open + 1, end - 1))) {
      let start = open;
      const before = str.slice(0, open).match(/(?:^|[^A-Za-zÀ-ỹ0-9_])([A-Za-zα-ωΑ-Ω]{1,3}'?)$/);
      if (before) {
        const fn = before[1].replace(/'$/, "");
        if (fn.length === 1 || MATH_FUNC_NAMES.has(fn)) {
          start = open - before[1].length;
        }
      }
      if (!overlapsShielded(start, end, shielded)) return start;
    }
    return -1;
  }

  // Number or number+short-var (e.g. 2, 1, 2π, 5x)
  const numBack = str
    .slice(0, end)
    .match(/(?:^|[^A-Za-zÀ-ỹ0-9_])(\d+(?:[.,]\d+)?(?:°|[A-Za-zα-ωΑ-Ω]{1,2})?)$/);
  if (numBack) {
    const tok = numBack[1];
    const start = end - tok.length;
    if (/^\d+$/.test(tok) && isPrecededByLabelWord(str, start)) return -1;
    if (!overlapsShielded(start, end, shielded)) return start;
  }

  // Short math variable/identifier (e.g. v, y, y', S, T, q, c, h, AB, ω)
  const idBack = str.slice(0, end).match(/(?:^|[^A-Za-zÀ-ỹ0-9_])([A-Za-zα-ωΑ-Ω]{1,3})('?)$/);
  if (idBack) {
    const tok = idBack[1];
    const start = end - (tok.length + idBack[2].length);
    // Reject if preceded by "." like "A."? Wait: if "A." then end-1 was ".", wouldn't match here.
    // Check not preceded by a Vietnamese word glued (already guaranteed by regex)
    if (isValidShortMathIdent(tok) && !overlapsShielded(start, end, shielded)) {
      return start;
    }
  }

  return -1;
}

function endsWithPrefixTakingToken(slice) {
  // Ends with \cmd (without trailing {}), or \cmd_{...}^{...}, or lim_{...}, or ∫/∑/∏ with scripts
  if (/\\([A-Za-z]+)(?:[_^](?:\{[^}]+\}|[+-]?\d+|[A-Za-zα-ωΑ-Ω]))*$/.test(slice)) {
    const m = slice.match(/\\([A-Za-z]+)(?:[_^](?:\{[^}]+\}|[+-]?\d+|[A-Za-zα-ωΑ-Ω]))*$/);
    if (m && PREFIX_TAKING_LATEX.has(m[1])) return true;
  }
  if (/(?:^|[^A-Za-zÀ-ỹ])lim_(?:\{[^}]+\}|[^\s]+)$/.test(slice)) return true;
  if (/[∫∑∏](?:[_^](?:\{[^}]+\}|[+-]?\d+|[A-Za-zα-ωΑ-Ω]))*$/.test(slice)) return true;
  return false;
}

function hasUnclosedOpenParen(slice) {
  let depth = 0;
  for (let i = 0; i < slice.length; i++) {
    if (slice[i] === "(") depth++;
    else if (slice[i] === ")") depth--;
  }
  return depth > 0;
}

function expandSpan(str, span, shielded) {
  let { start, end } = span;
  let changed = true;

  while (changed) {
    changed = false;

    // --- LEFT EXPANSION ---
    // 1. Tight prefix: glued number/single-var before \, √, (, Greek, or variable with ^/_
    if (start > 0 && !isInsideShielded(start - 1, shielded)) {
      const leftCh = str[start - 1];
      const curCh = str[start];

      // Tight digits before \cmd, √, (, Greek, or letter (e.g. 2\pi, 3x^2, 2sqrt(x))
      if (leftCh >= "0" && leftCh <= "9" && (curCh === "\\" || curCh === "√" || curCh === "(" || /[A-Za-zα-ωΑ-Ω]/.test(curCh))) {
        const m = str.slice(0, start).match(/(?:^|[^A-Za-zÀ-ỹ0-9_])(\d+(?:[.,]\d+)?)$/);
        if (m) {
          const newStart = start - m[1].length;
          if (!overlapsShielded(newStart, start, shielded)) {
            start = newStart;
            changed = true;
            continue;
          }
        }
      }

      // Tight balanced (...) glued immediately before span (e.g. (1/2)at^2, (a+b)x^2)
      if (leftCh === ")") {
        const openIdx = findMatchingOpen(str, start - 1, "(", ")");
        if (openIdx !== -1 && looksMathInsideParens(str.slice(openIdx + 1, start - 1))) {
          if (!overlapsShielded(openIdx, start, shielded)) {
            start = openIdx;
            changed = true;
            continue;
          }
        }
      }

      // Tight single ASCII letter before \cmd (e.g. m\vec{a}) or ( (e.g. f(x)^2)
      if (/[A-Za-z]/.test(leftCh) && (curCh === "\\" || curCh === "(")) {
        if (start - 1 === 0 || !WORD_CHAR_RE.test(str[start - 2])) {
          start = start - 1;
          changed = true;
          continue;
        }
      }

      // Tight unary sign (-, +, ±, −) immediately before span when not attached to a word
      if (
        (leftCh === "-" || leftCh === "+" || leftCh === "±" || leftCh === "−") &&
        (start - 1 === 0 || /[\s([{=,:;<>]/.test(str[start - 2]))
      ) {
        // Avoid eating hyphen right after "Câu 1 -"
        if (!isPrecededByLabelWord(str, start - 1)) {
          start = start - 1;
          changed = true;
          continue;
        }
      }
    }

    // 2. Binary operator + Left math term (e.g. v = sqrt(2gh), y = x^3, S = \pi R^2)
    const opLeftIdx = matchBinaryOpBackward(str, start);
    if (opLeftIdx !== -1 && !overlapsShielded(opLeftIdx, start, shielded)) {
      const termStart = readMathTermBackward(str, opLeftIdx, shielded);
      if (termStart !== -1 && !overlapsShielded(termStart, start, shielded)) {
        start = termStart;
        changed = true;
        continue;
      }
    }

    // --- RIGHT EXPANSION ---
    // 1. Tight suffix right after span
    if (end < str.length && !isInsideShielded(end, shielded)) {
      // Tight balanced math (...) right after span (e.g. log_2(x), sin^2(x), f_1(x))
      if (str[end] === "(") {
        const close = findMatchingClose(str, end, "(", ")");
        if (close !== -1 && looksMathInsideParens(str.slice(end + 1, close))) {
          const nextEnd = readAttachedScripts(str, close + 1);
          if (!overlapsShielded(end, nextEnd, shielded)) {
            end = nextEnd;
            changed = true;
            continue;
          }
        }
      }

      // Tight differential right after span (e.g. (x^2 + 1)dx)
      const dm = str.slice(end).match(DIFFERENTIAL_RE);
      if (dm && !overlapsShielded(end, end + dm[0].length, shielded)) {
        end += dm[0].length;
        changed = true;
        continue;
      }

      // Tight single-letter variable factor glued after numeric/braced script (e.g. v_0t, 2^nx)
      if (/[a-zA-Zα-ωΑ-Ω]/.test(str[end]) && (end + 1 >= str.length || !WORD_CHAR_RE.test(str[end + 1]))) {
        const prevCh = str[end - 1];
        if ((prevCh >= "0" && prevCh <= "9") || prevCh === "}") {
          end += 1;
          changed = true;
          continue;
        }
      }

      // Tight closing paren ONLY if it closes an unclosed '(' inside our span
      if (str[end] === ")" && hasUnclosedOpenParen(str.slice(start, end))) {
        end += 1;
        changed = true;
        continue;
      }

      // Tight attached scripts (e.g. (...)^2)
      if (str[end] === "^" || str[end] === "_") {
        const nextEnd = readAttachedScripts(str, end);
        if (nextEnd > end && !overlapsShielded(end, nextEnd, shielded)) {
          end = nextEnd;
          changed = true;
          continue;
        }
      }

      // Tight degree symbol right after number
      if (str[end] === "°" && /\d$/.test(str.slice(start, end))) {
        end += 1;
        changed = true;
        continue;
      }
    }

    // 2. Space-separated differential after integral (e.g. \int_0^1 x^2 dx)
    const currentSlice = str.slice(start, end);
    if (
      (currentSlice.includes("\\int") || currentSlice.includes("∫")) &&
      end < str.length &&
      str[end] === " "
    ) {
      const dm = str.slice(end + 1).match(DIFFERENTIAL_RE);
      if (dm && !overlapsShielded(end, end + 1 + dm[0].length, shielded)) {
        end = end + 1 + dm[0].length;
        changed = true;
        continue;
      }
    }

    // 3. Space-separated argument after prefix-taking LaTeX / lim_ / n-ary token
    if (end < str.length && str[end] === " " && endsWithPrefixTakingToken(currentSlice)) {
      const argEnd = readMathTermForward(str, end + 1, shielded);
      if (argEnd !== -1 && !overlapsShielded(end, argEnd, shielded)) {
        end = argEnd;
        changed = true;
        continue;
      }
    }

    // 4. Binary operator + Right math term (e.g. x^2 - 5x + 6 = 0, AB^2 + AC^2 = BC^2)
    const opRightEnd = matchBinaryOpForward(str, end);
    if (opRightEnd !== -1 && !overlapsShielded(end, opRightEnd, shielded)) {
      const termEnd = readMathTermForward(str, opRightEnd, shielded);
      if (termEnd !== -1 && !overlapsShielded(end, termEnd, shielded)) {
        end = termEnd;
        changed = true;
        continue;
      }
    }
  }

  return { start, end };
}

function segmentImplicitMath(chunk) {
  if (!chunk) return [];
  const shielded = computeShieldedRanges(chunk);

  // Step 1: Collect raw strong math anchors
  const anchors = [];
  let i = 0;
  while (i < chunk.length) {
    const end = matchAnchorAt(chunk, i, shielded);
    if (end !== -1 && end > i) {
      anchors.push({ start: i, end });
      i = end;
    } else {
      i++;
    }
  }

  if (anchors.length === 0) {
    return [{ type: "text", value: chunk }];
  }

  // Step 2: Expand each anchor and merge overlapping or operator-connected spans
  let spans = anchors.map((a) => expandSpan(chunk, a, shielded));

  // Merge pass (repeat until stable in case merging unlocks further expansion)
  let mergedAny = true;
  while (mergedAny) {
    mergedAny = false;
    spans.sort((a, b) => a.start - b.start || a.end - b.end);
    const next = [];
    for (const sp of spans) {
      if (next.length === 0) {
        next.push({ ...sp });
        continue;
      }
      const prev = next[next.length - 1];
      if (sp.start <= prev.end) {
        if (sp.end > prev.end) prev.end = sp.end;
        mergedAny = true;
      } else {
        // Check if gap between prev and sp is purely a binary operator (with optional spaces)
        const gapOpEnd = matchBinaryOpForward(chunk, prev.end);
        const afterGap = gapOpEnd !== -1 ? skipHSpaces(chunk, gapOpEnd) : -1;
        if (afterGap === sp.start && !overlapsShielded(prev.end, sp.start, shielded)) {
          prev.end = sp.end;
          mergedAny = true;
        } else {
          next.push({ ...sp });
        }
      }
    }
    spans = next.map((sp) => expandSpan(chunk, sp, shielded));
  }

  // Step 3: Emit text and math segments
  const result = [];
  let cursor = 0;
  for (const sp of spans) {
    if (sp.start > cursor) {
      result.push({ type: "text", value: chunk.slice(cursor, sp.start) });
    }
    result.push({ type: "math", value: chunk.slice(sp.start, sp.end), display: false });
    cursor = sp.end;
  }
  if (cursor < chunk.length) {
    result.push({ type: "text", value: chunk.slice(cursor) });
  }
  return result;
}

function pushTextSegments(out, chunk) {
  if (!chunk) return;
  const sub = segmentImplicitMath(chunk);
  for (const seg of sub) {
    if (seg.type === "text" && out.length > 0 && out[out.length - 1].type === "text") {
      out[out.length - 1].value += seg.value;
    } else {
      out.push(seg);
    }
  }
}

/**
 * Split input text into ordered `{ type: "text" | "math", value, display? }` segments.
 * Pass 1: Explicit delimiters ($$...$$, \[...\], $...$, \(...\))
 * Pass 2: Implicit inline Math & Physics expressions on remaining prose segments.
 */
export function segmentMathText(input) {
  if (input == null) return [];
  const str = String(input);
  if (!str) return [];

  const n = str.length;
  const out = [];
  let textStart = 0;
  let i = 0;

  while (i < n) {
    // 1. Display $$...$$
    if (str[i] === "$" && str[i + 1] === "$" && !isEscaped(str, i)) {
      let j = i + 2;
      let closeIdx = -1;
      while (j < n - 1) {
        if (str[j] === "$" && str[j + 1] === "$" && !isEscaped(str, j)) {
          closeIdx = j;
          break;
        }
        j++;
      }
      if (closeIdx !== -1) {
        const inner = str.slice(i + 2, closeIdx).trim();
        if (inner.length > 0) {
          pushTextSegments(out, str.slice(textStart, i));
          out.push({ type: "math", value: inner, display: true });
          i = closeIdx + 2;
          textStart = i;
          continue;
        }
      }
      i += 2;
      continue;
    }

    // 2. Display \[...\]
    if (str[i] === "\\" && str[i + 1] === "[" && !isEscaped(str, i)) {
      let j = i + 2;
      let closeIdx = -1;
      while (j < n - 1) {
        if (str[j] === "\\" && str[j + 1] === "]" && !isEscaped(str, j)) {
          closeIdx = j;
          break;
        }
        j++;
      }
      if (closeIdx !== -1) {
        const inner = str.slice(i + 2, closeIdx).trim();
        if (inner.length > 0) {
          pushTextSegments(out, str.slice(textStart, i));
          out.push({ type: "math", value: inner, display: true });
          i = closeIdx + 2;
          textStart = i;
          continue;
        }
      }
      i += 2;
      continue;
    }

    // 3. Inline \(...\)
    if (str[i] === "\\" && str[i + 1] === "(" && !isEscaped(str, i)) {
      let j = i + 2;
      let closeIdx = -1;
      while (j < n - 1) {
        if (str[j] === "\\" && str[j + 1] === ")" && !isEscaped(str, j)) {
          closeIdx = j;
          break;
        }
        j++;
      }
      if (closeIdx !== -1) {
        const inner = str.slice(i + 2, closeIdx).trim();
        if (inner.length > 0) {
          pushTextSegments(out, str.slice(textStart, i));
          out.push({ type: "math", value: inner, display: false });
          i = closeIdx + 2;
          textStart = i;
          continue;
        }
      }
      i += 2;
      continue;
    }

    // 4. Inline $...$ (Pandoc/KaTeX currency-safe rules)
    if (str[i] === "$" && str[i + 1] !== "$" && !isEscaped(str, i)) {
      if (i + 1 < n && !/\s/.test(str[i + 1])) {
        let j = i + 1;
        let closeIdx = -1;
        while (j < n) {
          if (str[j] === "\n") {
            if (!str.slice(i + 1, j).includes("\\begin{")) break;
          }
          if (str[j] === "$" && !isEscaped(str, j)) {
            if (str[j + 1] === "$") break;
            const prevNonSpace = j > i + 1 && !/\s/.test(str[j - 1]);
            const nextNotDigit = !(j + 1 < n && str[j + 1] >= "0" && str[j + 1] <= "9");
            if (prevNonSpace && nextNotDigit) {
              closeIdx = j;
            }
            // Stop at first unescaped $ either way so bare currency "$100 ... $x^2$" never bleeds
            break;
          }
          j++;
        }
        if (closeIdx !== -1) {
          const inner = str.slice(i + 1, closeIdx).trim();
          if (inner.length > 0) {
            pushTextSegments(out, str.slice(textStart, i));
            out.push({ type: "math", value: inner, display: false });
            i = closeIdx + 1;
            textStart = i;
            continue;
          }
        }
      }
      i++;
      continue;
    }

    i++;
  }

  if (textStart < n) {
    pushTextSegments(out, str.slice(textStart));
  }

  return out;
}

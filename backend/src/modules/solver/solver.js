// Solver sandbox (T5): chạy tiến trình Python riêng, timeout 5s, cấm mạng.
// Dùng spawn BẤT ĐỒNG BỘ (không phải spawnSync): trước đây spawnSync chặn event
// loop, nên vài câu nhóm T chạy song song vẫn làm cả server đứng im.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TIMEOUT_MS = Number(process.env.SOLVER_TIMEOUT_MS || 5000);
const MAX_STDOUT = 1024 * 1024; // 1MB — chặn output bất thường làm phình RAM
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SOLVE_PY = path.join(__dirname, "..", "..", "..", "sandbox", "solve.py");

// Chặn phân cách hàng nghìn kiểu Mỹ (1,000), nhưng cho phép phần định trị khoa học như 6,625.10^-34
const THOUSAND_SEP_RE = /(?<!\d)[1-9]\d{0,2}(?:,\d{3})+(?!\d)(?!\s*(?:[.·∙×*]|\\cdot|\\times)\s*10\s*(?:\^|\*\*))/;
const YEAR_RANGE_RE = /(?<!\d)(?:19|20)\d{2}\s*[-–−]\s*(?:19|20)\d{2}(?!\d)/;
const PLAIN_RANGE_RE = /^\d+(?:[.,]\d+)?\s*[-–−]\s*\d+(?:[.,]\d+)?$/;
const SPACE_UNIT_RE = /\s+(?!(?:pi|sqrt|cbrt|root)$)(?:[msglh%]|[ACFHJKLNSTVWΩ°]|[a-zA-ZµμΩ°%]{2,}|[a-zA-ZµμΩ°%]+(?:[./·∙][a-zA-Z0-9²³]+)+)(?:\^[-+]?\d+)?[²³0-9]?$/;
const GLUED_UNIT_RE = /(?:%|°[CF]?|(?<=[\d\}π\)])(?:cm|mm|dm|km|nm|µm|μm|kg|mg|ml|ms|kJ|kW|MW|Hz|kHz|MHz|GHz|Pa|kPa|m\/s|km\/h|eV|MeV|rad))$/;

const OPT_MAX_TOKENS = 80;
const OPT_MAX_DEPTH = 20;
const OPT_MAX_EXP = 100;

function extractBalanced(s, idx, openCh, closeCh) {
  if (idx >= s.length || s[idx] !== openCh) return null;
  let depth = 0;
  for (let i = idx; i < s.length; i++) {
    if (s[i] === openCh) depth++;
    else if (s[i] === closeCh) {
      depth--;
      if (depth === 0) return [s.slice(idx + 1, i), i + 1];
    }
  }
  return null;
}

function replaceLatexFracs(s) {
  let out = "";
  let i = 0;
  while (i < s.length) {
    if (s.startsWith("\\frac", i) && (i + 5 >= s.length || !/[a-zA-Z]/.test(s[i + 5]))) {
      let j = i + 5;
      while (j < s.length && /\s/.test(s[j])) j++;
      const num = extractBalanced(s, j, "{", "}");
      if (num) {
        let j2 = num[1];
        while (j2 < s.length && /\s/.test(s[j2])) j2++;
        const den = extractBalanced(s, j2, "{", "}");
        if (den) {
          out += `((${num[0]})/(${den[0]}))`;
          i = den[1];
          continue;
        }
      }
    }
    out += s[i++];
  }
  return out;
}

function replaceLatexSqrts(s) {
  let out = "";
  let i = 0;
  while (i < s.length) {
    if (s.startsWith("\\sqrt", i) && (i + 5 >= s.length || !/[a-zA-Z]/.test(s[i + 5]))) {
      let j = i + 5;
      while (j < s.length && /\s/.test(s[j])) j++;
      if (s[j] === "[") {
        const deg = extractBalanced(s, j, "[", "]");
        if (deg) {
          let j2 = deg[1];
          while (j2 < s.length && /\s/.test(s[j2])) j2++;
          const rad = extractBalanced(s, j2, "{", "}");
          if (rad) {
            out += `root((${deg[0]}),(${rad[0]}))`;
            i = rad[1];
            continue;
          }
        }
      }
      const rad = extractBalanced(s, j, "{", "}");
      if (rad) {
        out += `sqrt(${rad[0]})`;
        i = rad[1];
        continue;
      }
    }
    out += s[i++];
  }
  return out;
}

function replaceOmmlRoots(s) {
  let out = "";
  let i = 0;
  while (i < s.length) {
    if (
      s.slice(i, i + 4).toLowerCase() === "root" &&
      (i === 0 || !/[a-zA-Z]/.test(s[i - 1])) &&
      i + 4 < s.length && (s[i + 4] === "(" || /\s/.test(s[i + 4]))
    ) {
      let j = i + 4;
      while (j < s.length && /\s/.test(s[j])) j++;
      const deg = extractBalanced(s, j, "(", ")");
      if (deg) {
        let j2 = deg[1];
        while (j2 < s.length && /\s/.test(s[j2])) j2++;
        const rad = extractBalanced(s, j2, "(", ")");
        if (rad) {
          out += `root((${deg[0]}),(${rad[0]}))`;
          i = rad[1];
          continue;
        }
      }
    }
    out += s[i++];
  }
  return out;
}

function replaceBracedPowers(s) {
  let out = "";
  let i = 0;
  while (i < s.length) {
    if (s[i] === "^") {
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j])) j++;
      const br = extractBalanced(s, j, "{", "}");
      if (br) {
        out += `^(${br[0]})`;
        i = br[1];
        continue;
      }
    }
    out += s[i++];
  }
  return out;
}

function tokenizeOptExpr(s) {
  const tokens = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (tokens.length >= OPT_MAX_TOKENS) return null;

    if (/\d/.test(ch)) {
      const m = s.slice(i).match(/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/);
      if (!m) return null;
      const val = Number(m[0]);
      if (!Number.isFinite(val)) return null;
      i += m[0].length;
      // Chặn kiểu "1.2.3" hoặc chữ cái lạ dính ngay sau số
      if (i < s.length && s[i] === ".") return null;
      tokens.push({ type: "num", value: val });
      continue;
    }

    if (/[a-zA-Z]/.test(ch)) {
      const m = s.slice(i).match(/^[a-zA-Z]+/);
      const id = m[0];
      if (id !== "pi" && id !== "sqrt" && id !== "cbrt" && id !== "root") return null;
      i += id.length;
      tokens.push({ type: "id", value: id });
      continue;
    }

    if ("+-*/^(),".includes(ch)) {
      tokens.push({ type: "op", value: ch });
      i++;
      continue;
    }

    return null;
  }
  return tokens;
}

function evalOptTokens(tokens) {
  let pos = 0;
  const peek = () => tokens[pos] || null;
  const consume = () => tokens[pos++];

  function parseExpr(depth) {
    if (depth > OPT_MAX_DEPTH) return null;
    let left = parseTerm(depth + 1);
    if (left == null) return null;
    while (peek()?.type === "op" && (peek().value === "+" || peek().value === "-")) {
      const op = consume().value;
      const right = parseTerm(depth + 1);
      if (right == null) return null;
      left = op === "+" ? left + right : left - right;
      if (!Number.isFinite(left)) return null;
    }
    return left;
  }

  function parseTerm(depth) {
    if (depth > OPT_MAX_DEPTH) return null;
    let left = parseUnary(depth + 1);
    if (left == null) return null;
    while (peek()?.type === "op" && (peek().value === "*" || peek().value === "/")) {
      const op = consume().value;
      const right = parseUnary(depth + 1);
      if (right == null) return null;
      if (op === "/") {
        if (right === 0) return null;
        left = left / right;
      } else {
        left = left * right;
      }
      if (!Number.isFinite(left)) return null;
    }
    return left;
  }

  function parseUnary(depth, inPow = false) {
    if (depth > OPT_MAX_DEPTH) return null;
    if (peek()?.type === "op" && (peek().value === "+" || peek().value === "-")) {
      const op = consume().value;
      const v = parseUnary(depth + 1, inPow);
      if (v == null) return null;
      return op === "-" ? -v : v;
    }
    return parsePower(depth + 1, inPow);
  }

  function parsePower(depth, inPow = false) {
    if (depth > OPT_MAX_DEPTH) return null;
    const base = parsePrimary(depth + 1);
    if (base == null) return null;
    if (peek()?.type === "op" && peek().value === "^") {
      if (inPow) return null; // chặn lũy thừa chồng a^b^c
      consume();
      const exp = parseUnary(depth + 1, true);
      if (exp == null || Math.abs(exp) > OPT_MAX_EXP) return null;
      if (base === 0 && exp < 0) return null;
      if (base < 0 && !Number.isInteger(exp)) return null;
      const res = Math.pow(base, exp);
      return Number.isFinite(res) ? res : null;
    }
    return base;
  }

  function parsePrimary(depth) {
    if (depth > OPT_MAX_DEPTH) return null;
    const t = peek();
    if (!t) return null;

    if (t.type === "num") {
      consume();
      return t.value;
    }

    if (t.type === "id") {
      consume();
      if (t.value === "pi") return Math.PI;
      if (peek()?.type !== "op" || peek().value !== "(") return null;
      consume(); // '('
      const a1 = parseExpr(depth + 1);
      if (a1 == null) return null;
      if (t.value === "root") {
        if (peek()?.type !== "op" || peek().value !== ",") return null;
        consume(); // ','
        const a2 = parseExpr(depth + 1);
        if (a2 == null) return null;
        if (peek()?.type !== "op" || peek().value !== ")") return null;
        consume(); // ')'
        if (a1 === 0) return null;
        if (a2 === 0) return a1 < 0 ? null : 0;
        if (a2 > 0) {
          const inv = 1 / a1;
          if (Math.abs(inv) > OPT_MAX_EXP) return null;
          const res = a1 === 3 ? Math.cbrt(a2) : Math.pow(a2, inv);
          return Number.isFinite(res) ? res : null;
        }
        if (!Number.isInteger(a1) || Math.round(a1) % 2 === 0) return null;
        const ni = Math.round(a1);
        const res = ni === 3 ? Math.cbrt(a2) : -Math.pow(-a2, 1 / ni);
        return Number.isFinite(res) ? res : null;
      }
      if (peek()?.type !== "op" || peek().value !== ")") return null;
      consume(); // ')'
      if (t.value === "sqrt") {
        if (a1 < 0) return null;
        return Math.sqrt(a1);
      }
      if (t.value === "cbrt") return Math.cbrt(a1);
      return null;
    }

    if (t.type === "op" && t.value === "(") {
      consume();
      const inner = parseExpr(depth + 1);
      if (inner == null) return null;
      if (peek()?.type !== "op" || peek().value !== ")") return null;
      consume();
      return inner;
    }

    return null;
  }

  const res = parseExpr(0);
  if (res == null || pos !== tokens.length || !Number.isFinite(res)) return null;
  return res;
}

export function optNumber(opt) {
  if (opt == null) return null;
  let raw = String(opt).trim();
  if (!raw) return null;

  // Bỏ cặp $...$ bao ngoài công thức LaTeX (có thể kèm đơn vị phía sau)
  raw = raw.replace(/^\$\s*([^$]+?)\s*\$(.*)$/, "$1$2").trim();
  if (!raw || raw.includes("$")) return null;

  // Bỏ dấu chấm kết câu ở cuối (tránh ảnh hưởng J.s ở giữa)
  raw = raw.replace(/(?<!\.)\.$/, "").trim();
  if (!raw) return null;

  if (YEAR_RANGE_RE.test(raw) || THOUSAND_SEP_RE.test(raw)) return null;

  // Tách đơn vị vật lí đơn giản ở cuối (vd "m/s", "C", "J.s", "Hz", "F", "cm", "%", "°C")
  let expr = raw;
  const mSpace = expr.match(SPACE_UNIT_RE);
  if (mSpace && mSpace.index > 0) {
    expr = expr.slice(0, mSpace.index).trim();
  } else {
    const mGlued = expr.match(GLUED_UNIT_RE);
    if (mGlued && mGlued.index > 0) {
      expr = expr.slice(0, mGlued.index).trim();
    }
  }
  if (!expr) return null;

  // Không hiểu nhầm khoảng số "5 - 10 cm" thành phép trừ 5 - 10 = -5
  if (PLAIN_RANGE_RE.test(expr) || YEAR_RANGE_RE.test(expr) || THOUSAND_SEP_RE.test(expr)) return null;

  // Chuẩn hóa ký hiệu khoa học trước khi xử lý dấu phẩy thập phân (để 1,6.10^{-19} không lẫn . và ,)
  let s = expr.replace(/[−–]/g, "-");
  s = s.replace(/\\(?:cdot|times)(?![a-zA-Z])/g, "*");
  s = s.replace(/\\div(?![a-zA-Z])/g, "/");
  s = s.replace(/(?<=[\d\)])\s*[.·∙]\s*(?=10\s*(?:\^|\*\*))/g, "*");
  s = s.replace(/(?<=[\d\)])\s*[xX]\s*(?=10\s*(?:\^|\*\*))/g, "*");
  s = s.replace(/[×·∙]/g, "*").replace(/÷/g, "/");

  // Chặn số trộn cả ',' và '.' (vd "1,000.5" hoặc "1,2.3")
  if (/\d+,\d+\.\d+|\d+\.\d+,\d+/.test(s)) return null;
  // Chặn dấu phẩy lạc không phải thập phân (nhưng cho phép dấu phẩy trong root(n, x))
  // Chuyển dấu phẩy thập phân VN giữa 2 chữ số (chỉ ngoài dạng "root(n, x)" có dấu cách sau ',')
  s = s.replace(/(?<=\d),(?=\d)/g, ".");
  if (/,(?!\s)/.test(s) && !/root\s*\(/i.test(s)) return null;

  // Chuẩn hóa LaTeX / OMML phân số, căn, lũy thừa, pi
  s = s.replace(/\\left\s*\(/g, "(").replace(/\\right\s*\)/g, ")");
  s = s.replace(/\\left\s*\[/g, "(").replace(/\\right\s*\]/g, ")");
  s = s.replace(/\\[dt]frac(?![a-zA-Z])/g, "\\frac");
  s = s.replace(/\\pi(?![a-zA-Z])/g, "pi").replace(/π/g, "pi");
  s = s.replace(/\\(?:,|;|:|!|quad|qquad|\s)/g, " ");
  s = s.replace(/\*\*/g, "^");

  for (let iter = 0; iter < 16; iter++) {
    const prev = s;
    s = replaceLatexFracs(s);
    s = replaceLatexSqrts(s);
    s = replaceOmmlRoots(s);
    s = s.replace(/∛\(([^()]+)\)/g, "cbrt($1)");
    s = s.replace(/∛([-+]?\d+(?:\.\d+)?)/g, "cbrt($1)");
    s = s.replace(/√\(([^()]+)\)/g, "sqrt($1)");
    s = s.replace(/√(\d+(?:\.\d+)?)/g, "sqrt($1)");
    s = replaceBracedPowers(s);
    if (s === prev) break;
  }

  // Nhân ẩn an toàn: 2pi, 2sqrt(3), 2(3), (2)(3), pi(2)
  s = s.replace(/(?<=[\d\)])\s*(?=(?:pi|sqrt|cbrt|root)\b)/g, "*");
  s = s.replace(/(?<=\d)\s*(?=\()/g, "*");
  s = s.replace(/(?<=\))\s*(?=[\d\(])/g, "*");
  s = s.replace(/(?<=\bpi)\s*(?=[\d\(]|(?:pi|sqrt|cbrt|root)\b)/g, "*");

  const tokens = tokenizeOptExpr(s);
  if (!tokens || tokens.length === 0) return null;
  return evalOptTokens(tokens);
}

function valuesMatch(v, target) {
  if (v == null || !Number.isFinite(v) || !Number.isFinite(target)) return false;
  const absTarget = Math.abs(target);
  const tol = absTarget > 0 && absTarget < 1e-6
    ? absTarget * 1e-4
    : Math.max(1e-6, absTarget * 1e-4);
  return Math.abs(v - target) <= tol;
}

function minimalEnv() {
  const env = { PYTHONIOENCODING: "utf-8" };
  for (const k of ["PATH", "SYSTEMROOT", "COMSPEC", "TEMP", "TMP"]) {
    if (process.env[k] != null) env[k] = process.env[k];
  }
  return env;
}

function unavailable(steps = "solver không khả dụng") {
  return { value: null, steps, method: "computed", unavailable: true };
}

export async function solveNumeric(question = {}) {
  const payload = JSON.stringify({
    content: question.content || "",
    opt_a: question.opt_a || "", opt_b: question.opt_b || "",
    opt_c: question.opt_c || "", opt_d: question.opt_d || "",
    ...(question.opt_e ? { opt_e: question.opt_e } : {}),
    ...(question.opt_f ? { opt_f: question.opt_f } : {}),
  });
  const letterOf = {
    A: optNumber(question.opt_a), B: optNumber(question.opt_b),
    C: optNumber(question.opt_c), D: optNumber(question.opt_d),
    ...(question.opt_e ? { E: optNumber(question.opt_e) } : {}),
    ...(question.opt_f ? { F: optNumber(question.opt_f) } : {}),
  };

  const pyBin = process.env.PYTHON_BIN || (process.platform === "win32" ? "python" : "python3");

  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    let stdout = "";
    let child;
    const finish = (v) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve(v);
    };
    const timeoutResult = () => {
      const e = new Error(`Solver quá thời gian (${TIMEOUT_MS}ms).`);
      e.code = "SOLVER_TIMEOUT";
      e.retryable = true;
      return { error: e, value: null };
    };

    const candidates = process.env.PYTHON_BIN ? [pyBin] : [pyBin, pyBin === "python3" ? "python" : "python3"];
    let idx = 0;

    const launch = () => {
      stdout = "";
      try {
        child = spawn(candidates[idx], [SOLVE_PY, "-"], {
          windowsHide: true,
          stdio: ["pipe", "pipe", "ignore"],
          env: minimalEnv(),
        });
      } catch {
        if (idx + 1 < candidates.length) { idx++; return launch(); }
        return finish(unavailable());
      }

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        if (done) return;
        stdout += chunk;
        if (stdout.length > MAX_STDOUT) {
          try { child.kill("SIGKILL"); } catch {}
          finish(unavailable("solver trả quá nhiều dữ liệu"));
        }
      });

      child.on("error", (err) => {
        if (err?.code === "ENOENT" && idx + 1 < candidates.length) {
          idx++;
          return launch();
        }
        finish(unavailable());
      });

      child.on("close", (code) => {
        if (done) return;
        if (code !== 0 || !stdout.trim()) return finish(unavailable());
        try {
          const out = JSON.parse(stdout.trim().split("\n").pop());
          const matches = [];
          if (out && typeof out.value === "number") {
            for (const [L, v] of Object.entries(letterOf)) {
              if (valuesMatch(v, out.value)) matches.push(L);
            }
          }
          // Nếu có >1 phương án cùng khớp số (vd "10 cm" vs "10 m") -> không đoán để tránh blocker sai
          const matchLetter = matches.length === 1 ? matches[0] : null;
          finish({ value: out?.value ?? null, steps: out?.steps || "", method: "computed", matchLetter });
        } catch {
          finish(unavailable("solver trả dữ liệu không đọc được"));
        }
      });

      if (child.stdin) {
        child.stdin.on("error", () => {});
        try { child.stdin.end(payload); } catch {}
      }
    };

    timer = setTimeout(() => {
      try { child?.kill("SIGKILL"); } catch {}
      finish(timeoutResult());
    }, TIMEOUT_MS);

    launch();
  });
}

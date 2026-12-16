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

const THOUSAND_SEP_RE = /^[-+]?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/;
const SIMPLE_UNIT_RE = /^(?:(?:%|°[CF]?)|(?:\s+(?:[a-zA-ZµΩ°%]+(?:\/[a-zA-Z0-9²³]+)?[²³0-9]?))|(?:cm|mm|dm|km|kg|mg|ml|ms|kJ|kW|MW|Hz|Pa|m\/s|km\/h))\.?$/;

function parseStrictDecimal(s) {
  if (!s) return null;
  if (THOUSAND_SEP_RE.test(s)) return null;
  if (s.includes(",") && s.includes(".")) return null;
  const norm = s.replace(",", ".");
  if (!/^[-+]?\d+(?:\.\d+)?$/.test(norm)) return null;
  const n = Number(norm);
  return Number.isFinite(n) ? n : null;
}

export function optNumber(opt) {
  if (opt == null) return null;
  const raw = String(opt).trim();
  if (!raw) return null;

  // Phân số thuần (vd "3/4", "-1/2", "1,5/3")
  const frac = raw.match(/^([-+]?\d+(?:[.,]\d+)?)\s*\/\s*([-+]?\d+(?:[.,]\d+)?)$/);
  if (frac) {
    const num = parseStrictDecimal(frac[1]);
    const den = parseStrictDecimal(frac[2]);
    if (num == null || den == null || den === 0) return null;
    const val = num / den;
    return Number.isFinite(val) ? val : null;
  }

  // Số thuần hoặc số kèm đơn vị vật lý đơn giản (KHÔNG nhận "2x + 4" hay "1,000")
  const m = raw.match(/^([-+]?\d+(?:[.,]\d+)?)(.*)$/);
  if (!m) return null;
  const val = parseStrictDecimal(m[1]);
  if (val == null) return null;
  const tail = m[2];
  if (!tail || /^\.?$/.test(tail)) return val;
  if (SIMPLE_UNIT_RE.test(tail)) return val;
  return null;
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
              if (v != null && Math.abs(v - out.value) < 1e-9) matches.push(L);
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

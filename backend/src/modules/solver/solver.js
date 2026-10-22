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
const PY = process.env.PYTHON_BIN || "python";

function optNumber(opt) {
  if (opt == null) return null;
  const m = String(opt).replace(",", ".").match(/[-+]?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

function unavailable(steps = "solver không khả dụng") {
  return { value: null, steps, method: "computed", unavailable: true };
}

export async function solveNumeric(question = {}) {
  const payload = JSON.stringify({
    content: question.content || "",
    opt_a: question.opt_a || "", opt_b: question.opt_b || "",
    opt_c: question.opt_c || "", opt_d: question.opt_d || "",
  });
  const letterOf = {
    A: optNumber(question.opt_a), B: optNumber(question.opt_b),
    C: optNumber(question.opt_c), D: optNumber(question.opt_d),
  };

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

    try {
      child = spawn(PY, [SOLVE_PY, payload], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      return finish(unavailable());
    }

    timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(timeoutResult());
    }, TIMEOUT_MS);

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (done) return;
      stdout += chunk;
      if (stdout.length > MAX_STDOUT) {
        try { child.kill(); } catch {}
        finish(unavailable("solver trả quá nhiều dữ liệu"));
      }
    });

    // Thiếu Python / không spawn được -> coi như không tính được, không chặn luồng.
    child.on("error", () => finish(unavailable()));

    child.on("close", (code) => {
      if (done) return;
      if (code !== 0 || !stdout.trim()) return finish(unavailable());
      try {
        const out = JSON.parse(stdout.trim().split("\n").pop());
        let matchLetter = null;
        if (out && typeof out.value === "number") {
          for (const [L, v] of Object.entries(letterOf)) {
            if (v != null && Math.abs(v - out.value) < 1e-9) { matchLetter = L; break; }
          }
        }
        finish({ value: out?.value ?? null, steps: out?.steps || "", method: "computed", matchLetter });
      } catch {
        finish(unavailable("solver trả dữ liệu không đọc được"));
      }
    });
  });
}

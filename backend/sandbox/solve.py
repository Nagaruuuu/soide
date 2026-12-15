"""Sandbox giải toán số — chạy tiến trình riêng, không mạng, timeout 5s.
Vào: JSON 1 dòng qua argv[1]: {"content": "...", "opt_a":..,"opt_b":..,"opt_c":..,"opt_d":..}
Ra: JSON 1 dòng: {"value": <float|null>, "steps": "...", "method": "computed"}

QUY TẮC AN TOÀN (rất quan trọng — nãy đã sinh blocker GIẢ):
- Chỉ tính khi tìm thấy một BIỂU THỨC có phép tính nằm sau từ khóa ra lệnh
  ("tính", "bằng bao nhiêu", "kết quả", "giá trị").
- TUYỆT ĐỐI KHÔNG lấy số trần ở đầu câu làm kết quả. Trước đây fallback lấy con số
  đầu tiên trong đề, nên "Một lớp có 40 học sinh... bao nhiêu học sinh nam?" bị quy về 40
  rồi khớp nhầm phương án, sinh blocker "computed" cho một câu hỏi hoàn toàn đúng.
- Không giải được -> value=null (im lặng hơn là đoán sai).
"""
import json, sys, re, math

BLOCKED = ["socket", "os", "sys", "subprocess", "pathlib", "open(",
           "urllib", "requests", "http", "__import__", "eval", "exec", "import"]

# Từ khóa yêu cầu tính, và khoảng chữ tối đa được phép chen giữa từ khóa với biểu thức.
CUE = r"(?:bằng bao nhiêu|bao nhiêu là|kết quả|giá trị|tính)"
GAP = r"[^0-9+\-*/x×÷^%]{0,40}"
BODY = r"([0-9][0-9\s.+\-*/x×÷^%()]{1,40})"
# (1) biểu thức nằm SAU từ khóa ra lệnh: "Tính 2 + 2 x 3 bằng bao nhiêu?"
EXPR_AFTER_CUE = re.compile(CUE + GAP + BODY, re.I)
# (2) biểu thức đứng ĐẦU câu: "8+4=?" — dạng rất phổ biến trong đề trắc nghiệm.
EXPR_AT_START = re.compile(r"^\s*" + BODY)
YEAR_RANGE_RE = re.compile(r"^\s*(?:19|20)\d{2}\s*[-–]\s*(?:19|20)\d{2}\b")
HAS_OP = re.compile(r"[+\-*/]")


def parse_number(s):
    if s is None: return None
    s = str(s).strip().replace(",", ".")
    m = re.search(r"[-+]?\d+(?:\.\d+)?", s)
    return float(m.group(0)) if m else None


def safe_eval(expr):
    raw = expr.strip()
    # Tránh hiểu nhầm biến đại số "3x - 5" thành "3* - 5" = -15: chỉ đổi 'x' thành '*' khi nằm giữa 2 số/ngoặc (vd 2 x 3 hoặc 2x3)
    if re.search(r"\d\s*x\s*(?:[+\-*/=]|$)", raw, re.I):
        return None
    expr = raw.replace("^", "**")
    expr = re.sub(r"(?<=[\d\)])\s*[x×]\s*(?=[\d\(])", "*", expr)
    expr = expr.replace("×", "*").replace("÷", "/")
    if any(b in expr for b in BLOCKED): return None
    if not re.fullmatch(r"[\d\s\.\+\-\*\/\%\(\)]+", expr): return None
    # Chặn lũy thừa dây chuyền (9**9**9) hoặc số mũ quá lớn (>100) gây DoS CPU/RAM
    if expr.count("**") > 1 or re.search(r"\*\*\s*\(?\s*[-+]?\d{3,}", expr):
        return None
    if "**" in expr and any(len(n) > 4 for n in re.findall(r"\d+", expr.split("**", 1)[0])):
        return None
    try:
        v = float(eval(expr, {"__builtins__": {}}, {"math": math}))
        return v if math.isfinite(v) else None
    except Exception:
        return None


def main():
    try:
        raw_in = sys.stdin.read() if (len(sys.argv) <= 1 or sys.argv[1] == "-") else sys.argv[1]
        q = json.loads(raw_in or "{}")
    except Exception:
        print(json.dumps({"value": None, "steps": "input JSON lỗi", "method": "computed"})); return
    content = str(q.get("content", ""))

    m = EXPR_AFTER_CUE.search(content)
    if not m:
        if YEAR_RANGE_RE.match(content):
            print(json.dumps({"value": None, "steps": "không phải phép tính", "method": "computed"})); return
        m = EXPR_AT_START.search(content)
    if not m:
        print(json.dumps({"value": None, "steps": "không tìm thấy biểu thức tính", "method": "computed"})); return

    expr = m.group(1).strip()
    # Số trần ("40", "20") KHÔNG phải phép tính -> không được coi là kết quả.
    if not HAS_OP.search(expr):
        print(json.dumps({"value": None, "steps": "chỉ có số, không có phép tính", "method": "computed"})); return

    val = safe_eval(expr)
    if val is None:
        print(json.dumps({"value": None, "steps": "không tính được an toàn", "method": "computed"})); return
    print(json.dumps({"value": val, "steps": f"{expr} = {val}", "method": "computed"}))


if __name__ == "__main__":
    main()

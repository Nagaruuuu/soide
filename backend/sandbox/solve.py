"""Sandbox giải toán số — chạy tiến trình riêng, không mạng, timeout 5s.
Vào: JSON 1 dòng qua stdin hoặc argv[1]: {"content": "...", "opt_a":..,"opt_b":..,"opt_c":..,"opt_d":..}
Ra: JSON 1 dòng: {"value": <float|null>, "steps": "...", "method": "computed"}

QUY TẮC AN TOÀN:
- Tuyệt đối dùng bộ duyệt AST whitelist (không dùng dynamic execution).
- Chỉ tính khi tìm thấy một BIỂU THỨC có phép tính nhị phân thực sự nằm sau từ khóa
  ra lệnh ("tính", "bằng bao nhiêu", "kết quả", "giá trị") hoặc đứng đầu câu.
- Không lấy số trần / khoảng năm (2024-2025) / danh từ ghép ("máy tính", "tính chất",
  "thuộc tính") làm phép tính.
- Không giải được -> value=null (im lặng hơn là đoán sai).
"""
import ast
import json
import math
import operator
import re
import sys

try:
    import resource
    try:
        resource.setrlimit(resource.RLIMIT_CPU, (3, 3))
    except Exception:
        pass
    try:
        resource.setrlimit(resource.RLIMIT_AS, (256 * 1024 * 1024, 256 * 1024 * 1024))
    except Exception:
        pass
except Exception:
    pass

MAX_AST_NODES = 64
MAX_AST_DEPTH = 16
MAX_EXP = 100
MAX_BASE = 1e9
MAX_RESULT = 1e15

BIN_OPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.Mod: operator.mod,
    ast.Pow: operator.pow,
}
UNARY_OPS = {
    ast.UAdd: operator.pos,
    ast.USub: operator.neg,
}

# Từ khóa yêu cầu tính có ranh giới từ đầy đủ.
CUE_RE = re.compile(r"(?<!\w)(?:bằng bao nhiêu|bao nhiêu là|kết quả|giá trị|tính)(?!\w)", re.I)
# Loại trừ danh từ ghép / tính từ trước hoặc sau chữ "tính"
EXCLUDE_BEFORE_TINH = re.compile(
    r"(?:^|\W)(?:máy|thuộc|đặc|cá|giới|từ|biến|tâm|bản|nhân|linh|khả|tích|tiêu|điện|quang|nhiệt|độc|tự|lý|lí)\s*$",
    re.I,
)
EXCLUDE_AFTER_TINH = re.compile(
    r"^(?:chất|năng|toán\s+của|toán\s+học|cách|tình|hiệu|của\s+máy|máy\s+tính|"
    r"dẻo|cứng|tan|khử|oxi|axit|acid|bazơ|base|kiềm|dẫn|bền|ổn|lưỡng|cực|đối|"
    r"chẵn|lẻ|đơn|liên|nhân|chính|khách|pháp|vật|hóa|hoá|tuần|phân|trung|độc|"
    r"hợp|khả|nhạy|cụ\s+thể|khoa\s+học|thực\s+tiễn|phổ\s+biến|ưu\s+việt|kinh\s+tế|"
    r"chính\s+trị|xã\s+hội|nghệ\s+thuật|đồng|dị|nguyên|tự|sẵn|cần|bảo|nhất|tương|hệ)(?!\w)",
    re.I,
)

# Khoảng chữ không tham lam giữa từ khóa và biểu thức; hỗ trợ '(' và '-' ở đầu biểu thức.
GAP_PATTERN = r"[^0-9+\-*/x×÷^%]{0,40}?"
BODY_PATTERN = r"((?:[+\-(]\s*)*\d(?:[0-9\s.+\-*/×÷^%()]|[xX](?![a-zA-Z\u00C0-\u024F\u1E00-\u1EFF])|,(?=\d)){0,120})"
AFTER_CUE_RE = re.compile(GAP_PATTERN + BODY_PATTERN, re.I)
AT_START_RE = re.compile(r"^\s*" + BODY_PATTERN, re.I)

YEAR_RANGE_RE = re.compile(r"(?<!\d)(?:19|20)\d{2}\s*[-–]\s*(?:19|20)\d{2}(?!\d)")
THOUSAND_SEP_RE = re.compile(r"(?<!\d)[1-9]\d{0,2}(?:,\d{3})+(?!\d)")
HAS_OP = re.compile(r"[+\-*/×÷^%]|[\d\)]\s*[xX]\s*[\d\(]")
TRUNC_TAIL_CHARS = set("0123456789+-*/×÷^%,")


def _check_paren_depth(expr):
    depth = 0
    for ch in expr:
        if ch == "(":
            depth += 1
            if depth > MAX_AST_DEPTH:
                return False
        elif ch == ")":
            depth -= 1
            if depth < 0:
                return False
    return depth == 0


def _ast_compute(expr):
    if not _check_paren_depth(expr):
        raise ValueError("paren_depth")
    tree = ast.parse(expr, mode="eval")
    state = {"nodes": 0, "has_binop": False}

    def visit(node, depth):
        if depth > MAX_AST_DEPTH:
            raise ValueError("depth")
        state["nodes"] += 1
        if state["nodes"] > MAX_AST_NODES:
            raise ValueError("nodes")

        if isinstance(node, ast.Expression):
            return visit(node.body, depth + 1)

        if isinstance(node, ast.Constant):
            val = node.value
            if isinstance(val, bool) or not isinstance(val, (int, float)):
                raise ValueError("const")
            fval = float(val)
            if not math.isfinite(fval) or abs(fval) > MAX_RESULT:
                raise ValueError("range")
            return fval

        if isinstance(node, ast.UnaryOp):
            fn = UNARY_OPS.get(type(node.op))
            if fn is None:
                raise ValueError("unary")
            res = float(fn(visit(node.operand, depth + 1)))
            if not math.isfinite(res) or abs(res) > MAX_RESULT:
                raise ValueError("range")
            return res

        if isinstance(node, ast.BinOp):
            fn = BIN_OPS.get(type(node.op))
            if fn is None:
                raise ValueError("binop")
            state["has_binop"] = True
            left = visit(node.left, depth + 1)
            right = visit(node.right, depth + 1)
            if isinstance(node.op, (ast.Div, ast.Mod)):
                if right == 0:
                    raise ValueError("div0")
            if isinstance(node.op, ast.Pow):
                if abs(right) > MAX_EXP or abs(left) > MAX_BASE:
                    raise ValueError("pow_bounds")
                if left == 0 and right < 0:
                    raise ValueError("div0")
                if left < 0 and not float(right).is_integer():
                    raise ValueError("complex")
                if abs(left) > 1 and right > 0:
                    if right * math.log10(abs(left)) > 15.5:
                        raise ValueError("pow_overflow")
            res = fn(left, right)
            if isinstance(res, (bool, complex)):
                raise ValueError("type")
            fres = float(res)
            if not math.isfinite(fres) or abs(fres) > MAX_RESULT:
                raise ValueError("range")
            return fres

        raise ValueError("disallowed")

    val = visit(tree, 0)
    if not state["has_binop"]:
        return None
    return val


def safe_eval(expr):
    raw = str(expr or "").strip()
    if not raw:
        return None
    if YEAR_RANGE_RE.search(raw):
        return None
    # Tránh hiểu nhầm biến đại số "3x - 5" thành "3* - 5"
    if re.search(r"\d\s*[xX]\s*(?:[+\-*/=]|$)", raw) or re.search(r"(?:^|[+\-*/(])\s*[xX](?!\w)", raw):
        return None
    # Chặn dấu phẩy ngăn cách hàng nghìn kiểu 1,000 hoặc dấu phẩy liệt kê không nằm giữa 2 chữ số
    if THOUSAND_SEP_RE.search(raw):
        return None
    if re.search(r"(?<!\d),|,(?!\d)", raw):
        return None

    normalized = re.sub(r"(?<=\d),(?=\d)", ".", raw)
    normalized = normalized.replace("^", "**").replace("–", "-")
    normalized = re.sub(r"(?<=[\d\)])\s*[xX×]\s*(?=[\d\(])", "*", normalized)
    normalized = normalized.replace("×", "*").replace("÷", "/")
    if not re.fullmatch(r"[\d\s.\+\-\*\/\%\(\)]+", normalized):
        return None
    if normalized.count("**") > 1:
        return None
    try:
        return _ast_compute(normalized)
    except Exception:
        return None


def _is_excluded_tinh(content, start, end):
    before = content[:start].rstrip()
    after = content[end:].lstrip()
    if EXCLUDE_BEFORE_TINH.search(before):
        return True
    if EXCLUDE_AFTER_TINH.match(after):
        return True
    if re.search(r"(?:^|\W)phép\s*$", before, re.I) and re.match(r"^của\s+máy(?!\w)", after, re.I):
        return True
    return False


def _is_truncated(content, end_idx):
    if end_idx >= len(content):
        return False
    ch = content[end_idx]
    if ch in TRUNC_TAIL_CHARS:
        return True
    rest = content[end_idx:].lstrip(" \t")
    if rest and rest[0] in TRUNC_TAIL_CHARS:
        return True
    return False


def extract_expression(content):
    for cm in CUE_RE.finditer(content):
        cue_txt = cm.group(0).lower()
        if cue_txt == "tính" and _is_excluded_tinh(content, cm.start(), cm.end()):
            continue
        sub = content[cm.end():]
        m = AFTER_CUE_RE.match(sub)
        if not m:
            continue
        end_idx = cm.end() + m.end(1)
        if _is_truncated(content, end_idx):
            return None, "biểu thức quá dài hoặc bị cắt"
        expr = m.group(1).strip()
        if YEAR_RANGE_RE.search(expr):
            return None, "không phải phép tính"
        if not HAS_OP.search(expr):
            continue
        return expr, None

    if YEAR_RANGE_RE.match(content.lstrip()):
        return None, "không phải phép tính"
    m = AT_START_RE.search(content)
    if not m:
        return None, "không tìm thấy biểu thức tính"
    if _is_truncated(content, m.end(1)):
        return None, "biểu thức quá dài hoặc bị cắt"
    expr = m.group(1).strip()
    if YEAR_RANGE_RE.search(expr):
        return None, "không phải phép tính"
    if not HAS_OP.search(expr):
        return None, "chỉ có số, không có phép tính"
    return expr, None


def main():
    try:
        raw_in = sys.stdin.read() if (len(sys.argv) <= 1 or sys.argv[1] == "-") else sys.argv[1]
        q = json.loads(raw_in or "{}")
    except Exception:
        print(json.dumps({"value": None, "steps": "input JSON lỗi", "method": "computed"}))
        return
    content = str(q.get("content", ""))

    expr, err_msg = extract_expression(content)
    if not expr:
        print(json.dumps({"value": None, "steps": err_msg or "không tìm thấy biểu thức tính", "method": "computed"}))
        return

    val = safe_eval(expr)
    if val is None:
        print(json.dumps({"value": None, "steps": "không tính được an toàn", "method": "computed"}))
        return
    print(json.dumps({"value": val, "steps": f"{expr} = {val}", "method": "computed"}))


if __name__ == "__main__":
    main()

"""Sandbox giải toán & vật lí số — chạy tiến trình riêng, không mạng, timeout 5s.
Vào: JSON 1 dòng qua stdin hoặc argv[1]: {"content": "...", "opt_a":..,"opt_b":..,"opt_c":..,"opt_d":..}
Ra: JSON 1 dòng: {"value": <float|null>, "steps": "...", "method": "computed"}

QUY TẮC AN TOÀN:
- Tuyệt đối dùng bộ duyệt AST whitelist (không dùng dynamic execution).
- Chỉ tính khi tìm thấy một BIỂU THỨC có phép tính thực sự (phép toán nhị phân hoặc
  hàm toán học hợp lệ) nằm sau từ khóa ra lệnh ("tính", "bằng bao nhiêu", "kết quả",
  "giá trị") hoặc đứng đầu câu.
- Không lấy số trần / hằng số trần / khoảng năm (2024-2025) / danh từ ghép
  ("máy tính", "tính chất", "thuộc tính") / phương trình chứa ẩn làm phép tính.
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

MAX_AST_NODES = 128
MAX_AST_DEPTH = 16
MAX_EXP = 100
MAX_BASE = 1e9
MAX_RESULT = 1e15
MAX_POW_OPS = 6
MAX_EXPR_LEN = 160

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
CONSTANTS = {
    "pi": math.pi,
    "e": math.e,
}
ALLOWED_FUNCS = {
    "sqrt", "cbrt", "root", "abs",
    "sin", "cos", "tan", "cot",
    "sind", "cosd", "tand", "cotd",
    "asin", "acos", "atan",
    "log", "lg", "ln", "exp",
    "factorial", "comb", "perm",
}
ALLOWED_NAMES = set(CONSTANTS) | ALLOWED_FUNCS
TWO_ARG_ONLY_FUNCS = {"root", "comb", "perm"}

# Từ khóa yêu cầu tính có ranh giới từ đầy đủ.
CUE_RE = re.compile(r"(?<!\w)(?:bằng bao nhiêu|bao nhiêu là|kết quả|giá trị|tính)(?!\w)", re.I)
# Loại trừ danh từ ghép / tính từ trước hoặc sau chữ "tính"
EXCLUDE_BEFORE_TINH = re.compile(
    r"(?:^|\W)(?:máy|thuộc|đặc|cá|giới|từ|biến|tâm|bản|nhân|linh|khả|tích|tiêu|điện|quang|nhiệt|độc|tự|lý|lí)\s*$",
    re.I,
)
EXCLUDE_AFTER_TINH = re.compile(
    r"^(?:chất|năng|toán\s+của|toán\s+học|cách|tình|hiệu|của\s+máy|máy\s+tính|"
    r"dẻo|cứng|tan(?!\s*(?:\(|\d|\\|pi\b))|khử|oxi|axit|acid|bazơ|base|kiềm|dẫn|bền|ổn|lưỡng|cực|đối|"
    r"chẵn|lẻ|đơn|liên|nhân|chính|khách|pháp|vật|hóa|hoá|tuần|phân|trung|độc|"
    r"hợp|khả|nhạy|cụ\s+thể|khoa\s+học|thực\s+tiễn|phổ\s+biến|ưu\s+việt|kinh\s+tế|"
    r"chính\s+trị|xã\s+hội|nghệ\s+thuật|đồng|dị|nguyên|tự|sẵn|cần|bảo|nhất|tương|hệ)(?!\w)",
    re.I,
)
# Từ điều kiện/giả thiết bài toán đố giữa từ khóa và số liệu (vd "Tính điện tích khi C = 10^{-6} F")
GAP_COND_WORD_RE = re.compile(
    r"(?<!\w)(?:khi|biết|với|nếu|tại|ở|trong|từ|sau|trước|để|có)(?!\w)",
    re.I,
)
# Ký tự cấm bỏ qua trong khoảng đệm (tránh nhảy qua mã độc, biến x, số hoặc biểu thức khác)
GAP_FORBIDDEN_RE = re.compile(r"[0-9+\-−–*/×÷^%()_{}\\|!'\"√∛π°]|[xX](?![a-zA-Z\u00C0-\u024F\u1E00-\u1EFF])")

YEAR_RANGE_RE = re.compile(r"(?<!\d)(?:19|20)\d{2}\s*[-–−]\s*(?:19|20)\d{2}(?!\d)")
# Chặn 1,000 kiểu phân cách hàng nghìn, nhưng vẫn cho phép phần định trị khoa học như 6,625.10^-34
THOUSAND_SEP_RE = re.compile(
    r"(?<!\d)[1-9]\d{0,2}(?:,\d{3})+(?!\d)(?!\s*(?:[.·∙×*]|\\cdot|\\times)\s*10\s*(?:\^|\*\*))"
)
HAS_OP = re.compile(
    r"[+\-−–*/×÷^%!|]|"
    r"[\d\)]\s*[xX·∙]\s*[\d\(]|"
    r"[\d\)]\s*(?:\\pi|π|pi\b)|"
    r"\\(?:frac|dfrac|tfrac|sqrt|sin|cos|tan|cot|arcsin|arccos|arctan|ln|log|lg|exp|cdot|times|div)(?![a-zA-Z])|"
    r"(?<![a-zA-Z])(?:sqrt|cbrt|root|abs|sind|cosd|tand|cotd|sin|cos|tan|cot|asin|acos|atan|log|lg|ln|exp|factorial|comb|perm)\s*(?:\(|_|\d|pi\b|e\b)|"
    r"(?<![a-zA-Z])[CA](?:_\{?\d|\^\{?\d)|"
    r"[√∛]",
    re.I,
)
TRUNC_TAIL_CHARS = set("0123456789+-−–*/×÷^%,")

EXPR_START_RE = re.compile(
    r"(?:(?:\$|\\left\s*[\(\|]|[+\-−–\(\|])\s*)*"
    r"(?:"
    r"\d|"
    r"\\(?:frac|dfrac|tfrac|sqrt|sin|cos|tan|cot|arcsin|arccos|arctan|ln|log|lg|exp|pi)(?![a-zA-Z])|"
    r"(?<![a-zA-Z])(?:sqrt|cbrt|root|abs|sind|cosd|tand|cotd|sin|cos|tan|cot|asin|acos|atan|log|lg|ln|exp|factorial|comb|perm)(?![a-zA-Z\u00C0-\u024F\u1E00-\u1EFF])|"
    r"(?<![a-zA-Z])[CA](?:_\{?\d|\^\{?\d)|"
    r"(?<![a-zA-Z])pi\b|"
    r"(?<![a-zA-Z])e(?=\s*(?:\^|\*\*|[+\-−–*/×÷]))|"
    r"[π√∛]"
    r")",
    re.I,
)

SCAN_LATEX_RE = re.compile(
    r"\\(?:left\s*[\(\[\|]|right\s*[\)\]\|]|"
    r"(?:frac|dfrac|tfrac|sqrt|sin|cos|tan|cot|arcsin|arccos|arctan|ln|log|lg|exp|pi|cdot|times|div|circ|quad|qquad)(?![a-zA-Z])|"
    r"[,;:!\s])"
)
SCAN_NUM_RE = re.compile(r"\d+(?:[.,]\d+)*(?:[eE][+-]?\d+)?")
SCAN_WORD_RE = re.compile(
    r"(?:sind|cosd|tand|cotd|asin|acos|atan|sin|cos|tan|cot|sqrt|cbrt|root|abs|factorial|comb|perm|log|lg|ln|exp|pi)(?![a-zA-Z\u00C0-\u024F\u1E00-\u1EFF])",
    re.I,
)
SCAN_COMB_RE = re.compile(r"[CA](?=(?:_\{?\d|\^\{?\d))")
SCAN_E_RE = re.compile(r"e(?![a-zA-Z\u00C0-\u024F\u1E00-\u1EFF])")
SCAN_X_RE = re.compile(r"[xX](?![a-zA-Z\u00C0-\u024F\u1E00-\u1EFF])")


def _deg_mod(deg):
    r = deg % 360.0
    if r < 0:
        r += 360.0
    return r


def _sind(deg):
    r = _deg_mod(deg)
    if abs(r) < 1e-12 or abs(r - 180.0) < 1e-12 or abs(r - 360.0) < 1e-12:
        return 0.0
    if abs(r - 90.0) < 1e-12:
        return 1.0
    if abs(r - 270.0) < 1e-12:
        return -1.0
    if abs(r - 30.0) < 1e-12 or abs(r - 150.0) < 1e-12:
        return 0.5
    if abs(r - 210.0) < 1e-12 or abs(r - 330.0) < 1e-12:
        return -0.5
    return math.sin(math.radians(r))


def _cosd(deg):
    return _sind(deg + 90.0)


def _tand(deg):
    c = _cosd(deg)
    if abs(c) < 1e-12:
        raise ValueError("tan_undef")
    r = deg % 180.0
    if r < 0:
        r += 180.0
    if abs(r - 45.0) < 1e-12:
        return 1.0
    if abs(r - 135.0) < 1e-12:
        return -1.0
    return _sind(deg) / c


def _cotd(deg):
    s = _sind(deg)
    if abs(s) < 1e-12:
        raise ValueError("cot_undef")
    r = deg % 180.0
    if r < 0:
        r += 180.0
    if abs(r - 45.0) < 1e-12:
        return 1.0
    if abs(r - 135.0) < 1e-12:
        return -1.0
    return _cosd(deg) / s


def _cbrt(x):
    if hasattr(math, "cbrt"):
        return math.cbrt(x)
    return math.copysign(abs(x) ** (1.0 / 3.0), x)


def _root(n, x):
    if n == 0:
        raise ValueError("root_zero")
    if x == 0:
        if n < 0:
            raise ValueError("div0")
        return 0.0
    if x > 0:
        inv = 1.0 / n
        if abs(inv) > MAX_EXP:
            raise ValueError("pow_bounds")
        est = inv * math.log10(x)
        if est > 15.5:
            raise ValueError("pow_overflow")
        if est < -300:
            raise ValueError("pow_underflow")
        if n == 3.0:
            return _cbrt(x)
        return x ** inv
    # x < 0: chỉ hợp lệ khi n là số nguyên lẻ
    if not float(n).is_integer():
        raise ValueError("complex")
    ni = int(round(n))
    if ni % 2 == 0:
        raise ValueError("complex")
    if ni == 3:
        return _cbrt(x)
    return -((-x) ** (1.0 / ni))


def _call_func(name, args):
    n = len(args)
    if name == "sqrt":
        if n != 1 or args[0] < 0:
            raise ValueError("domain")
        return math.sqrt(args[0])
    if name == "cbrt":
        if n != 1:
            raise ValueError("arity")
        return _cbrt(args[0])
    if name == "root":
        if n != 2:
            raise ValueError("arity")
        return _root(args[0], args[1])
    if name == "abs":
        if n != 1:
            raise ValueError("arity")
        return abs(args[0])
    if name == "sin":
        if n != 1:
            raise ValueError("arity")
        return math.sin(args[0])
    if name == "cos":
        if n != 1:
            raise ValueError("arity")
        return math.cos(args[0])
    if name == "tan":
        if n != 1 or abs(math.cos(args[0])) < 1e-12:
            raise ValueError("tan_undef")
        return math.tan(args[0])
    if name == "cot":
        if n != 1 or abs(math.sin(args[0])) < 1e-12:
            raise ValueError("cot_undef")
        return math.cos(args[0]) / math.sin(args[0])
    if name == "sind":
        if n != 1:
            raise ValueError("arity")
        return _sind(args[0])
    if name == "cosd":
        if n != 1:
            raise ValueError("arity")
        return _cosd(args[0])
    if name == "tand":
        if n != 1:
            raise ValueError("arity")
        return _tand(args[0])
    if name == "cotd":
        if n != 1:
            raise ValueError("arity")
        return _cotd(args[0])
    if name == "asin":
        if n != 1 or args[0] < -1.0 or args[0] > 1.0:
            raise ValueError("domain")
        return math.asin(args[0])
    if name == "acos":
        if n != 1 or args[0] < -1.0 or args[0] > 1.0:
            raise ValueError("domain")
        return math.acos(args[0])
    if name == "atan":
        if n != 1:
            raise ValueError("arity")
        return math.atan(args[0])
    if name == "log":
        if n == 1:
            if args[0] <= 0:
                raise ValueError("domain")
            return math.log10(args[0])
        if n == 2:
            x, base = args[0], args[1]
            if x <= 0 or base <= 0 or abs(base - 1.0) < 1e-12:
                raise ValueError("domain")
            return math.log(x) / math.log(base)
        raise ValueError("arity")
    if name == "lg":
        if n != 1 or args[0] <= 0:
            raise ValueError("domain")
        return math.log10(args[0])
    if name == "ln":
        if n != 1 or args[0] <= 0:
            raise ValueError("domain")
        return math.log(args[0])
    if name == "exp":
        if n != 1 or args[0] > 35:
            raise ValueError("exp_bounds")
        return math.exp(args[0])
    if name == "factorial":
        if n != 1 or not float(args[0]).is_integer():
            raise ValueError("int_required")
        ni = int(round(args[0]))
        if ni < 0 or ni > 20:
            raise ValueError("fact_bounds")
        return float(math.factorial(ni))
    if name == "comb":
        if n != 2 or not float(args[0]).is_integer() or not float(args[1]).is_integer():
            raise ValueError("int_required")
        ni, ki = int(round(args[0])), int(round(args[1]))
        if ki < 0 or ni < 0 or ki > ni or ni > 60:
            raise ValueError("comb_bounds")
        return float(math.comb(ni, ki))
    if name == "perm":
        if n != 2 or not float(args[0]).is_integer() or not float(args[1]).is_integer():
            raise ValueError("int_required")
        ni, ki = int(round(args[0])), int(round(args[1]))
        if ki < 0 or ni < 0 or ki > ni or ni > 20:
            raise ValueError("perm_bounds")
        return float(math.perm(ni, ki))
    raise ValueError("disallowed_func")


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
    state = {"nodes": 0, "has_binop": False, "has_call": False, "pow_count": 0}

    def visit(node, depth, in_pow=False):
        if depth > MAX_AST_DEPTH:
            raise ValueError("depth")
        state["nodes"] += 1
        if state["nodes"] > MAX_AST_NODES:
            raise ValueError("nodes")

        if isinstance(node, ast.Expression):
            return visit(node.body, depth + 1, in_pow=in_pow)

        if isinstance(node, ast.Constant):
            val = node.value
            if isinstance(val, bool) or not isinstance(val, (int, float)):
                raise ValueError("const")
            fval = float(val)
            if not math.isfinite(fval) or abs(fval) > MAX_RESULT:
                raise ValueError("range")
            return fval

        if isinstance(node, ast.Name):
            if not isinstance(node.ctx, ast.Load) or node.id not in CONSTANTS:
                raise ValueError("name")
            return CONSTANTS[node.id]

        if isinstance(node, ast.UnaryOp):
            fn = UNARY_OPS.get(type(node.op))
            if fn is None:
                raise ValueError("unary")
            res = float(fn(visit(node.operand, depth + 1, in_pow=in_pow)))
            if not math.isfinite(res) or abs(res) > MAX_RESULT:
                raise ValueError("range")
            return res

        if isinstance(node, ast.BinOp):
            fn = BIN_OPS.get(type(node.op))
            if fn is None:
                raise ValueError("binop")
            state["has_binop"] = True
            if isinstance(node.op, ast.Pow):
                if in_pow:
                    raise ValueError("chained_pow")
                state["pow_count"] += 1
                if state["pow_count"] > MAX_POW_OPS:
                    raise ValueError("pow_count")
                left = visit(node.left, depth + 1, in_pow=True)
                right = visit(node.right, depth + 1, in_pow=True)
            else:
                left = visit(node.left, depth + 1, in_pow=in_pow)
                right = visit(node.right, depth + 1, in_pow=in_pow)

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
                if abs(left) > 0:
                    log10_est = right * math.log10(abs(left))
                    if log10_est > 15.5:
                        raise ValueError("pow_overflow")
                    if log10_est < -300:
                        raise ValueError("pow_underflow")
            res = fn(left, right)
            if isinstance(res, (bool, complex)):
                raise ValueError("type")
            fres = float(res)
            if not math.isfinite(fres) or abs(fres) > MAX_RESULT:
                raise ValueError("range")
            return fres

        if isinstance(node, ast.Call):
            if not isinstance(node.func, ast.Name) or node.keywords:
                raise ValueError("call")
            fn_name = node.func.id
            if fn_name not in ALLOWED_FUNCS:
                raise ValueError("disallowed_func")
            state["has_call"] = True
            args = [visit(arg, depth + 1, in_pow=in_pow) for arg in node.args]
            res = _call_func(fn_name, args)
            if isinstance(res, (bool, complex)):
                raise ValueError("type")
            fres = float(res)
            if not math.isfinite(fres) or abs(fres) > MAX_RESULT:
                raise ValueError("range")
            return fres

        raise ValueError("disallowed")

    val = visit(tree, 0)
    if not (state["has_binop"] or state["has_call"]):
        return None
    return val


def _extract_balanced(s, idx, open_ch, close_ch):
    if idx >= len(s) or s[idx] != open_ch:
        return None
    depth = 0
    for i in range(idx, len(s)):
        if s[i] == open_ch:
            depth += 1
        elif s[i] == close_ch:
            depth -= 1
            if depth == 0:
                return s[idx + 1:i], i + 1
    return None


def _normalize_commas(s):
    """Đổi dấu phẩy thập phân VN thành dấu chấm; giữ nguyên dấu phẩy ngăn tham số hàm."""
    out = []
    paren_stack = []
    # Đếm trước số dấu phẩy cùng cấp trong mỗi lời gọi hàm 2 tham số để xử lý root(3,27) vs root(3, 2,5)
    n = len(s)
    i = 0
    while i < n:
        ch = s[i]
        if ch == "(":
            # Tìm tên hàm đứng ngay trước '('
            j = len(out) - 1
            while j >= 0 and out[j].isspace():
                j -= 1
            k = j
            while k >= 0 and (out[k].isalpha() or out[k] == "_"):
                k -= 1
            fn_name = "".join(out[k + 1:j + 1]).lower()
            # Đếm số dấu phẩy cấp 0 bên trong cặp ngoặc này
            bal = _extract_balanced(s, i, "(", ")")
            comma_count = 0
            if bal is not None:
                inner = bal[0]
                d = 0
                for c2 in inner:
                    if c2 in "({":
                        d += 1
                    elif c2 in ")}":
                        d -= 1
                    elif c2 == "," and d == 0:
                        comma_count += 1
            paren_stack.append((fn_name, comma_count))
            out.append(ch)
            i += 1
            continue
        if ch == ")":
            if paren_stack:
                paren_stack.pop()
            out.append(ch)
            i += 1
            continue
        if ch == ",":
            prev_is_digit = i > 0 and s[i - 1].isdigit()
            next_is_digit = i + 1 < n and s[i + 1].isdigit()
            next_is_space = i + 1 < n and s[i + 1].isspace()
            if not paren_stack:
                if prev_is_digit and next_is_digit:
                    out.append(".")
                    i += 1
                    continue
                return None
            fn_name, comma_count = paren_stack[-1]
            if next_is_space:
                out.append(",")
                i += 1
                continue
            if fn_name in TWO_ARG_ONLY_FUNCS and comma_count == 1:
                out.append(",")
                i += 1
                continue
            if prev_is_digit and next_is_digit:
                out.append(".")
                i += 1
                continue
            return None
        out.append(ch)
        i += 1
    return "".join(out)


def _replace_fracs(s):
    out = []
    i = 0
    n = len(s)
    while i < n:
        if s.startswith("\\frac", i) and (i + 5 >= n or not s[i + 5].isalpha()):
            j = i + 5
            while j < n and s[j].isspace():
                j += 1
            num_res = _extract_balanced(s, j, "{", "}")
            if num_res is not None:
                num, j2 = num_res
                while j2 < n and s[j2].isspace():
                    j2 += 1
                den_res = _extract_balanced(s, j2, "{", "}")
                if den_res is not None:
                    den, j3 = den_res
                    out.append(f"(({num})/({den}))")
                    i = j3
                    continue
        out.append(s[i])
        i += 1
    return "".join(out)


def _replace_sqrts(s):
    out = []
    i = 0
    n = len(s)
    while i < n:
        if s.startswith("\\sqrt", i) and (i + 5 >= n or not s[i + 5].isalpha()):
            j = i + 5
            while j < n and s[j].isspace():
                j += 1
            if j < n and s[j] == "[":
                idx_res = _extract_balanced(s, j, "[", "]")
                if idx_res is not None:
                    deg, j2 = idx_res
                    while j2 < n and s[j2].isspace():
                        j2 += 1
                    rad_res = _extract_balanced(s, j2, "{", "}")
                    if rad_res is not None:
                        rad, j3 = rad_res
                        out.append(f"root(({deg}), ({rad}))")
                        i = j3
                        continue
            rad_res = _extract_balanced(s, j, "{", "}")
            if rad_res is not None:
                rad, j2 = rad_res
                out.append(f"sqrt({rad})")
                i = j2
                continue
            m_atom = re.match(r"(\d+(?:\.\d+)?)", s[j:])
            if m_atom:
                out.append(f"sqrt({m_atom.group(1)})")
                i = j + m_atom.end()
                continue
        out.append(s[i])
        i += 1
    return "".join(out)


def _replace_omml_roots(s):
    out = []
    i = 0
    n = len(s)
    while i < n:
        if (
            s[i:i + 4].lower() == "root"
            and (i == 0 or not s[i - 1].isalpha())
            and (i + 4 < n and (s[i + 4] == "(" or s[i + 4].isspace()))
        ):
            j = i + 4
            while j < n and s[j].isspace():
                j += 1
            first = _extract_balanced(s, j, "(", ")")
            if first is not None:
                deg, j2 = first
                j2_ws = j2
                while j2_ws < n and s[j2_ws].isspace():
                    j2_ws += 1
                second = _extract_balanced(s, j2_ws, "(", ")")
                if second is not None:
                    rad, j3 = second
                    out.append(f"root(({deg}), ({rad}))")
                    i = j3
                    continue
        out.append(s[i])
        i += 1
    return "".join(out)


def _replace_braced_powers(s):
    out = []
    i = 0
    n = len(s)
    while i < n:
        if s[i] == "^":
            j = i + 1
            while j < n and s[j].isspace():
                j += 1
            br = _extract_balanced(s, j, "{", "}")
            if br is not None:
                exp_inner, j2 = br
                out.append(f"**({exp_inner})")
                i = j2
                continue
        out.append(s[i])
        i += 1
    return "".join(out)


def _replace_subscript_logs(s):
    out = []
    i = 0
    n = len(s)
    while i < n:
        if (
            s[i:i + 4].lower() == "log_"
            and (i == 0 or not s[i - 1].isalpha())
        ):
            j = i + 4
            base = None
            j_after_base = j
            if j < n and s[j] == "{":
                br = _extract_balanced(s, j, "{", "}")
                if br is not None:
                    base, j_after_base = br
            else:
                m_base = re.match(r"(\d+(?:\.\d+)?|pi\b|e\b)", s[j:])
                if m_base:
                    base = m_base.group(1)
                    j_after_base = j + m_base.end()
            if base is not None:
                j2 = j_after_base
                while j2 < n and s[j2].isspace():
                    j2 += 1
                if j2 < n and s[j2] == "(":
                    arg_res = _extract_balanced(s, j2, "(", ")")
                    if arg_res is not None:
                        arg, j3 = arg_res
                        out.append(f"log(({arg}), ({base}))")
                        i = j3
                        continue
                elif j2 > j_after_base:
                    m_arg = re.match(
                        r"((?:\d+(?:\.\d+)?|pi\b|e\b)(?:\s*(?:\^|\*\*)\s*(?:\([^()]+\)|[-+]?\d+(?:\.\d+)?))?)",
                        s[j2:],
                    )
                    if m_arg:
                        arg = m_arg.group(1)
                        out.append(f"log(({arg}), ({base}))")
                        i = j2 + m_arg.end()
                        continue
        out.append(s[i])
        i += 1
    return "".join(out)


def _replace_paren_factorials(s):
    for _ in range(8):
        idx = s.find(")!")
        if idx < 0:
            break
        depth = 0
        start = -1
        for k in range(idx, -1, -1):
            if s[k] == ")":
                depth += 1
            elif s[k] == "(":
                depth -= 1
                if depth == 0:
                    start = k
                    break
        if start < 0:
            break
        inner = s[start + 1:idx]
        s = s[:start] + f"factorial({inner})" + s[idx + 2:]
    return s


def _normalize_expr(raw):
    s = str(raw or "").strip()
    if not s:
        return None
    if s.startswith("$") and s.endswith("$") and len(s) >= 2:
        s = s[1:-1].strip()
    if not s or "$" in s:
        return None
    if YEAR_RANGE_RE.search(s):
        return None
    if THOUSAND_SEP_RE.search(s):
        return None
    # Tránh hiểu nhầm biến đại số "3x - 5", "sin(x)" thành phép nhân
    if re.search(r"\d\s*[xX]\s*(?:[+\-−–*/=]|$)", s) or re.search(r"(?:^|[+\-−–*/(,{|])\s*[xX](?!\w)", s):
        return None

    # Ký hiệu độ LaTeX trước khi chuyển ^{...}
    s = re.sub(r"\^\s*\{\s*\\circ\s*\}|\^\s*\\circ|\\circ", "°", s)

    # Dấu phẩy thập phân VN vs dấu phẩy tham số hàm
    s = _normalize_commas(s)
    if s is None:
        return None

    # Ký hiệu cơ bản & lệnh LaTeX
    s = s.replace("−", "-").replace("–", "-")
    s = re.sub(r"\\left\s*\(", "(", s)
    s = re.sub(r"\\right\s*\)", ")", s)
    s = re.sub(r"\\left\s*\[", "(", s)
    s = re.sub(r"\\right\s*\]", ")", s)
    s = re.sub(r"\\left\s*\|", "|", s)
    s = re.sub(r"\\right\s*\|", "|", s)
    s = re.sub(r"\\[dt]frac(?![a-zA-Z])", r"\\frac", s)
    s = re.sub(r"\\(?:cdot|times)(?![a-zA-Z])", "*", s)
    s = re.sub(r"\\div(?![a-zA-Z])", "/", s)
    s = re.sub(r"\\pi(?![a-zA-Z])", "pi", s)
    s = s.replace("π", "pi").replace("×", "*").replace("÷", "/")
    s = re.sub(r"\\(?:,|;|:|!|quad|qquad|\s)", " ", s)
    s = re.sub(r"\\arcsin(?![a-zA-Z])", "asin", s)
    s = re.sub(r"\\arccos(?![a-zA-Z])", "acos", s)
    s = re.sub(r"\\arctan(?![a-zA-Z])", "atan", s)
    s = re.sub(r"\\(sin|cos|tan|cot|ln|log|lg|exp)(?![a-zA-Z])", r"\1", s)
    s = re.sub(r"(?<=[\d\)])\s*[xX]\s*(?=[\d\(])", "*", s)

    # Tổ hợp & chỉnh hợp trước khi chuyển ^{...}
    s = re.sub(r"(?<![A-Za-z])C_\{?(\d+)\}?\s*\^\s*\{?(\d+)\}?", r"comb(\1, \2)", s)
    s = re.sub(r"(?<![A-Za-z])C\^\{?(\d+)\}?\s*_\s*\{?(\d+)\}?", r"comb(\2, \1)", s)
    s = re.sub(r"(?<![A-Za-z])A_\{?(\d+)\}?\s*\^\s*\{?(\d+)\}?", r"perm(\1, \2)", s)
    s = re.sub(r"(?<![A-Za-z])A\^\{?(\d+)\}?\s*_\s*\{?(\d+)\}?", r"perm(\2, \1)", s)

    # Chuyển đổi đệ quy cân bằng cho \frac, \sqrt, OMML root, ^{...}, log_{base}
    for _ in range(24):
        prev = s
        s = _replace_fracs(s)
        s = _replace_sqrts(s)
        s = _replace_omml_roots(s)
        s = re.sub(r"∛\(([^()]+)\)", r"cbrt(\1)", s)
        s = re.sub(r"∛([-+]?\d+(?:\.\d+)?)", r"cbrt(\1)", s)
        s = re.sub(r"√\(([^()]+)\)", r"sqrt(\1)", s)
        s = re.sub(r"√(\d+(?:\.\d+)?)", r"sqrt(\1)", s)
        s = _replace_braced_powers(s)
        s = _replace_subscript_logs(s)
        if s == prev:
            break

    s = s.replace("^", "**")
    # Hỗ trợ log_2 8 sau khi ^ đã thành **
    s = _replace_subscript_logs(s)

    # Dấu chấm / chấm giữa trong ký hiệu khoa học (vd 3.10**8, 1.6.10**(-19)), KHÔNG đổi 3.10 thường
    s = re.sub(r"(?<=[\d\)])\s*[.·∙]\s*(?=10\s*\*\*)", "*", s)
    s = s.replace("·", "*").replace("∙", "*")

    # Lượng giác theo độ (giữ cân bằng ngoặc ngoài)
    s = re.sub(r"(?<![a-zA-Z])(sin|cos|tan|cot)\s*\(\s*([-+]?\d+(?:\.\d+)?)\s*°\s*\)", r"\1d(\2)", s)
    s = re.sub(r"(?<![a-zA-Z])(sin|cos|tan|cot)\s+([-+]?\d+(?:\.\d+)?)\s*°", r"\1d(\2)", s)
    s = re.sub(r"(?<![a-zA-Z])(sin|cos|tan|cot)([-+]?\d+(?:\.\d+)?)\s*°", r"\1d(\2)", s)

    # Hàm viết không ngoặc đơn giản (vd ln e**2, cos pi, log 100)
    s = re.sub(
        r"(?<![a-zA-Z])(sin|cos|tan|cot|ln|lg|log)\s+"
        r"(e(?:\*\*(?:\([^()]+\)|[-+]?\d+(?:\.\d+)?))?|pi(?:/\d+(?:\.\d+)?)?|\d+(?:\.\d+)?)(?!\s*[°(])",
        r"\1(\2)",
        s,
    )

    # Giai thừa
    s = re.sub(r"(?<![.\w])(\d+)!(?!\w)", r"factorial(\1)", s)
    s = _replace_paren_factorials(s)

    # Giá trị tuyệt đối |expr| (không lồng)
    if "|" in s:
        if s.count("|") % 2 != 0:
            return None
        s = re.sub(r"\|([^|]+)\|", r"abs(\1)", s)
        if "|" in s:
            return None

    # Nhân ẩn an toàn (bảo vệ ký hiệu khoa học 1.6e-19)
    s = re.sub(
        r"(?<=[\d\)])\s*(?=(?:pi|sqrt|cbrt|root|abs|sind|cosd|tand|cotd|sin|cos|tan|cot|asin|acos|atan|log|lg|ln|exp|factorial|comb|perm)\b)",
        "*",
        s,
    )
    s = re.sub(r"(?<=[\d\)])\s*(?=e\b(?![+-]?\d))", "*", s)
    s = re.sub(r"(?<=\))\s*(?=e\b)", "*", s)
    s = re.sub(r"(?<=\d)\s+(?=e\b)", "*", s)
    s = re.sub(r"(?<=\d)\s*(?=\()", "*", s)
    s = re.sub(r"(?<=\))\s*(?=[\d\(])", "*", s)
    s = re.sub(
        r"(?<=\bpi)\s*(?=[\d\(]|(?:pi|e|sqrt|cbrt|root|abs|sind|cosd|tand|cotd|sin|cos|tan|cot|asin|acos|atan|log|lg|ln|exp|factorial|comb|perm)\b)",
        "*",
        s,
    )

    # Kiểm tra ký tự và định danh whitelist trước khi đưa vào ast.parse
    if not re.fullmatch(r"[A-Za-z0-9\s.\+\-\*\/\%\(\),]+", s):
        return None
    for wm in re.finditer(r"[A-Za-z]+", s):
        tok = wm.group(0)
        if tok in ("e", "E") and wm.start() > 0 and s[wm.start() - 1].isdigit():
            if wm.end() < len(s) and re.match(r"[+-]?\d", s[wm.end():]):
                continue
        if tok not in ALLOWED_NAMES:
            return None
    return s


def safe_eval(expr):
    normalized = _normalize_expr(expr)
    if not normalized:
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
    # Biến chữ cái đơn dính liền sau biểu thức (vd "(2+3)y")
    if re.match(r"[a-zA-Z](?![a-zA-Z])", content[end_idx:]):
        return True
    rest = content[end_idx:].lstrip(" \t")
    if rest and rest[0] in TRUNC_TAIL_CHARS:
        return True
    return False


def _scan_expr(text, start):
    """Quét biểu thức toán/vật lí hợp lệ từ vị trí start, dừng sạch trước chữ thường."""
    n = len(text)
    limit = min(n, start + MAX_EXPR_LEN)
    i = start
    in_dollar = False
    if i < limit and text[i] == "$":
        in_dollar = True
        i += 1
        while i < limit and text[i].isspace():
            i += 1
    expr_start = i

    paren_depth = 0
    brace_depth = 0
    bracket_depth = 0
    abs_open = False
    last_valid_end = -1
    last_kind = ""  # "atom", "op", "open", "fn"
    saw_sqrt_cmd = False

    while i < limit:
        ch = text[i]
        if ch in "\r\n":
            break
        if ch == "$":
            if in_dollar:
                i += 1
            break
        if ch in " \t":
            i += 1
            continue

        # Lệnh LaTeX
        if ch == "\\":
            m = SCAN_LATEX_RE.match(text, i)
            if not m or m.end() > limit:
                break
            tok = m.group(0)
            i = m.end()
            if tok.startswith("\\left"):
                dch = tok[-1]
                if dch == "(":
                    paren_depth += 1
                elif dch == "[":
                    bracket_depth += 1
                elif dch == "|":
                    abs_open = True
                last_kind = "open"
                saw_sqrt_cmd = False
            elif tok.startswith("\\right"):
                dch = tok[-1]
                if dch == ")":
                    if paren_depth == 0:
                        break
                    paren_depth -= 1
                elif dch == "]":
                    if bracket_depth == 0:
                        break
                    bracket_depth -= 1
                elif dch == "|":
                    if not abs_open:
                        break
                    abs_open = False
                last_kind = "atom"
                saw_sqrt_cmd = False
            elif tok in ("\\cdot", "\\times", "\\div"):
                last_kind = "op"
                saw_sqrt_cmd = False
            elif tok in ("\\pi", "\\circ"):
                last_kind = "atom"
                saw_sqrt_cmd = False
            elif tok == "\\sqrt":
                last_kind = "fn"
                saw_sqrt_cmd = True
            elif tok in ("\\,", "\\;", "\\:", "\\!", "\\ ", "\\quad", "\\qquad"):
                pass
            else:
                last_kind = "fn"
                saw_sqrt_cmd = False
            if paren_depth == 0 and brace_depth == 0 and bracket_depth == 0 and not abs_open and last_kind == "atom":
                last_valid_end = i
            continue

        # Số
        if ch.isdigit():
            m = SCAN_NUM_RE.match(text, i)
            if not m or m.end() > limit:
                break
            i = m.end()
            last_kind = "atom"
            saw_sqrt_cmd = False
            if paren_depth == 0 and brace_depth == 0 and bracket_depth == 0 and not abs_open:
                last_valid_end = i
            continue

        # Chấm thập phân trước chữ số hoặc chấm nhân khoa học
        if ch == "." and i + 1 < limit and text[i + 1].isdigit():
            i += 1
            last_kind = "op"
            continue

        # Dấu phẩy: cho phép trong ngoặc đơn (tham số hàm)
        if ch == ",":
            if paren_depth > 0:
                i += 1
                last_kind = "op"
                continue
            break

        # Nhóm ngoặc / thanh tuyệt đối
        if ch == "(":
            paren_depth += 1
            i += 1
            last_kind = "open"
            saw_sqrt_cmd = False
            continue
        if ch == ")":
            if paren_depth == 0:
                break
            paren_depth -= 1
            i += 1
            last_kind = "atom"
            if paren_depth == 0 and brace_depth == 0 and bracket_depth == 0 and not abs_open:
                last_valid_end = i
            continue
        if ch == "{":
            brace_depth += 1
            i += 1
            last_kind = "open"
            saw_sqrt_cmd = False
            continue
        if ch == "}":
            if brace_depth == 0:
                break
            brace_depth -= 1
            i += 1
            last_kind = "atom"
            if paren_depth == 0 and brace_depth == 0 and bracket_depth == 0 and not abs_open:
                last_valid_end = i
            continue
        if ch == "[":
            if not saw_sqrt_cmd:
                break
            bracket_depth += 1
            i += 1
            last_kind = "open"
            saw_sqrt_cmd = False
            continue
        if ch == "]":
            if bracket_depth == 0:
                break
            bracket_depth -= 1
            i += 1
            last_kind = "fn"
            continue
        if ch == "|":
            abs_open = not abs_open
            i += 1
            last_kind = "open" if abs_open else "atom"
            if paren_depth == 0 and brace_depth == 0 and bracket_depth == 0 and not abs_open:
                last_valid_end = i
            continue

        # Toán tử & ký hiệu hậu tố
        if ch in "+-−–*/%×÷^_·∙":
            i += 1
            last_kind = "op"
            saw_sqrt_cmd = False
            continue
        if ch in "!°":
            i += 1
            last_kind = "atom"
            if paren_depth == 0 and brace_depth == 0 and bracket_depth == 0 and not abs_open:
                last_valid_end = i
            continue
        if ch in "π":
            i += 1
            last_kind = "atom"
            if paren_depth == 0 and brace_depth == 0 and bracket_depth == 0 and not abs_open:
                last_valid_end = i
            continue
        if ch in "√∛":
            i += 1
            last_kind = "fn"
            continue

        # Tổ hợp C_n^k, A_n^k
        m_comb = SCAN_COMB_RE.match(text, i)
        if m_comb and (i == expr_start or not text[i - 1].isalpha()):
            i = m_comb.end()
            last_kind = "fn"
            continue

        # Hàm toán học & pi
        m_word = SCAN_WORD_RE.match(text, i)
        if m_word and m_word.end() <= limit:
            w = m_word.group(0).lower()
            i = m_word.end()
            last_kind = "atom" if w == "pi" else "fn"
            if paren_depth == 0 and brace_depth == 0 and bracket_depth == 0 and not abs_open and last_kind == "atom":
                last_valid_end = i
            continue

        # Hằng số e trong ngữ cảnh toán học
        m_e = SCAN_E_RE.match(text, i)
        if m_e and (last_kind in ("open", "op", "fn", "") or (i + 1 < limit and text[i + 1] in "^*")):
            i = m_e.end()
            last_kind = "atom"
            if paren_depth == 0 and brace_depth == 0 and bracket_depth == 0 and not abs_open:
                last_valid_end = i
            continue

        # Chữ x/X đơn lẻ (để hỗ trợ "2 x 3" và bắt "3x - 5" để loại bỏ an toàn)
        m_x = SCAN_X_RE.match(text, i)
        if m_x:
            i = m_x.end()
            last_kind = "op"
            continue

        break

    if last_valid_end <= expr_start:
        return None
    expr = text[expr_start:last_valid_end].strip()
    end_idx = last_valid_end
    if in_dollar:
        j = end_idx
        while j < n and text[j].isspace():
            j += 1
        if j < n and text[j] == "$":
            end_idx = j + 1
    return expr, end_idx


def _find_after_cue(sub):
    for m in EXPR_START_RE.finditer(sub):
        if m.start() > 40:
            break
        gap = sub[:m.start()]
        if GAP_FORBIDDEN_RE.search(gap):
            return None
        if GAP_COND_WORD_RE.search(gap):
            return None
        res = _scan_expr(sub, m.start())
        if not res:
            continue
        expr, end_idx = res
        # Tránh bắt "+ 2 + 3" đứng sau biến đơn lẻ "a + 2 + 3"
        if expr and expr[0] in "+-−–" and re.search(r"(?:^|\W)[a-zA-Z]\s*$", gap):
            return None
        return expr, end_idx
    return None


def extract_expression(content):
    for cm in CUE_RE.finditer(content):
        cue_txt = cm.group(0).lower()
        if cue_txt == "tính" and _is_excluded_tinh(content, cm.start(), cm.end()):
            continue
        sub = content[cm.end():]
        found = _find_after_cue(sub)
        if not found:
            continue
        expr, rel_end = found
        end_idx = cm.end() + rel_end
        if _is_truncated(content, end_idx):
            return None, "biểu thức quá dài hoặc bị cắt"
        if YEAR_RANGE_RE.search(expr):
            return None, "không phải phép tính"
        if not HAS_OP.search(expr):
            continue
        return expr, None

    stripped = content.lstrip()
    if YEAR_RANGE_RE.match(stripped):
        return None, "không phải phép tính"
    lead_ws = len(content) - len(stripped)
    if not EXPR_START_RE.match(stripped):
        return None, "không tìm thấy biểu thức tính"
    found = _scan_expr(content, lead_ws)
    if not found:
        return None, "không tìm thấy biểu thức tính"
    expr, end_idx = found
    if _is_truncated(content, end_idx):
        return None, "biểu thức quá dài hoặc bị cắt"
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

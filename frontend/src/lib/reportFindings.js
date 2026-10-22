export const SEVERITY_RANK = { blocker: 3, error: 3, review: 2, warning: 2, hint: 1, info: 0, ok: -1 };
export const getSeverityRank = (sev) => SEVERITY_RANK[sev] ?? 0;

export function isAffirmativeFinding(f) {
  if (!f) return false;
  if (f.category === "khong_kem_dap_an" || f.severity === "info") return true;
  if (f.severity === "review" || f.severity === "warning" || f.severity === "blocker" || f.severity === "error") return false;
  if (f.category === "thuat_ngu_khong_chuan_sgk") return false;
  if (f.severity === "ok") return true;
  if (f.category === "dap_an_dung") return true;
  return false;
}

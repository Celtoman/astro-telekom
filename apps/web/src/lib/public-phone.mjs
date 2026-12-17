// Only change the prefix of complete toll-free numbers in public copy.
export function publicPhoneText(value) {
  return value.replace(/(?<![\d+])\+?7(?=[ \u00a0\u202f(−–‑-]*800[ \u00a0\u202f)−–‑-]*\d{3}[ \u00a0\u202f−–‑-]*\d{2}[ \u00a0\u202f−–‑-]*\d{2}(?!\d))/gu, '8');
}

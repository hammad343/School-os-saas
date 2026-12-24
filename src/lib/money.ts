/**
 * money.ts — shared amount parsing. Amounts are INTEGER PKR (rupees,
 * never floats) — see CONTRACT rule 1. All fee/payroll math goes through
 * src/lib/math.ts; this file only parses user input into integer PKR.
 */

/** Rupees input (number or string, e.g. 5000 or "5,000") → integer PKR. Returns null when not a positive whole amount. */
export function parseRsAmount(value: unknown): number | null {
  if (typeof value === "number") {
    // LOW (v8 review): 0.5 used to pass the positive check and floor to
    // Rs 0, allowing a Rs 0 receipt. Only positive whole rupees count.
    if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) return null;
    return value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim().replace(/,/g, "");
    if (!/^\d+$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return n > 0 ? n : null;
  }
  return null;
}

/** Optional amount (0 allowed, e.g. a fine of 0). Returns null when invalid. */
export function parseRsAmountOrZero(value: unknown): number | null {
  if (value === 0 || value === "0") return 0;
  return parseRsAmount(value);
}

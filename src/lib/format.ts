/**
 * format.ts — display formatting + Urdu labels.
 *
 * Amounts in the app are INTEGER PKR (rupees, never floats). Display is
 * always whole rupees with thousands separators, e.g. "Rs 23,065".
 */

/** Integer PKR → display string, e.g. 23065 → "Rs 23,065". */
export function formatRs(pkr: number): string {
  return `Rs ${Math.floor(pkr).toLocaleString("en-PK")}`;
}

export const ROLE_LABELS_UR: Record<string, string> = {
  principal: "پرنسپل",
  admin: "ایڈمن",
  teacher: "استاد",
  accountant: "اکاؤنٹنٹ",
  parent: "والدین",
};

export function roleUr(role: string): string {
  return ROLE_LABELS_UR[role] ?? role;
}

export const ATTENDANCE_LABELS_UR: Record<string, string> = {
  present: "حاضر",
  absent: "غیر حاضر",
  leave: "چھٹی",
  half: "آدھا دن",
};

export function attendanceUr(status: string): string {
  return ATTENDANCE_LABELS_UR[status] ?? status;
}

/** Gregorian month names in Urdu (used in report / payroll month pickers). */
export const MONTH_NAMES_UR = [
  "جنوری",
  "فروری",
  "مارچ",
  "اپریل",
  "مئی",
  "جون",
  "جولائی",
  "اگست",
  "ستمبر",
  "اکتوبر",
  "نومبر",
  "دسمبر",
];

/** "2026-12" → "دسمبر 2026". */
export function monthNameUr(month: number): string {
  return MONTH_NAMES_UR[month - 1] ?? String(month);
}

/** "2026-12-20" → "20 دسمبر 2026" (Gregorian, Urdu). Falls back to the raw string. */
export function formatDateUr(dateStr: string | null | undefined): string {
  if (!dateStr) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr);
  if (!m) return dateStr;
  const [, y, mo, d] = m;
  return `${Number(d)} ${monthNameUr(Number(mo))} ${y}`;
}

/** Mask a sensitive value for the teacher role (B-Form / DOB / address). */
export function maskSensitive(value: string | null | undefined): string {
  if (!value) return "—";
  return "****";
}

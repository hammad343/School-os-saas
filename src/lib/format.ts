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

/** School v10: role labels in English; defaults to Urdu (v9 behaviour). */
export const ROLE_LABELS_EN: Record<string, string> = {
  principal: "Principal",
  admin: "Admin",
  teacher: "Teacher",
  accountant: "Accountant",
  parent: "Parent",
};

export function roleUr(role: string, lang: "ur" | "en" = "ur"): string {
  if (lang === "en") return ROLE_LABELS_EN[role] ?? role;
  return ROLE_LABELS_UR[role] ?? role;
}

export const ATTENDANCE_LABELS_UR: Record<string, string> = {
  present: "حاضر",
  absent: "غیر حاضر",
  leave: "چھٹی",
  half: "آدھا دن",
};

/** School v10: attendance labels in English; defaults to Urdu. */
export const ATTENDANCE_LABELS_EN: Record<string, string> = {
  present: "Present",
  absent: "Absent",
  leave: "Leave",
  half: "Half day",
};

export function attendanceUr(status: string, lang: "ur" | "en" = "ur"): string {
  if (lang === "en") return ATTENDANCE_LABELS_EN[status] ?? status;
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
export function monthNameUr(month: number, lang: "ur" | "en" = "ur"): string {
  if (lang === "en") return MONTH_NAMES_EN[month - 1] ?? String(month);
  return MONTH_NAMES_UR[month - 1] ?? String(month);
}

/** Gregorian month names in English (School v10). */
export const MONTH_NAMES_EN = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** "2026-12-20" → "20 دسمبر 2026" (Gregorian, Urdu). Falls back to the raw string. */
export function formatDateUr(dateStr: string | null | undefined, lang: "ur" | "en" = "ur"): string {
  if (!dateStr) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr);
  if (!m) return dateStr;
  const [, y, mo, d] = m;
  return `${Number(d)} ${monthNameUr(Number(mo), lang)} ${y}`;
}

/** Mask a sensitive value for the teacher role (B-Form / DOB / address). */
export function maskSensitive(value: string | null | undefined): string {
  if (!value) return "—";
  return "****";
}

// School OS — Hijri + Gregorian date formatting (Urdu).
// Uses Intl with the Islamic calendar; falls back to Gregorian text if the
// runtime lacks full ICU data.

import { eq } from "drizzle-orm";
import type { Db } from "@/db";
import { schools } from "@/db/schema";

export function formatGregorian(dateStr: string): string {
  try {
    return new Intl.DateTimeFormat("ur-PK", {
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(new Date(dateStr + "T00:00:00"));
  } catch {
    return dateStr;
  }
}

/** School v10: Hijri date in the UI language; defaults to Urdu (v9 behaviour). */
export function formatHijri(dateStr: string, lang: "ur" | "en" = "ur"): string {
  try {
    return new Intl.DateTimeFormat(lang === "en" ? "en-u-ca-islamic" : "ur-PK-u-ca-islamic", {
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(new Date(dateStr + "T00:00:00"));
  } catch {
    return "";
  }
}

export function todayStr(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function currentMonth(): string {
  return todayStr().slice(0, 7); // YYYY-MM
}

// ---------------------------------------------------------------------------
// P2: per-school timezone (spec §23; Madrasa pattern). `schools.timezone`
// was added in migration 0001 but NOTHING read it — every date above
// used server local time, so a school in another timezone got the wrong
// "today" (and the wrong fee month) around midnight. Every server-side
// date default must go through `todayForSchool()` /
// `currentMonthForSchool()` instead of `todayStr()` / `currentMonth()`.
//
// Client-side `new Date()` calls in pages (calendar pickers etc.) are
// the user's own browser time and are out of scope here.
// ---------------------------------------------------------------------------

/** Default when a school has no timezone stored (or an invalid one). */
export const DEFAULT_TIMEZONE = "Asia/Karachi";

/** Is this a real IANA timezone name? (Intl throws for an unknown one.) */
export function isValidTimezone(value: unknown): value is string {
  if (typeof value !== "string" || !value) return false;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Today as "YYYY-MM-DD" in the given IANA timezone (not server time). */
export function todayInTimezone(timezone: string, now = new Date()): string {
  const tz = isValidTimezone(timezone) ? timezone : DEFAULT_TIMEZONE;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Current month as "YYYY-MM" in the given IANA timezone. */
export function currentMonthInTimezone(timezone: string, now = new Date()): string {
  return todayInTimezone(timezone, now).slice(0, 7);
}

/** The school's stored timezone, or the default when missing/invalid. */
export async function getSchoolTimezone(db: Db, schoolId: number): Promise<string> {
  const [row] = await db.select({ timezone: schools.timezone }).from(schools).where(eq(schools.id, schoolId)).limit(1);
  return isValidTimezone(row?.timezone) ? row.timezone : DEFAULT_TIMEZONE;
}

/**
 * Set a school's timezone (M16 — admin create/edit). Rejects anything
 * that is not a real IANA name, so a typo can never silently fall back
 * to Asia/Karachi while the admin thinks another zone is set. The
 * column default stays Asia/Karachi — a school with no explicit value
 * keeps it.
 */
export async function setSchoolTimezone(db: Db, schoolId: number, timezone: string): Promise<string> {
  if (!isValidTimezone(timezone)) {
    throw new Error("Timezone درست نہیں ہے — درست IANA ٹائم زون لکھیں (مثلاً Asia/Karachi)۔");
  }
  const updated = await db
    .update(schools)
    .set({ timezone, updatedAt: new Date() })
    .where(eq(schools.id, schoolId))
    .returning({ id: schools.id });
  if (updated.length === 0) throw new Error("School nahi mili.");
  return timezone;
}

/** Today in the school's timezone. */
export async function todayForSchool(db: Db, schoolId: number, now = new Date()): Promise<string> {
  return todayInTimezone(await getSchoolTimezone(db, schoolId), now);
}

/** Current month in the school's timezone. */
export async function currentMonthForSchool(db: Db, schoolId: number, now = new Date()): Promise<string> {
  return currentMonthInTimezone(await getSchoolTimezone(db, schoolId), now);
}

export function monthLabel(month: string): string {
  // "2026-12" -> "دسمبر 2026"
  const [y, m] = month.split("-");
  try {
    return new Intl.DateTimeFormat("ur-PK", {
      month: "long",
      year: "numeric",
    }).format(new Date(Number(y), Number(m) - 1, 1));
  } catch {
    return month;
  }
}

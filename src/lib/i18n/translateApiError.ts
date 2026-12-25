/**
 * i18n — client-side translation of API error strings (School v10).
 *
 * The server keeps returning the Urdu message (no route churn, no
 * behaviour change). The client translates it before showing it, using
 * the shared error table in `./dict/errors` (exact Urdu string →
 * English). Unknown messages pass through in Urdu — never worse than
 * today. Interpolated messages (a number or a name inside the
 * sentence) are handled by pattern below — added by the tests worker
 * (Worker E) after scanning src/lib + src/app/api.
 *
 * Patterns (School equivalents of the Madrasa PIN-lockout / rate-limit
 * patterns, plus every interpolated Urdu message found in the scan):
 * - PIN lockout (pins.ts, setup.ts): `غلط PIN کی کئی کوششوں کے بعد
 *   اکاؤنٹ ${n} منٹ کے لیے بند ہے۔`
 * - Admin lockout (admin-auth.ts): `Bohat zyada ghalat koshishain.
 *   ${n} minute baad dobara koshish karein.` / `... ${n} minute ke
 *   liye band hai.`
 * - IP login rate limit (api/auth/login + api/admin/login):
 *   `Bohat zyada login koshishain. ${n} minute baad dobara koshish
 *   karein.`
 * - Branch action (branches.ts): `شاخ ${action} صرف پرنسپل یا اسکول
 *   ایڈمن کر سکتا ہے۔` where action is بنانا / تبدیل کرنا / ہٹانا /
 *   منتقل کرنا.
 * - Paper bank (papers/generate): `بینک میں سوال کم ہیں — ${list}۔
 *   ...` where list items are `MCQ: چاہیے ${n}، دستیاب ${n}` /
 *   `مختصر سوال: ...` / `تفصیلی سوال: ...`.
 * - The rest are single-number / single-name templates (fees, payroll,
 *   restore, marks, timetable, inventory, hostel, months).
 */
import type { Lang } from "./lang";
import { errorMessages } from "./dict/errors";

/** Urdu branch-action verb → English verb (branches.ts `requireSchoolWide`). */
const BRANCH_ACTIONS: Record<string, string> = {
  "بنانا": "create",
  "تبدیل کرنا": "update",
  "ہٹانا": "remove",
  "منتقل کرنا": "move",
};

/** Urdu question-type label → English (academics.ts `missingPaperTypes`). */
const QUESTION_TYPE_LABELS: Record<string, string> = {
  "مختصر سوال": "Short question",
  "تفصیلی سوال": "Long question",
};

/** Translate the inner `missing.join("؛ ")` list of the paper-bank error. */
function translatePaperBankList(list: string): string {
  return list
    .split("؛ ")
    .map((item) => {
      let out = item;
      for (const [ur, en] of Object.entries(QUESTION_TYPE_LABELS)) {
        out = out.split(ur).join(en);
      }
      out = out.replace(/چاہیے (\d+)، دستیاب (\d+)/, "needed $1, available $2");
      return out;
    })
    .join("; ");
}

type Pattern = (message: string) => string | null;

const PATTERNS: Pattern[] = [
  // PIN lockout — `غلط PIN کی کئی کوششوں کے بعد اکاؤنٹ 7 منٹ کے لیے بند ہے۔`
  (m) => {
    const hit = /^غلط PIN کی کئی کوششوں کے بعد اکاؤنٹ (\d+) منٹ کے لیے بند ہے۔$/.exec(m);
    return hit ? `After several wrong PIN attempts, the account is locked for ${hit[1]} minutes.` : null;
  },
  // Admin lockout, retry form — `Bohat zyada ghalat koshishain. 7 minute baad dobara koshish karein.`
  (m) => {
    const hit = /^Bohat zyada ghalat koshishain\. (\d+) minute baad dobara koshish karein\.$/.exec(m);
    return hit ? `Too many wrong attempts. Try again after ${hit[1]} minutes.` : null;
  },
  // Admin lockout, locked form — `Bohat zyada ghalat koshishain. 15 minute ke liye band hai.`
  (m) => {
    const hit = /^Bohat zyada ghalat koshishain\. (\d+) minute ke liye band hai\.$/.exec(m);
    return hit ? `Too many wrong attempts. Locked for ${hit[1]} minutes.` : null;
  },
  // IP login rate limit — `Bohat zyada login koshishain. 3 minute baad dobara koshish karein.`
  (m) => {
    const hit = /^Bohat zyada login koshishain\. (\d+) minute baad dobara koshish karein\.$/.exec(m);
    return hit ? `Too many login attempts. Try again after ${hit[1]} minutes.` : null;
  },
  // Branch action — `شاخ بنانا صرف پرنسپل یا اسکول ایڈمن کر سکتا ہے۔`
  (m) => {
    const hit = /^شاخ (\S+(?: \S+)?) صرف پرنسپل یا اسکول ایڈمن کر سکتا ہے۔$/.exec(m);
    const verb = hit ? BRANCH_ACTIONS[hit[1]] : undefined;
    return hit && verb ? `Only the Principal or school Admin can ${verb} a branch.` : null;
  },
  // Paper bank — `بینک میں سوال کم ہیں — MCQ: چاہیے 5، دستیاب 2۔ پہلے بینک میں سوال شامل کریں؛ پیپر سوال خود نہیں بناتا۔`
  (m) => {
    const hit = /^بینک میں سوال کم ہیں — (.+)۔ پہلے بینک میں سوال شامل کریں؛ پیپر سوال خود نہیں بناتا۔$/.exec(m);
    return hit
      ? `There are too few questions in the bank — ${translatePaperBankList(hit[1])}. Add questions to the bank first; the paper does not create questions itself.`
      : null;
  },
  // Hostel date field — `startDate درست تاریخ (YYYY-MM-DD) نہیں ہے۔`
  (m) => {
    const hit = /^(\S+) درست تاریخ \(YYYY-MM-DD\) نہیں ہے۔$/.exec(m);
    return hit ? `${hit[1]} is not a valid date (YYYY-MM-DD).` : null;
  },
  // Payroll non-negative integer — `ایڈوانس درست نہیں ہے — صفر یا مثبت پورا عدد لکھیں۔`
  (m) => {
    const hit = /^(.+) درست نہیں ہے — صفر یا مثبت پورا عدد لکھیں۔$/.exec(m);
    return hit ? `${hit[1]} is not valid — enter zero or a positive whole number.` : null;
  },
  // Timetable teacher — `استاد درست نہیں ہے (احمد) — صرف اس اسکول کا استاد منتخب کریں۔`
  (m) => {
    const hit = /^استاد درست نہیں ہے \((.+)\) — صرف اس اسکول کا استاد منتخب کریں۔$/.exec(m);
    return hit ? `The teacher (${hit[1]}) is not valid — select a teacher from this school only.` : null;
  },
  // Inventory stock — `اسٹاک کم ہے — دستیاب 3 ہے۔`
  (m) => {
    const hit = /^اسٹاک کم ہے — دستیاب (\d+) ہے۔$/.exec(m);
    return hit ? `Stock is low — ${hit[1]} available.` : null;
  },
  // Payroll advance cap — `ایڈوانس کی کٹوتی بقایا ایڈوانس (Rs 5,000) سے زیادہ نہیں ہو سکتی۔`
  (m) => {
    const hit = /^ایڈوانس کی کٹوتی بقایا ایڈوانس \(Rs ([\d,]+)\) سے زیادہ نہیں ہو سکتی۔$/.exec(m);
    return hit ? `The advance deduction cannot be more than the remaining advance (Rs ${hit[1]}).` : null;
  },
  // Restore: backup ID belongs to another school — `بیک اپ میں ID 12 پہلے سے کسی اور اسکول کی ہے — پورا بیک اپ مسترد کر دیا گیا۔`
  (m) => {
    const hit = /^بیک اپ میں ID (\S+) پہلے سے کسی اور اسکول کی ہے — پورا بیک اپ مسترد کر دیا گیا۔$/.exec(m);
    return hit ? `ID ${hit[1]} in the backup already belongs to another school — the whole backup was rejected.` : null;
  },
  // Restore: unknown table — `بیک اپ میں نامعلوم جدول ہے: foo`
  (m) => {
    const hit = /^بیک اپ میں نامعلوم جدول ہے: (\S+)$/.exec(m);
    return hit ? `The backup has an unknown table: ${hit[1]}` : null;
  },
  // Restore: invalid row — `جدول students میں غلط قطار ہے۔`
  (m) => {
    const hit = /^جدول (\S+) میں غلط قطار ہے۔$/.exec(m);
    return hit ? `Table ${hit[1]} has an invalid row.` : null;
  },
  // Restore: other-school row — `جدول students میں کسی اور اسکول کی قطار ہے۔`
  (m) => {
    const hit = /^جدول (\S+) میں کسی اور اسکول کی قطار ہے۔$/.exec(m);
    return hit ? `Table ${hit[1]} has a row from another school.` : null;
  },
  // Restore: invalid rows — `جدول students کی قطاریں درست نہیں ہیں۔`
  (m) => {
    const hit = /^جدول (\S+) کی قطاریں درست نہیں ہیں۔$/.exec(m);
    return hit ? `The rows of table ${hit[1]} are not valid.` : null;
  },
  // Restore: reference to a missing school — `جدول fees میں ناموجود اسکول کا حوالہ ہے۔`
  (m) => {
    const hit = /^جدول (\S+) میں ناموجود اسکول کا حوالہ ہے۔$/.exec(m);
    return hit ? `Table ${hit[1]} has a reference to a missing school.` : null;
  },
  // Restore: broken link — `جدول fees میں ٹوٹی ہوئی کڑی ہے — حوالہ شدہ قطار نہیں ملی۔`
  (m) => {
    const hit = /^جدول (\S+) میں ٹوٹی ہوئی کڑی ہے — حوالہ شدہ قطار نہیں ملی۔$/.exec(m);
    return hit ? `Table ${hit[1]} has a broken link — the referenced row was not found.` : null;
  },
  // Restore: reference to another school — `جدول fees میں کسی اور اسکول کا حوالہ ہے۔`
  (m) => {
    const hit = /^جدول (\S+) میں کسی اور اسکول کا حوالہ ہے۔$/.exec(m);
    return hit ? `Table ${hit[1]} has a reference to another school.` : null;
  },
  // Fee overpayment — `زیادہ رقم نہیں لی جا سکتی — بقایا Rs 1,200 ہے۔`
  (m) => {
    const hit = /^زیادہ رقم نہیں لی جا سکتی — بقایا Rs ([\d,]+) ہے۔$/.exec(m);
    return hit ? `A larger amount cannot be taken — the remaining balance is Rs ${hit[1]}.` : null;
  },
  // Attendance: student id not in class — `طالب علم 42 اس کلاس میں نہیں ہے۔`
  (m) => {
    const hit = /^طالب علم (\S+) اس کلاس میں نہیں ہے۔$/.exec(m);
    return hit ? `Student ${hit[1]} is not in this class.` : null;
  },
  // Fee month too far — `مہینہ موجودہ مہینے (2026-12) سے بہت دور ہے — کیا مہینہ غلط لکھا گیا ہے؟`
  (m) => {
    const hit = /^مہینہ موجودہ مہینے \((\S+)\) سے بہت دور ہے — کیا مہینہ غلط لکھا گیا ہے؟$/.exec(m);
    return hit ? `The month is too far from the current month (${hit[1]}) — is the month entered wrong?` : null;
  },
  // Marks over total — `نمبر کل نمبروں (100) سے زیادہ نہیں ہو سکتے۔`
  (m) => {
    const hit = /^نمبر کل نمبروں \((\S+)\) سے زیادہ نہیں ہو سکتے۔$/.exec(m);
    return hit ? `Marks cannot be more than the total marks (${hit[1]}).` : null;
  },
  // Payroll deduction cap — `کٹوتی تنخواہ (Rs 50,000) سے زیادہ نہیں ہو سکتی۔`
  (m) => {
    const hit = /^کٹوتی تنخواہ \(Rs ([\d,]+)\) سے زیادہ نہیں ہو سکتی۔$/.exec(m);
    return hit ? `The deduction cannot be more than the salary (Rs ${hit[1]}).` : null;
  },
];

export function translateApiError(message: string, lang: Lang): string {
  if (lang === "ur" || !message) return message;
  const exact = (errorMessages.en as Record<string, string>)[message];
  if (exact !== undefined) return exact;
  for (const pattern of PATTERNS) {
    const out = pattern(message);
    if (out !== null) return out;
  }
  return message;
}

import { randomInt } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { attendance, attendanceCodes, classes, students } from "@/db/schema";
import { attendanceStats } from "./math";
import { assertBranchClass, assertParentStudent, assertTeacherClass, loadSchoolClass } from "./scope";
import type { CurrentUser } from "./auth";

/**
 * attendance.ts — student attendance + 6-digit codes + staff attendance
 * (school domain). Leave is excluded from the % (src/lib/math.ts).
 */

export class AttendanceError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "AttendanceError";
    this.status = status;
  }
}

export type AttendanceStatus = "present" | "absent" | "leave" | "half";
const STATUSES: AttendanceStatus[] = ["present", "absent", "leave", "half"];

// ---------------------------------------------------------------------------
// M7: parent attendance-code attempt limit. The code is only 6 digits,
// so unlimited guesses brute-force it. There is no attempts column on
// attendance_codes (no migration in this round), so the bucket lives in
// memory, keyed per parent + class + date — the same pattern as the
// in-memory per-IP login buckets in lib/rate-limit.ts (the process
// sleeps after 300s idle on this hosting, so a bucket cannot outlive
// the process; the code itself still expires in 24h). A correct code
// clears the bucket; a regenerated code does NOT (a new code must not
// reset a guessing run).
//
// Reserve-before-verify (v11): the attempt is RESERVED — counted —
// BEFORE the code is evaluated, and the reserved count is checked
// immediately. The old code checked the limit first and recorded the
// failure only after the query, so 200 parallel guesses all passed
// the check before any failure was recorded and the right one worked.
// The reservation is a synchronous Map increment, so in this single
// process no two concurrent calls can both slip past the limit, and
// the count can never roll back (the pins.ts bug class: a count inside
// a transaction that rolls back on a wrong credential is erased to
// zero). A correct code never counts as a failed guess: a use that
// turns out to be already-marked refunds its reservation.
// ---------------------------------------------------------------------------

/** Failed code guesses allowed per parent + class + date before a lockout. */
export const ATTENDANCE_CODE_MAX_ATTEMPTS = 5;
/** Attempt window (matches the 15-minute PIN lockout). */
export const ATTENDANCE_CODE_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;

interface CodeAttemptBucket {
  failures: number;
  windowStart: number;
}

const codeAttemptBuckets = new Map<string, CodeAttemptBucket>();

function codeAttemptKey(userId: number, classId: number, date: string): string {
  return `${userId}:${classId}:${date}`;
}

/**
 * Reserve one attempt and return the reserved count. The increment is
 * synchronous, so concurrent callers each see a distinct count — the
 * 6th concurrent guess already sees a count above the limit. An
 * expired window starts a fresh bucket (the reservation is its first
 * failure).
 */
function reserveCodeAttempt(userId: number, classId: number, date: string, now = Date.now()): number {
  const key = codeAttemptKey(userId, classId, date);
  const b = codeAttemptBuckets.get(key);
  if (!b || now - b.windowStart >= ATTENDANCE_CODE_ATTEMPT_WINDOW_MS) {
    codeAttemptBuckets.set(key, { failures: 1, windowStart: now });
    return 1;
  }
  b.failures += 1;
  return b.failures;
}

/** Refund one reserved attempt (a correct code that was already used is not a failed guess). */
function refundCodeAttempt(userId: number, classId: number, date: string): void {
  const b = codeAttemptBuckets.get(codeAttemptKey(userId, classId, date));
  if (!b) return;
  b.failures = Math.max(0, b.failures - 1);
}

function clearCodeAttempts(userId: number, classId: number, date: string): void {
  codeAttemptBuckets.delete(codeAttemptKey(userId, classId, date));
}

/** Test-only: clear all code-attempt buckets. */
export function _resetAttendanceCodeAttemptsForTests(): void {
  codeAttemptBuckets.clear();
}

/**
 * Mark attendance for a whole class on a date (upsert per student).
 * Teachers may only mark their assigned classes.
 */
export async function markAttendance(
  db: Db,
  user: CurrentUser,
  input: { classId: number; date: string; marks: Array<{ studentId: number; status: AttendanceStatus }> },
) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new AttendanceError("تاریخ YYYY-MM-DD کی شکل میں لکھیں۔", 400);
  const cls = await loadSchoolClass(db, input.classId, user.schoolId);
  if (!cls) throw new AttendanceError("کلاس نہیں ملی۔", 404);
  if (!(await assertTeacherClass(db, user, input.classId))) {
    throw new AttendanceError("یہ کلاس آپ کی نہیں ہے۔", 403);
  }
  // Branch (spec §15): a branch-scoped user may only mark attendance
  // for a class in their own branch.
  if (!(await assertBranchClass(db, user, input.classId))) {
    throw new AttendanceError("یہ کلاس آپ کی شاخ کی نہیں ہے۔", 403);
  }
  for (const m of input.marks) {
    if (!STATUSES.includes(m.status)) throw new AttendanceError("حاضری کی حالت درست نہیں ہے۔", 400);
    const [st] = await db
      .select()
      .from(students)
      .where(and(eq(students.id, m.studentId), eq(students.schoolId, user.schoolId), eq(students.classId, input.classId)))
      .limit(1);
    if (!st) throw new AttendanceError(`طالب علم ${m.studentId} اس کلاس میں نہیں ہے۔`, 404);
    const [existing] = await db
      .select()
      .from(attendance)
      .where(and(eq(attendance.studentId, m.studentId), eq(attendance.date, input.date)))
      .limit(1);
    if (existing) {
      await db.update(attendance).set({ status: m.status, markedBy: user.id }).where(eq(attendance.id, existing.id));
    } else {
      await db.insert(attendance).values({
        schoolId: user.schoolId,
        studentId: m.studentId,
        classId: input.classId,
        date: input.date,
        status: m.status,
        markedBy: user.id,
      });
    }
  }
  return { marked: input.marks.length };
}

/** Attendance % for one student over a set of records (leave excluded). */
export function studentAttendanceStats(records: { status: AttendanceStatus }[]) {
  return attendanceStats(records);
}

/**
 * Create (or replace) the 6-digit code for a class+date. One code per
 * class per day; creating a new one replaces the old code for that day.
 */
export async function createAttendanceCode(db: Db, user: CurrentUser, classId: number, date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new AttendanceError("تاریخ YYYY-MM-DD کی شکل میں لکھیں۔", 400);
  const cls = await loadSchoolClass(db, classId, user.schoolId);
  if (!cls) throw new AttendanceError("کلاس نہیں ملی۔", 404);
  if (!(await assertTeacherClass(db, user, classId))) {
    throw new AttendanceError("یہ کلاس آپ کی نہیں ہے۔", 403);
  }
  // Branch (spec §15): a branch-scoped user may only create a code
  // for a class in their own branch.
  if (!(await assertBranchClass(db, user, classId))) {
    throw new AttendanceError("یہ کلاس آپ کی شاخ کی نہیں ہے۔", 403);
  }
  // P0: the code is a shared secret for the class — Math.random is
  // predictable (seeded from the clock). crypto.randomInt is the secure
  // source (hardening skill: secure randomness for attendance codes).
  const code = String(randomInt(100000, 1000000));
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const [existing] = await db
    .select()
    .from(attendanceCodes)
    .where(and(eq(attendanceCodes.classId, classId), eq(attendanceCodes.date, date)))
    .limit(1);
  if (existing) {
    await db
      .update(attendanceCodes)
      .set({ code, expiresAt, usedByStudentIds: [] })
      .where(eq(attendanceCodes.id, existing.id));
    return { code, classId, date };
  }
  await db.insert(attendanceCodes).values({ schoolId: user.schoolId, classId, date, code, expiresAt, usedByStudentIds: [] });
  return { code, classId, date };
}

/**
 * A student marks themselves present with the class code. Second use by
 * the same student on the same day → `alreadyMarked` (CONTRACT).
 *
 * P0: the old code let ANY logged-in user mark ANY student in the class
 * who had the code (a teacher could mark a student present, a parent
 * could mark another family's child). Only a LINKED PARENT may use a
 * code, and only for their own child. Staff marking goes through
 * markAttendance (the register), never through a code.
 */
export async function useAttendanceCode(
  db: Db,
  user: CurrentUser,
  input: { classId: number; date: string; code: string; studentId: number },
): Promise<
  | { ok: true; status: "marked" }
  | { ok: false; status: "alreadyMarked" | "invalidCode" | "notFound" | "tooManyAttempts"; reason: string }
> {
  if (user.role !== "parent") {
    return { ok: false, status: "notFound", reason: "کوڈ صرف والدین استعمال کر سکتے ہیں۔" };
  }
  if (!(await assertParentStudent(db, user, input.studentId))) {
    return { ok: false, status: "notFound", reason: "طالب علم اس کلاس میں نہیں ہے۔" };
  }
  const cls = await loadSchoolClass(db, input.classId, user.schoolId);
  if (!cls) return { ok: false, status: "notFound", reason: "کلاس نہیں ملی۔" };
  const [st] = await db
    .select()
    .from(students)
    .where(and(eq(students.id, input.studentId), eq(students.schoolId, user.schoolId), eq(students.classId, input.classId)))
    .limit(1);
  if (!st) return { ok: false, status: "notFound", reason: "طالب علم اس کلاس میں نہیں ہے۔" };
  // M7 (v11): RESERVE the attempt before the code is evaluated — the
  // reserved count is checked immediately, so a locked-out guesser
  // learns nothing about whether a later guess would have been right
  // AND parallel guesses cannot all slip past the check. A wrong code
  // keeps its reservation (it is already counted); a correct code
  // clears the bucket below, and a correct-but-already-used code
  // refunds it.
  const reserved = reserveCodeAttempt(user.id, input.classId, input.date);
  if (reserved > ATTENDANCE_CODE_MAX_ATTEMPTS) {
    return { ok: false, status: "tooManyAttempts", reason: "بہت زیادہ غلط کوششیں — 15 منٹ بعد دوبارہ کوشش کریں۔" };
  }
  const [row] = await db
    .select()
    .from(attendanceCodes)
    .where(and(eq(attendanceCodes.classId, input.classId), eq(attendanceCodes.date, input.date)))
    .limit(1);
  if (!row || row.code !== input.code || row.expiresAt.getTime() < Date.now()) {
    return { ok: false, status: "invalidCode", reason: "کوڈ غلط یا ختم ہو چکا ہے۔" };
  }
  if ((row.usedByStudentIds ?? []).includes(input.studentId)) {
    refundCodeAttempt(user.id, input.classId, input.date);
    return { ok: false, status: "alreadyMarked", reason: "آج کی حاضری پہلے سے لگ چکی ہے۔" };
  }
  // M7: a staff mark is never overwritten by a parent code. If a
  // teacher already marked this child (absent, leave, half — or
  // present), the register stands and the code use is refused. The
  // old code flipped a teacher's "absent" to "present".
  const [existing] = await db
    .select()
    .from(attendance)
    .where(and(eq(attendance.studentId, input.studentId), eq(attendance.date, input.date)))
    .limit(1);
  if (existing) {
    refundCodeAttempt(user.id, input.classId, input.date);
    return { ok: false, status: "alreadyMarked", reason: "حاضری پہلے سے لگ چکی ہے — استاد کی لگائی حاضری کوڈ سے نہیں بدلی جا سکتی۔" };
  }
  clearCodeAttempts(user.id, input.classId, input.date);
  await db
    .update(attendanceCodes)
    .set({ usedByStudentIds: [...(row.usedByStudentIds ?? []), input.studentId] })
    .where(eq(attendanceCodes.id, row.id));
  await db.insert(attendance).values({
    schoolId: user.schoolId,
    studentId: input.studentId,
    classId: input.classId,
    date: input.date,
    status: "present",
    markedBy: user.id,
  });
  return { ok: true, status: "marked" };
}

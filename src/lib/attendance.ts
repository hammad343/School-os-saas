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
): Promise<{ ok: true; status: "marked" } | { ok: false; status: "alreadyMarked" | "invalidCode" | "notFound"; reason: string }> {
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
  const [row] = await db
    .select()
    .from(attendanceCodes)
    .where(and(eq(attendanceCodes.classId, input.classId), eq(attendanceCodes.date, input.date)))
    .limit(1);
  if (!row || row.code !== input.code || row.expiresAt.getTime() < Date.now()) {
    return { ok: false, status: "invalidCode", reason: "کوڈ غلط یا ختم ہو چکا ہے۔" };
  }
  if ((row.usedByStudentIds ?? []).includes(input.studentId)) {
    return { ok: false, status: "alreadyMarked", reason: "آج کی حاضری پہلے سے لگ چکی ہے۔" };
  }
  await db
    .update(attendanceCodes)
    .set({ usedByStudentIds: [...(row.usedByStudentIds ?? []), input.studentId] })
    .where(eq(attendanceCodes.id, row.id));
  const [existing] = await db
    .select()
    .from(attendance)
    .where(and(eq(attendance.studentId, input.studentId), eq(attendance.date, input.date)))
    .limit(1);
  if (existing) {
    await db.update(attendance).set({ status: "present" }).where(eq(attendance.id, existing.id));
  } else {
    await db.insert(attendance).values({
      schoolId: user.schoolId,
      studentId: input.studentId,
      classId: input.classId,
      date: input.date,
      status: "present",
      markedBy: user.id,
    });
  }
  return { ok: true, status: "marked" };
}

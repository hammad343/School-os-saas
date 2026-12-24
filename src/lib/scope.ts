import { and, eq, inArray, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { Db } from "@/db";
import { branches, classes, exams, parentStudents, staff, students, teacherClasses, users } from "@/db/schema";
import { getParentStudentIds, getTeacherClassIds, type CurrentUser, type DbOrTx } from "./auth";

/**
 * scope.ts — role scoping helpers (spec §2, CONTRACT rule 3). Scoping is
 * SERVER-SIDE, in the query — never UI-only.
 *
 * - Teacher: only assigned classes (teacherClasses join). B-Form, DOB,
 *   address are MASKED for teachers (server-side, never UI-only).
 * - Accountant: no payroll and no BISE (enforced at the route layer with
 *   requireRole — this file documents the split; see the payroll/bise
 *   routes, which reject `accountant` outright).
 * - Parent: only linked children (parentStudents join).
 * - Principal / admin: everything in their school.
 *
 * BRANCH SCOPING (spec §15): a user with `branchId` set sees ONLY
 * their branch's rows — NULL branchId on a row means the main/default
 * campus, which a branch-scoped user does NOT see. The principal
 * (branchId NULL) sees ALL branches. Every helper below applies the
 * branch predicate alongside the role predicate, in the same query —
 * a branch filter that lives only in a page or a switcher is not
 * scoping (Madrasa v4 re-review caught exactly that: the switcher was
 * ignored by students/fees/attendance).
 *
 * Role matrix (P0, Claude review 22 Dec — verified against the code
 * 23 Dec; where the spec is silent the deny-by-default rule applies):
 * - Payroll, advances, leave, staff records: principal / admin ONLY.
 *   Accountant, teacher and parent all get 403 (the old code blocked
 *   only the accountant — teachers and parents could read every
 *   payroll row, salary and leave request).
 * - Expenses, defaulters, school-wide reports: principal / admin /
 *   accountant. Teacher and parent get 403 (reports are role-scoped,
 *   see scopedReport in lib/reports.ts).
 * - Fee bills and payments: principal / admin / accountant see all;
 *   teacher sees assigned classes only; parent sees linked children
 *   only (single-bill reads enforce the same rule — the old code let
 *   any role read any bill).
 * - BISE and export: principal / admin / teacher (own classes only).
 *   Accountant and parent get 403.
 * - Enquiries, alumni, parents admin: principal / admin ONLY.
 * - Question bank and papers: principal / admin / teacher ONLY.
 *   Parent and accountant get 403 (answer keys are in the bank).
 * - Inventory: principal / admin / accountant. Teacher/parent 403.
 * - Students, attendance, marks, homework, lesson plans: teacher own
 *   classes only; parent own children only; accountant reads students
 *   and attendance (needed for fees) but no marks.
 * - Notices: audience-filtered (lib/notices.ts). Transport routes /
 *   stops / bus status and the book catalogue: every role (low
 *   sensitivity; parents need the bus status).
 */

export function isTeacherMasked(user: CurrentUser): boolean {
  return user.role === "teacher";
}

/** True when this user is scoped to ONE branch (branch-admin, or any branch-scoped user). */
export function isBranchScoped(user: CurrentUser): boolean {
  return user.branchId !== null && user.branchId !== undefined;
}

/** True when this user may manage the whole school (principal, or a school-wide admin). */
export function isSchoolWide(user: CurrentUser): boolean {
  return user.role === "principal" || (user.role === "admin" && !isBranchScoped(user));
}

/** True when this user is a branch-admin (role admin + branchId set). */
export function isBranchAdmin(user: CurrentUser): boolean {
  return user.role === "admin" && isBranchScoped(user);
}

/**
 * H8 (v9): a timetable slot may only name a TEACHER of THIS school. An
 * id from another school (or a non-teacher) used to be stored unchecked,
 * and the school's own fresh signed backup then failed restore on the
 * cross-school FK check. Returns false for a missing / non-teacher /
 * other-school id. (Moved here from the timetable route in v9 — Next.js
 * route files may only export HTTP handlers; a helper exported from a
 * route file fails `next build`.)
 */
export async function isTeacherOfSchool(db: Db, schoolId: number, teacherId: number): Promise<boolean> {
  if (!Number.isInteger(teacherId) || teacherId <= 0) return false;
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, teacherId), eq(users.schoolId, schoolId), eq(users.role, "teacher")))
    .limit(1);
  return !!row;
}

/**
 * The branch predicate for a query on a table with a `branchId`
 * column: `branchId = <user's branch>` when the user is branch-scoped,
 * undefined (no predicate — all branches) otherwise. A branch-scoped
 * user never sees NULL-branch (main campus) rows: the predicate is an
 * equality, and NULL never equals anything.
 */
export function branchCondition(user: CurrentUser, column: AnyPgColumn): SQL | undefined {
  if (!isBranchScoped(user)) return undefined;
  return eq(column, user.branchId as number);
}

/** May this branch-scoped user see a row whose branchId is `rowBranchId`? School-wide users see all. */
export function branchVisible(user: CurrentUser, rowBranchId: number | null | undefined): boolean {
  if (!isBranchScoped(user)) return true;
  return rowBranchId === user.branchId;
}

/** Class ids this user may read students/attendance/fees for. null = all classes in the school. */
export async function visibleClassIds(db: DbOrTx, user: CurrentUser): Promise<number[] | null> {
  if (user.role === "teacher") {
    const ids = await getTeacherClassIds(user.id, db);
    if (ids.length === 0) return [];
    if (!isBranchScoped(user)) return ids;
    // A branch-scoped teacher sees only assigned classes IN their branch.
    const rows = await db
      .select({ id: classes.id })
      .from(classes)
      .where(and(eq(classes.schoolId, user.schoolId), eq(classes.branchId, user.branchId as number), inArray(classes.id, ids)));
    return rows.map((r) => r.id);
  }
  if (isBranchScoped(user)) {
    // A branch-scoped non-teacher (branch-admin, branch accountant)
    // sees only classes in their branch.
    const rows = await db
      .select({ id: classes.id })
      .from(classes)
      .where(and(eq(classes.schoolId, user.schoolId), eq(classes.branchId, user.branchId as number)));
    return rows.map((r) => r.id);
  }
  return null;
}

/** Student ids this user may read. null = all students in the school. */
export async function visibleStudentIds(db: DbOrTx, user: CurrentUser): Promise<number[] | null> {
  if (user.role === "parent") {
    const ids = await getParentStudentIds(user.id, db);
    if (ids.length === 0) return [];
    if (!isBranchScoped(user)) return ids;
    // A branch-scoped parent sees only linked children IN their branch.
    const rows = await db
      .select({ id: students.id })
      .from(students)
      .where(and(eq(students.schoolId, user.schoolId), eq(students.branchId, user.branchId as number), inArray(students.id, ids)));
    return rows.map((r) => r.id);
  }
  if (user.role === "teacher") {
    const classIds = await getTeacherClassIds(user.id, db);
    if (classIds.length === 0) return [];
    const conditions = [
      eq(students.schoolId, user.schoolId),
      inArray(students.classId, classIds),
    ];
    const bc = branchCondition(user, students.branchId);
    if (bc) conditions.push(bc);
    const rows = await db
      .select({ id: students.id })
      .from(students)
      .where(and(...conditions));
    return rows.map((r) => r.id);
  }
  if (isBranchScoped(user)) {
    // A branch-scoped admin/accountant sees only their branch's students.
    const rows = await db
      .select({ id: students.id })
      .from(students)
      .where(and(eq(students.schoolId, user.schoolId), eq(students.branchId, user.branchId as number)));
    return rows.map((r) => r.id);
  }
  return null;
}

/** Staff ids this user may read (payroll etc.). null = all staff in the school. */
export async function visibleStaffIds(db: DbOrTx, user: CurrentUser): Promise<number[] | null> {
  if (!isBranchScoped(user)) return null;
  const rows = await db
    .select({ id: staff.id })
    .from(staff)
    .where(and(eq(staff.schoolId, user.schoolId), eq(staff.branchId, user.branchId as number)));
  return rows.map((r) => r.id);
}

/** Mask the sensitive student fields for a teacher read. */
export function maskStudentForRole<T extends { bForm?: string | null; dob?: string | null; address?: string | null }>(
  row: T,
  user: CurrentUser,
): T {
  if (!isTeacherMasked(user)) return row;
  return { ...row, bForm: row.bForm ? "****" : null, dob: row.dob ? "****" : null, address: row.address ? "****" : null };
}

/** Resolve a class id with the school predicate — 404 when it belongs to another school (row-id trap). */
export async function loadSchoolClass(db: Db, classId: number, schoolId: number) {
  const [row] = await db
    .select()
    .from(classes)
    .where(and(eq(classes.id, classId), eq(classes.schoolId, schoolId)))
    .limit(1);
  return row ?? null;
}

/** Resolve a student id with the school predicate — 404 when it belongs to another school. */
export async function loadSchoolStudent(db: Db, studentId: number, schoolId: number) {
  const [row] = await db
    .select()
    .from(students)
    .where(and(eq(students.id, studentId), eq(students.schoolId, schoolId)))
    .limit(1);
  return row ?? null;
}

/**
 * Resolve a class id with the school AND branch predicates — a
 * branch-scoped user asking for another branch's (or the main
 * campus's) class gets NOTHING (404 at the caller, never data).
 */
export async function loadBranchClass(db: DbOrTx, user: CurrentUser, classId: number) {
  const conditions = [eq(classes.id, classId), eq(classes.schoolId, user.schoolId)];
  const bc = branchCondition(user, classes.branchId);
  if (bc) conditions.push(bc);
  const [row] = await db
    .select()
    .from(classes)
    .where(and(...conditions))
    .limit(1);
  return row ?? null;
}

/** Same branch-predicate load for a student id. */
export async function loadBranchStudent(db: DbOrTx, user: CurrentUser, studentId: number) {
  const conditions = [eq(students.id, studentId), eq(students.schoolId, user.schoolId)];
  const bc = branchCondition(user, students.branchId);
  if (bc) conditions.push(bc);
  const [row] = await db
    .select()
    .from(students)
    .where(and(...conditions))
    .limit(1);
  return row ?? null;
}

/** Same branch-predicate load for a staff id. */
export async function loadBranchStaff(db: DbOrTx, user: CurrentUser, staffId: number) {
  const conditions = [eq(staff.id, staffId), eq(staff.schoolId, user.schoolId)];
  const bc = branchCondition(user, staff.branchId);
  if (bc) conditions.push(bc);
  const [row] = await db
    .select()
    .from(staff)
    .where(and(...conditions))
    .limit(1);
  return row ?? null;
}

/** A teacher may only act on a class they are assigned to. */
export async function assertTeacherClass(db: DbOrTx, user: CurrentUser, classId: number): Promise<boolean> {
  if (user.role !== "teacher") return true;
  const ids = await getTeacherClassIds(user.id, db);
  return ids.includes(classId);
}

/** A branch-scoped user may only act on a class in their own branch (school-wide users: always true). */
export async function assertBranchClass(db: DbOrTx, user: CurrentUser, classId: number): Promise<boolean> {
  if (!isBranchScoped(user)) return true;
  const cls = await loadBranchClass(db, user, classId);
  return cls !== null;
}

/** A parent may only act on a linked child. */
export async function assertParentStudent(db: DbOrTx, user: CurrentUser, studentId: number): Promise<boolean> {
  if (user.role !== "parent") return true;
  const ids = await getParentStudentIds(user.id, db);
  return ids.includes(studentId);
}

/** Class ids of a parent's linked children (empty for non-parents / unlinked). Branch-scoped parents: only children in their branch. */
export async function getParentClassIds(db: DbOrTx, user: CurrentUser): Promise<number[]> {
  if (user.role !== "parent") return [];
  const ids = await getParentStudentIds(user.id, db);
  if (ids.length === 0) return [];
  const conditions = [eq(students.schoolId, user.schoolId), inArray(students.id, ids)];
  const bc = branchCondition(user, students.branchId);
  if (bc) conditions.push(bc);
  const rows = await db
    .select({ classId: students.classId })
    .from(students)
    .where(and(...conditions));
  return [...new Set(rows.map((r) => r.classId))];
}

/**
 * May this user read a student row? Principal/admin/accountant: yes
 * (within their branch when branch-scoped). Teacher: only students in
 * an assigned class. Parent: only a linked child. (The old
 * students/[id] route checked the parent but never the teacher — a
 * teacher could read any student in the school.)
 */
export async function assertStudentVisible(
  db: DbOrTx,
  user: CurrentUser,
  student: { classId: number; id: number; branchId?: number | null },
): Promise<boolean> {
  if (student.branchId !== undefined && !branchVisible(user, student.branchId)) return false;
  if (user.role === "teacher") return assertTeacherClass(db, user, student.classId);
  if (user.role === "parent") return assertParentStudent(db, user, student.id);
  return true;
}

/**
 * May this user read an exam and its marks? Teacher: only exams of an
 * assigned class. Parent: only exams of a linked child's class.
 * Accountant: never (marks are not finance data). Principal/admin: yes
 * (within their branch when branch-scoped — the exam's class branch
 * is passed as `classBranchId` when the caller has the class row).
 */
export async function assertExamVisible(
  db: DbOrTx,
  user: CurrentUser,
  exam: { classId: number; classBranchId?: number | null },
): Promise<boolean> {
  if (exam.classBranchId !== undefined && !branchVisible(user, exam.classBranchId)) return false;
  if (user.role === "teacher") return assertTeacherClass(db, user, exam.classId);
  if (user.role === "parent") {
    const classIds = await getParentClassIds(db, user);
    return classIds.includes(exam.classId);
  }
  if (user.role === "accountant") return false;
  return true;
}

/** Class ids this user may list exams/homework/lesson-plans for. null = all classes in the school. */
export async function visibleClassIdsForLists(db: DbOrTx, user: CurrentUser): Promise<number[] | null> {
  if (user.role === "teacher") return visibleClassIds(db, user);
  if (user.role === "parent") return getParentClassIds(db, user);
  if (isBranchScoped(user)) return visibleClassIds(db, user);
  return null;
}

/**
 * assertExamVisible with the exam's class loaded: the branch check
 * reads the class's branchId (the exams table carries no branchId of
 * its own — exams hang off classes). A branch-scoped user asking for
 * another branch's exam gets false (404 at the caller).
 */
export async function assertExamVisibleForClass(
  db: DbOrTx,
  user: CurrentUser,
  exam: { classId: number },
): Promise<boolean> {
  const [cls] = await db
    .select({ branchId: classes.branchId })
    .from(classes)
    .where(and(eq(classes.id, exam.classId), eq(classes.schoolId, user.schoolId)))
    .limit(1);
  if (!cls) return false;
  return assertExamVisible(db, user, { ...exam, classBranchId: cls.branchId });
}

export { parentStudents, teacherClasses };

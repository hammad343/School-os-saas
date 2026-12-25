import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { attendance, biseEntries, branches, classes, exams, feeBills, feeHeads, homework, homeworkSubmissions, hostelAllotments, hostelBeds, lessonPlans, marks, papers, parentStudents, students, teacherClasses, timetable, users } from "@/db/schema";
import { branchCondition, isBranchScoped, maskStudentForRole, visibleClassIds, visibleStudentIds } from "./scope";
import type { CurrentUser } from "./auth";
import { logAudit } from "./audit";
import { todayForSchool } from "./dates";

/**
 * students.ts — students + classes (school domain).
 *
 * - Class creation lives on the students page only (CONTRACT rule 10);
 *   delete only when the class has 0 students.
 * - No demo/seed data: the app starts EMPTY (CONTRACT rule 1).
 * - Every lookup carries the school predicate (row-id trap, spec §2).
 */

export class StudentError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "StudentError";
    this.status = status;
  }
}

export interface CreateClassInput {
  name: string;
  section?: string;
  teacherId?: number | null;
  /** Branch (spec §15): null = main/default campus. A branch-scoped actor's class is forced to their branch. */
  branchId?: number | null;
}

export async function createClass(db: Db, schoolId: number, input: CreateClassInput, actor?: CurrentUser | null) {
  const name = input.name.trim();
  const section = (input.section ?? "").trim();
  if (!name) throw new StudentError("کلاس کا نام ضروری ہے۔", 400);
  if (name.length > 100) throw new StudentError("کلاس کا نام بہت لمبا ہے۔", 400);
  // Branch resolution: a branch-scoped actor creates only in their own
  // branch (an explicit other-branch request is 403, never silently
  // applied); a school-wide caller may pick any branch in the school.
  let branchId: number | null = input.branchId ?? null;
  if (actor && isBranchScoped(actor)) {
    if (input.branchId != null && input.branchId !== actor.branchId) {
      throw new StudentError("آپ صرف اپنی شاخ میں کلاس بنا سکتے ہیں۔", 403);
    }
    branchId = actor.branchId;
  } else if (branchId !== null) {
    const [br] = await db
      .select({ id: branches.id })
      .from(branches)
      .where(and(eq(branches.id, branchId), eq(branches.schoolId, schoolId)))
      .limit(1);
    if (!br) throw new StudentError("شاخ نہیں ملی۔", 404);
  }
  const rows = await db.select().from(classes).where(eq(classes.schoolId, schoolId));
  if (rows.some((c) => c.name.toLowerCase() === name.toLowerCase() && (c.section ?? "").toLowerCase() === section.toLowerCase())) {
    throw new StudentError("اس نام اور سیکشن کی کلاس پہلے سے موجود ہے۔", 409);
  }
  if (input.teacherId != null) {
    const [t] = await db
      .select()
      .from(users)
      .where(and(eq(users.id, input.teacherId), eq(users.schoolId, schoolId), eq(users.role, "teacher")))
      .limit(1);
    if (!t) throw new StudentError("استاد نہیں ملا۔", 404);
  }
  // P0 fix: classes.teacherId is the homeroom teacher, but the
  // teacherClasses JOIN is the scoping source of truth (getTeacherClassIds
  // reads only the join). The old code set the column and never wrote the
  // join, so a teacher picked at class creation had an EMPTY scope — they
  // saw no bills, no reports, no exams for their own class. The homeroom
  // teacher is therefore also written to the join, in the same
  // transaction; /api/students/classes/assign stays the way to change the
  // assignment afterwards.
  const row = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(classes)
      .values({ schoolId, name, section, teacherId: input.teacherId ?? null, branchId })
      .returning({ id: classes.id });
    if (input.teacherId != null) {
      await tx.insert(teacherClasses).values({ teacherId: input.teacherId, classId: created.id });
    }
    return created;
  });
  return row;
}

export async function deleteClass(db: Db, schoolId: number, classId: number, actor?: CurrentUser | null): Promise<void> {
  const [cls] = await db
    .select()
    .from(classes)
    .where(and(eq(classes.id, classId), eq(classes.schoolId, schoolId)))
    .limit(1);
  if (!cls) throw new StudentError("کلاس نہیں ملی۔", 404);
  // Branch (spec §15): a branch-scoped actor may only delete a class
  // in their own branch.
  if (actor && isBranchScoped(actor) && cls.branchId !== actor.branchId) {
    throw new StudentError("کلاس نہیں ملی۔", 404);
  }
  const count = await db.select({ id: students.id }).from(students).where(eq(students.classId, classId));
  if (count.length > 0) throw new StudentError("اس کلاس میں طلبہ موجود ہیں — پہلے انہیں منتقل کریں۔", 400);
  // C5 (v9): block while ANYTHING refers to the class. A class-specific
  // fee head must not go NULL (NULL means ALL classes — the v8 bug
  // billed a Rs 1,000 student Rs 10,000 after an empty class was
  // deleted), and attendance / exams are history that must never be
  // destroyed by a class delete.
  // N6 (v11): the old messages told the user to "archive the class",
  // but no route or screen calls archiveClass — the instruction named
  // a control that does not exist. The messages now state the block
  // plainly and promise no action. (The real follow-up is an archive
  // route + screen for archiveClass, which lives in lib only; that
  // needs route/page files outside this fix.)
  const [head] = await db
    .select({ id: feeHeads.id })
    .from(feeHeads)
    .where(and(eq(feeHeads.classId, classId), eq(feeHeads.schoolId, schoolId)))
    .limit(1);
  if (head) {
    throw new StudentError("اس کلاس کی فیس ہیڈ موجود ہے — کلاس حذف نہیں ہو سکتی۔", 400);
  }
  const [att] = await db
    .select({ id: attendance.id })
    .from(attendance)
    .where(and(eq(attendance.classId, classId), eq(attendance.schoolId, schoolId)))
    .limit(1);
  if (att) {
    throw new StudentError("اس کلاس کی حاضری کا ریکارڈ موجود ہے — کلاس حذف نہیں ہو سکتی۔", 400);
  }
  const [exam] = await db
    .select({ id: exams.id })
    .from(exams)
    .where(and(eq(exams.classId, classId), eq(exams.schoolId, schoolId)))
    .limit(1);
  if (exam) {
    throw new StudentError("اس کلاس کے امتحان کا ریکارڈ موجود ہے — کلاس حذف نہیں ہو سکتی۔", 400);
  }
  // 0006 (v9, coordinator merge): timetable / homework / lesson plans /
  // papers also refer to the class — same rule as attendance / exams.
  const [slot] = await db
    .select({ id: timetable.id })
    .from(timetable)
    .where(and(eq(timetable.classId, classId), eq(timetable.schoolId, schoolId)))
    .limit(1);
  if (slot) {
    throw new StudentError("اس کلاس کی ٹائم ٹیبل کا ریکارڈ موجود ہے — کلاس حذف نہیں ہو سکتی۔", 400);
  }
  const [hw] = await db
    .select({ id: homework.id })
    .from(homework)
    .where(and(eq(homework.classId, classId), eq(homework.schoolId, schoolId)))
    .limit(1);
  if (hw) {
    throw new StudentError("اس کلاس کی ہوم ورک کا ریکارڈ موجود ہے — کلاس حذف نہیں ہو سکتی۔", 400);
  }
  const [plan] = await db
    .select({ id: lessonPlans.id })
    .from(lessonPlans)
    .where(and(eq(lessonPlans.classId, classId), eq(lessonPlans.schoolId, schoolId)))
    .limit(1);
  if (plan) {
    throw new StudentError("اس کلاس کی سبق کی منصوبہ بندی کا ریکارڈ موجود ہے — کلاس حذف نہیں ہو سکتی۔", 400);
  }
  const [paper] = await db
    .select({ id: papers.id })
    .from(papers)
    .where(and(eq(papers.classId, classId), eq(papers.schoolId, schoolId)))
    .limit(1);
  if (paper) {
    throw new StudentError("اس کلاس کی پرچوں کا ریکارڈ موجود ہے — کلاس حذف نہیں ہو سکتی۔", 400);
  }
  // P0: drop the scoping join rows too, so a deleted class leaves no
  // orphan assignment behind.
  await db.delete(teacherClasses).where(eq(teacherClasses.classId, classId));
  await db.delete(classes).where(eq(classes.id, classId));
}

/**
 * C5 (v9): archive a class instead of deleting it — the class keeps
 * its history (fee heads, attendance, exams) but is out of everyday
 * use. The `archived` column comes from migration 0005; it is written
 * with raw SQL here because the Drizzle column lives in
 * src/db/schema/students.ts, which another worker owns (the
 * coordinator adds the one-line column there — see v9 report).
 */
export async function archiveClass(db: Db, schoolId: number, classId: number, actor?: CurrentUser | null) {
  const [cls] = await db
    .select()
    .from(classes)
    .where(and(eq(classes.id, classId), eq(classes.schoolId, schoolId)))
    .limit(1);
  if (!cls) throw new StudentError("کلاس نہیں ملی۔", 404);
  if (actor && isBranchScoped(actor) && cls.branchId !== actor.branchId) {
    throw new StudentError("کلاس نہیں ملی۔", 404);
  }
  await db.execute(
    sql`UPDATE "classes" SET "archived" = true WHERE "id" = ${classId} AND "school_id" = ${schoolId}`,
  );
  return { classId, archived: true };
}

/** Undo an archive (same raw-SQL note as archiveClass). */
export async function unarchiveClass(db: Db, schoolId: number, classId: number, actor?: CurrentUser | null) {
  const [cls] = await db
    .select()
    .from(classes)
    .where(and(eq(classes.id, classId), eq(classes.schoolId, schoolId)))
    .limit(1);
  if (!cls) throw new StudentError("کلاس نہیں ملی۔", 404);
  if (actor && isBranchScoped(actor) && cls.branchId !== actor.branchId) {
    throw new StudentError("کلاس نہیں ملی۔", 404);
  }
  await db.execute(
    sql`UPDATE "classes" SET "archived" = false WHERE "id" = ${classId} AND "school_id" = ${schoolId}`,
  );
  return { classId, archived: false };
}

/**
 * LOW (v9): student photo validation — a base64 image data URL, at
 * most 200 KB. Used by createStudent and by PATCH (which used to skip
 * both the size limit and the type check entirely).
 */
export function validatePhotoData(photoData: unknown): string | null {
  if (photoData === null || photoData === undefined || photoData === "") return null;
  if (typeof photoData !== "string" || !photoData.startsWith("data:image/")) {
    throw new StudentError("تصویر درست نہیں ہے — صرف تصویر کی فائل دیں۔", 400);
  }
  if (photoData.length > 200 * 1024) {
    throw new StudentError("تصویر 200 KB سے زیادہ نہیں ہو سکتی۔", 400);
  }
  return photoData;
}

/**
 * C4 + M5 (v9): delete a student. Refused while they have ANY fee
 * history (bills — payments hang off bills, so one check covers both);
 * the fix is status `left`, not delete. An ACTIVE hostel allotment is
 * vacated first, in the SAME transaction — otherwise the bed stays
 * "occupied" with no allotment to vacate. (vacateAllotment in
 * lib/hostel.ts owns its own transaction, so its exact steps —
 * allotment vacated + toDate + bed freed + audit — are inlined here;
 * hostel.ts itself is untouched.) The delete itself is audited.
 * NOTE: attendance / marks / parent links still cascade from their
 * FKs (those schema files belong to other workers — see v9 report);
 * the financial-history refusal is what stops the money loss.
 */
export async function deleteStudent(db: Db, schoolId: number, studentId: number, actor?: CurrentUser | null) {
  const [row] = await db
    .select()
    .from(students)
    .where(and(eq(students.id, studentId), eq(students.schoolId, schoolId)))
    .limit(1);
  if (!row) throw new StudentError("طالب علم نہیں ملا۔", 404);
  if (actor && isBranchScoped(actor) && row.branchId !== actor.branchId) {
    throw new StudentError("طالب علم نہیں ملا۔", 404);
  }
  const [bill] = await db
    .select({ id: feeBills.id })
    .from(feeBills)
    .where(eq(feeBills.studentId, studentId))
    .limit(1);
  if (bill) {
    throw new StudentError(
      "اس طالب علم کی فیس کا ریکارڈ موجود ہے — حذف نہیں ہو سکتا، حیثیت 'left' کریں۔",
      409,
    );
  }
  // 0006 (v9, coordinator merge): academic history is history too — a
  // student with attendance / marks / BISE / homework records cannot be
  // deleted (the FKs are RESTRICT now); archive with status 'left'.
  const [att] = await db
    .select({ id: attendance.id })
    .from(attendance)
    .where(and(eq(attendance.studentId, studentId), eq(attendance.schoolId, schoolId)))
    .limit(1);
  if (att) {
    throw new StudentError(
      "اس طالب علم کی حاضری کا ریکارڈ موجود ہے — حذف نہیں ہو سکتا، حیثیت 'left' کریں۔",
      409,
    );
  }
  const [mark] = await db
    .select({ id: marks.id })
    .from(marks)
    .where(and(eq(marks.studentId, studentId), eq(marks.schoolId, schoolId)))
    .limit(1);
  if (mark) {
    throw new StudentError(
      "اس طالب علم کی نمبروں کا ریکارڈ موجود ہے — حذف نہیں ہو سکتا، حیثیت 'left' کریں۔",
      409,
    );
  }
  const [bise] = await db
    .select({ id: biseEntries.id })
    .from(biseEntries)
    .where(and(eq(biseEntries.studentId, studentId), eq(biseEntries.schoolId, schoolId)))
    .limit(1);
  if (bise) {
    throw new StudentError(
      "اس طالب علم کی BISE کا ریکارڈ موجود ہے — حذف نہیں ہو سکتا، حیثیت 'left' کریں۔",
      409,
    );
  }
  const [hw] = await db
    .select({ id: homeworkSubmissions.id })
    .from(homeworkSubmissions)
    .where(and(eq(homeworkSubmissions.studentId, studentId), eq(homeworkSubmissions.schoolId, schoolId)))
    .limit(1);
  if (hw) {
    throw new StudentError(
      "اس طالب علم کی ہوم ورک کا ریکارڈ موجود ہے — حذف نہیں ہو سکتا، حیثیت 'left' کریں۔",
      409,
    );
  }
  const toDate = await todayForSchool(db, schoolId);
  return db.transaction(async (tx) => {
    const allotments = await tx
      .select()
      .from(hostelAllotments)
      .where(
        and(
          eq(hostelAllotments.studentId, studentId),
          eq(hostelAllotments.schoolId, schoolId),
          eq(hostelAllotments.status, "active"),
        ),
      )
      .for("update");
    for (const allot of allotments) {
      await tx
        .update(hostelAllotments)
        .set({ status: "vacated", toDate })
        .where(eq(hostelAllotments.id, allot.id));
      await tx
        .update(hostelBeds)
        .set({ status: "free" })
        .where(and(eq(hostelBeds.id, allot.bedId), eq(hostelBeds.schoolId, schoolId)));
      if (actor) {
        await logAudit(tx, {
          schoolId,
          actor: { kind: "user", user: actor },
          action: "hostel_vacated",
          entityType: "hostel_allotments",
          entityId: allot.id,
          detail: `الاٹمنٹ خالی کر دی گئی (${toDate}) — طالب علم حذف ہو رہا ہے`,
        });
      }
    }
    await tx.delete(students).where(eq(students.id, studentId));
    if (actor) {
      await logAudit(tx, {
        schoolId,
        actor: { kind: "user", user: actor },
        action: "student_deleted",
        entityType: "students",
        entityId: studentId,
        detail: `طالب علم "${row.name}" حذف کر دیا گیا${allotments.length > 0 ? " (ہاسٹل بستر خالی کر دیا گیا)" : ""}`,
      });
    }
    return { studentId, bedsVacated: allotments.length };
  });
}

export interface CreateStudentInput {
  classId: number;
  name: string;
  rollNo?: string;
  guardianName?: string;
  guardianPhone?: string;
  bForm?: string | null;
  dob?: string | null;
  address?: string | null;
  admissionDate: string;
  concessionPercent?: number;
  concessionFixed?: number;
  scholarshipNote?: string | null;
  photoData?: string | null;
  /** Branch (spec §15): null = main/default campus. Defaults to the class's branch when omitted. */
  branchId?: number | null;
}

export async function createStudent(db: Db, schoolId: number, input: CreateStudentInput, actor?: CurrentUser | null) {
  const name = input.name.trim();
  if (!name) throw new StudentError("طالب علم کا نام ضروری ہے۔", 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.admissionDate)) throw new StudentError("داخلہ کی تاریخ درست نہیں ہے۔", 400);
  if (input.dob && !/^\d{4}-\d{2}-\d{2}$/.test(input.dob)) throw new StudentError("تاریخ پیدائش درست نہیں ہے۔", 400);
  const photoData = validatePhotoData(input.photoData);
  const [cls] = await db
    .select()
    .from(classes)
    .where(and(eq(classes.id, input.classId), eq(classes.schoolId, schoolId)))
    .limit(1);
  if (!cls) throw new StudentError("کلاس نہیں ملی۔", 404);
  // Branch: a branch-scoped actor creates only in their own branch.
  // Otherwise the student's branch defaults to the CLASS's branch
  // (a class lives on one campus with its students), unless the caller
  // explicitly picks another branch in the school.
  let branchId: number | null = input.branchId ?? cls.branchId ?? null;
  if (actor && isBranchScoped(actor)) {
    if (input.branchId != null && input.branchId !== actor.branchId) {
      throw new StudentError("آپ صرف اپنی شاخ میں طالب علم شامل کر سکتے ہیں۔", 403);
    }
    if (cls.branchId !== null && cls.branchId !== actor.branchId) {
      throw new StudentError("یہ کلاس آپ کی شاخ کی نہیں ہے۔", 403);
    }
    branchId = actor.branchId;
  } else if (branchId !== null) {
    const [br] = await db
      .select({ id: branches.id })
      .from(branches)
      .where(and(eq(branches.id, branchId), eq(branches.schoolId, schoolId)))
      .limit(1);
    if (!br) throw new StudentError("شاخ نہیں ملی۔", 404);
  }
  const [row] = await db
    .insert(students)
    .values({
      schoolId,
      classId: input.classId,
      branchId,
      name,
      rollNo: (input.rollNo ?? "").trim(),
      guardianName: (input.guardianName ?? "").trim(),
      guardianPhone: (input.guardianPhone ?? "").trim(),
      bForm: input.bForm?.trim() || null,
      dob: input.dob || null,
      address: input.address?.trim() || null,
      admissionDate: input.admissionDate,
      concessionPercent: Math.max(0, Math.floor(input.concessionPercent ?? 0)),
      concessionFixed: Math.max(0, Math.floor(input.concessionFixed ?? 0)),
      scholarshipNote: input.scholarshipNote?.trim() || null,
      photoData,
    })
    .returning({ id: students.id });
  return row;
}

/**
 * List students in a school, role-scoped + teacher-masked + branch-scoped.
 * `branchId` (principal's filter): null = main campus only, undefined =
 * all branches. A branch-scoped user is FORCED to their own branch —
 * asking for another branch is 403, never an empty list that hides the
 * denial (deny-by-default).
 */
export async function listStudents(db: Db, user: CurrentUser, classId?: number, branchId?: number | null) {
  if (branchId !== undefined && isBranchScoped(user) && branchId !== user.branchId) {
    throw new StudentError("آپ صرف اپنی شاخ کے طلبہ دیکھ سکتے ہیں۔", 403);
  }
  const effectiveBranch = isBranchScoped(user) ? user.branchId : branchId;
  const studentIds = await visibleStudentIds(db, user);
  if (studentIds !== null && studentIds.length === 0) return [];
  const classIds = await visibleClassIds(db, user);
  // The class predicate only binds the query when there is no student
  // predicate (teacher/parent resolve via studentIds first). A
  // branch-admin with students but NO classes of their own must still
  // see their branch's students — a student can be in a branch while
  // their class is main-campus (createStudent allows a branch-scoped
  // actor to enrol into a main-campus class, the student's branch is
  // forced to theirs). The old unconditional empty-classIds return
  // hid exactly those students.
  if (studentIds === null && classIds !== null && classIds.length === 0) return [];
  const conditions = [eq(students.schoolId, user.schoolId)];
  if (classId != null) conditions.push(eq(students.classId, classId));
  if (effectiveBranch !== undefined) {
    if (effectiveBranch === null) conditions.push(sql`(${students.branchId} IS NULL)`);
    else conditions.push(eq(students.branchId, effectiveBranch));
  }
  if (studentIds !== null) conditions.push(inArray(students.id, studentIds));
  else if (classIds !== null) conditions.push(inArray(students.classId, classIds));
  const rows = await db
    .select()
    .from(students)
    .where(and(...conditions))
    .orderBy(asc(students.classId), asc(students.name));
  return rows.map((r) => maskStudentForRole(r, user));
}

/** Assign a teacher to classes (replaces their assignment set). */
export async function assignTeacherClasses(db: Db, schoolId: number, teacherId: number, classIds: number[], actor?: CurrentUser | null) {
  const [t] = await db
    .select()
    .from(users)
    .where(and(eq(users.id, teacherId), eq(users.schoolId, schoolId), eq(users.role, "teacher")))
    .limit(1);
  if (!t) throw new StudentError("استاد نہیں ملا۔", 404);
  // Branch (spec §15): a branch-scoped actor may only assign classes
  // in their own branch, to a teacher of the same branch (or a
  // school-wide teacher).
  if (actor && isBranchScoped(actor)) {
    if (t.branchId !== null && t.branchId !== actor.branchId) {
      throw new StudentError("یہ استاد آپ کی شاخ کا نہیں ہے۔", 403);
    }
  }
  const schoolClasses = await db.select({ id: classes.id, branchId: classes.branchId }).from(classes).where(eq(classes.schoolId, schoolId));
  const valid = new Set(schoolClasses.map((c) => c.id));
  let wanted = [...new Set(classIds)].filter((id) => valid.has(id));
  if (actor && isBranchScoped(actor)) {
    const inBranch = new Set(schoolClasses.filter((c) => c.branchId === actor.branchId).map((c) => c.id));
    wanted = wanted.filter((id) => inBranch.has(id));
    if (wanted.length !== [...new Set(classIds)].filter((id) => valid.has(id)).length) {
      throw new StudentError("آپ صرف اپنی شاخ کی کلاسیں دے سکتے ہیں۔", 403);
    }
  }
  await db.delete(teacherClasses).where(eq(teacherClasses.teacherId, teacherId));
  if (wanted.length > 0) {
    await db.insert(teacherClasses).values(wanted.map((classId) => ({ teacherId, classId })));
  }
  return { teacherId, classIds: wanted };
}

/** Link a parent user to children (replaces their link set). */
export async function linkParentStudents(db: Db, schoolId: number, parentId: number, studentIds: number[], actor?: CurrentUser | null) {
  const [p] = await db
    .select()
    .from(users)
    .where(and(eq(users.id, parentId), eq(users.schoolId, schoolId), eq(users.role, "parent")))
    .limit(1);
  if (!p) throw new StudentError("والدین کا اکاؤنٹ نہیں ملا۔", 404);
  // Branch (spec §15): a branch-scoped actor may only link children
  // in their own branch — and only to a parent of the same branch
  // (or a school-wide parent).
  if (actor && isBranchScoped(actor)) {
    if (p.branchId !== null && p.branchId !== actor.branchId) {
      throw new StudentError("یہ والدین آپ کی شاخ کے نہیں ہیں۔", 403);
    }
  }
  const schoolStudents = await db.select({ id: students.id, branchId: students.branchId }).from(students).where(eq(students.schoolId, schoolId));
  const valid = new Set(schoolStudents.map((s) => s.id));
  let wanted = [...new Set(studentIds)].filter((id) => valid.has(id));
  if (actor && isBranchScoped(actor)) {
    const inBranch = new Set(schoolStudents.filter((s) => s.branchId === actor.branchId).map((s) => s.id));
    wanted = wanted.filter((id) => inBranch.has(id));
    if (wanted.length !== [...new Set(studentIds)].filter((id) => valid.has(id)).length) {
      throw new StudentError("آپ صرف اپنی شاخ کے طلبہ سے جوڑ سکتے ہیں۔", 403);
    }
  }
  await db.delete(parentStudents).where(eq(parentStudents.parentId, parentId));
  if (wanted.length > 0) {
    await db.insert(parentStudents).values(wanted.map((studentId) => ({ parentId, studentId })));
  }
  return { parentId, studentIds: wanted };
}

import { and, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { examSubjects, exams, marks, students } from "@/db/schema";
import type { CurrentUser } from "./auth";
import { logAudit } from "./audit";
import { assertBranchClass, assertTeacherClass } from "./scope";

/**
 * marks.ts — save one mark (P2 audit wiring).
 *
 * The upsert + audit row commit in ONE transaction: a mark is never
 * written without its "marks_entry" audit record, and the audit row
 * never lands without the mark. Scoping (P0) is preserved: the exam,
 * subject and student are all resolved with the school predicate, and
 * a teacher may only mark their own class's exam for a student IN
 * that class.
 */

/** Error carrying an HTTP status for the marks route. */
export class MarksError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "MarksError";
    this.status = status;
  }
}

export async function saveMark(
  db: Db,
  user: CurrentUser,
  examId: number,
  input: { subjectId: number; studentId: number; obtained: number },
): Promise<{ markId: number; updated: boolean }> {
  return db.transaction(async (tx) => {
    const [exam] = await tx
      .select()
      .from(exams)
      .where(and(eq(exams.id, examId), eq(exams.schoolId, user.schoolId)))
      .limit(1);
    if (!exam) throw new MarksError("امتحان نہیں ملا۔", 404);

    // Branch (spec §15): a branch-scoped user may only mark exams of
    // a class in their own branch.
    if (!(await assertBranchClass(tx, user, exam.classId))) {
      throw new MarksError("یہ کلاس آپ کی شاخ کی نہیں ہے۔", 403);
    }

    if (user.role === "teacher") {
      // The check MUST run on this transaction's client (tx): the
      // helper used to read via the global getDb(), a SECOND connection
      // — on PGlite (one connection, one writer) that query blocks
      // forever behind this open transaction's write lock, hanging the
      // request and wedging every later write until restart (found
      // 23 Dec 2026 in the P0 role smoke). On real Postgres (pool) the
      // second connection worked, which is why only PGlite hung.
      if (!(await assertTeacherClass(tx, user, exam.classId))) {
        throw new MarksError("یہ کلاس آپ کی نہیں ہے۔", 403);
      }
    }

    const [subject] = await tx
      .select()
      .from(examSubjects)
      .where(
        and(
          eq(examSubjects.id, input.subjectId),
          eq(examSubjects.schoolId, user.schoolId),
          eq(examSubjects.examId, examId),
        ),
      )
      .limit(1);
    if (!subject) throw new MarksError("مضمون نہیں ملا۔", 404);
    if (input.obtained > subject.totalMarks) {
      throw new MarksError(`نمبر کل نمبروں (${subject.totalMarks}) سے زیادہ نہیں ہو سکتے۔`, 400);
    }

    const [student] = await tx
      .select()
      .from(students)
      .where(and(eq(students.id, input.studentId), eq(students.schoolId, user.schoolId)))
      .limit(1);
    if (!student) throw new MarksError("طالب علم نہیں ملا۔", 404);
    if (student.classId !== exam.classId) {
      throw new MarksError("طالب علم اس امتحان کی کلاس میں نہیں ہے۔", 400);
    }

    const [existing] = await tx
      .select()
      .from(marks)
      .where(
        and(
          eq(marks.examId, examId),
          eq(marks.subjectId, input.subjectId),
          eq(marks.studentId, input.studentId),
        ),
      )
      .limit(1);

    let markId: number;
    let updated: boolean;
    if (existing) {
      await tx.update(marks).set({ obtained: input.obtained }).where(eq(marks.id, existing.id));
      markId = existing.id;
      updated = true;
    } else {
      const [row] = await tx
        .insert(marks)
        .values({
          schoolId: user.schoolId,
          examId,
          subjectId: input.subjectId,
          studentId: input.studentId,
          obtained: input.obtained,
        })
        .returning({ id: marks.id });
      markId = row.id;
      updated = false;
    }

    await logAudit(tx, {
      schoolId: user.schoolId,
      actor: { kind: "user", user },
      action: "marks_entry",
      entityType: "marks",
      entityId: markId,
      detail: `نمبر درج — ${student.name} — ${exam.name} — ${subject.name}: ${input.obtained}/${subject.totalMarks} (${updated ? "اپڈیٹ" : "نیا"})۔`,
    });

    return { markId, updated };
  });
}

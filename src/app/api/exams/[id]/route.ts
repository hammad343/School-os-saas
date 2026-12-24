import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { examSubjects, exams, marks } from "@/db/schema";
import { authRole, authUser, err, loadSchoolRow, ok, parseId } from "@/lib/route-helpers";

/** GET /api/exams/[id] — exam + subjects + marks. P0: the old code
 * returned EVERY student's marks to any role, including parents and the
 * accountant. Teacher: only their class's exam (marks of that class).
 * Parent: only their own child's marks. Accountant: 403. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authUser();
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Exam id is required.", 400);
  const db = getDb();
  const exam = await loadSchoolRow(db, exams, id, r.user.schoolId);
  if (!exam) return err("امتحان نہیں ملا۔", 404);
  if (r.user.role === "accountant") return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  const { assertExamVisibleForClass, visibleStudentIds } = await import("@/lib/scope");
  if (!(await assertExamVisibleForClass(db, r.user, exam))) return err("امتحان نہیں ملا۔", 404);
  const subjects = await db.select().from(examSubjects).where(eq(examSubjects.examId, id));
  const allMarks = await db.select().from(marks).where(eq(marks.examId, id));
  const ids = await visibleStudentIds(db, r.user);
  const marksRows = ids === null ? allMarks : allMarks.filter((m) => ids.includes(m.studentId));
  return ok({ exam, subjects, marks: marksRows });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Exam id is required.", 400);
  const db = getDb();
  const exam = await loadSchoolRow(db, exams, id, r.user.schoolId);
  if (!exam) return err("امتحان نہیں ملا۔", 404);
  // Branch (spec §15): a branch-scoped user may only delete exams of
  // their own branch's classes.
  if (r.user.branchId !== null && r.user.branchId !== undefined) {
    const { loadBranchClass } = await import("@/lib/scope");
    if (!(await loadBranchClass(db, r.user, exam.classId))) return err("امتحان نہیں ملا۔", 404);
  }
  await db.delete(exams).where(eq(exams.id, id));
  return ok({ ok: true });
}

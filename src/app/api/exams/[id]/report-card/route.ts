import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { examSubjects, exams, marks, students } from "@/db/schema";
import { authUser, err, loadSchoolRow, ok, parseId } from "@/lib/route-helpers";
import { reportTotals } from "@/lib/academics";

/** GET /api/exams/[id]/report-card?studentId=N — subject-wise totals + % (parent: own child only). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authUser();
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  const studentId = Number(new URL(req.url).searchParams.get("studentId"));
  if (id === null || !Number.isInteger(studentId) || studentId <= 0) {
    return err("Exam and student ids are required.", 400);
  }
  const db = getDb();
  const exam = await loadSchoolRow(db, exams, id, r.user.schoolId);
  if (!exam) return err("امتحان نہیں ملا۔", 404);
  // P0: accountant gets 403; a teacher may only read report cards of
  // their own class (the old code checked the parent only).
  if (r.user.role === "accountant") return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  // Branch (spec §15): a branch-scoped user may only read report cards
  // of their own branch's classes.
  if (r.user.branchId !== null && r.user.branchId !== undefined) {
    const { loadBranchClass } = await import("@/lib/scope");
    if (!(await loadBranchClass(db, r.user, exam.classId))) return err("امتحان نہیں ملا۔", 404);
  }
  if (r.user.role === "parent") {
    const { getParentStudentIds } = await import("@/lib/auth");
    const ids = await getParentStudentIds(r.user.id);
    if (!ids.includes(studentId)) return err("طالب علم نہیں ملا۔", 404);
  }
  if (r.user.role === "teacher") {
    const { assertTeacherClass } = await import("@/lib/scope");
    if (!(await assertTeacherClass(db, r.user, exam.classId))) return err("امتحان نہیں ملا۔", 404);
  }
  const [student] = await db
    .select()
    .from(students)
    .where(and(eq(students.id, studentId), eq(students.schoolId, r.user.schoolId)))
    .limit(1);
  if (!student) return err("طالب علم نہیں ملا۔", 404);
  // Branch (spec §15): a branch-scoped user may only read report cards
  // of their own branch's students.
  if (r.user.branchId !== null && r.user.branchId !== undefined && student.branchId !== r.user.branchId) {
    return err("طالب علم نہیں ملا۔", 404);
  }
  const subjects = await db.select().from(examSubjects).where(eq(examSubjects.examId, id));
  const marksRows = await db
    .select()
    .from(marks)
    .where(and(eq(marks.examId, id), eq(marks.studentId, studentId)));
  const bySubject = new Map(marksRows.map((m) => [m.subjectId, m.obtained]));
  const rows = subjects.map((s) => ({
    subjectId: s.id,
    subject: s.name,
    totalMarks: s.totalMarks,
    obtained: bySubject.get(s.id) ?? null,
  }));
  const totals = reportTotals(rows.filter((x) => x.obtained !== null).map((x) => ({ obtained: x.obtained as number, totalMarks: x.totalMarks })));
  return ok({ exam: { id: exam.id, name: exam.name }, student: { id: student.id, name: student.name, rollNo: student.rollNo }, subjects: rows, totals });
}

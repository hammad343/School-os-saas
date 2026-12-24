import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { examSubjects, exams, marks, students } from "@/db/schema";
import { authUser, err, loadSchoolRow, ok, parseId } from "@/lib/route-helpers";
import { rankMerit } from "@/lib/academics";

/** GET /api/exams/[id]/merit — merit list: rank by total % (competition ranking, ties share a rank).
 * P0: the old code returned every student's marks to any role. Teacher:
 * only their class's exam. Parent: only their own child's row.
 * Accountant: 403. */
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
  const total = subjects.reduce((s, x) => s + x.totalMarks, 0);
  const allMarks = await db.select().from(marks).where(eq(marks.examId, id));
  const ids = await visibleStudentIds(db, r.user);
  const marksRows = ids === null ? allMarks : allMarks.filter((m) => ids.includes(m.studentId));
  const byStudent = new Map<number, number>();
  for (const m of marksRows) byStudent.set(m.studentId, (byStudent.get(m.studentId) ?? 0) + m.obtained);
  const rows: Array<{ studentId: number; name: string; rollNo: string; obtained: number; total: number }> = [];
  for (const [studentId, obtained] of byStudent) {
    const [st] = await db
      .select()
      .from(students)
      .where(and(eq(students.id, studentId), eq(students.schoolId, r.user.schoolId)))
      .limit(1);
    if (!st) continue;
    rows.push({ studentId, name: st.name, rollNo: st.rollNo, obtained, total });
  }
  return ok({ exam: { id: exam.id, name: exam.name }, merit: rankMerit(rows) });
}

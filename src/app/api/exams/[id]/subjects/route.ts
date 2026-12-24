import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { examSubjects, exams } from "@/db/schema";
import { authRole, err, loadSchoolRow, ok, parseId } from "@/lib/route-helpers";

/** POST /api/exams/[id]/subjects — add a subject to an exam (principal / admin / teacher). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin", "teacher");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Exam id is required.", 400);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid subject data.", 400);
  const name = String(body.name ?? "").trim();
  const totalMarks = Math.floor(Number(body.totalMarks));
  if (!name) return err("مضمون کا نام ضروری ہے۔", 400);
  if (!Number.isFinite(totalMarks) || totalMarks <= 0) return err("کل نمبر درست نہیں ہیں۔", 400);
  const db = getDb();
  const exam = await loadSchoolRow(db, exams, id, r.user.schoolId);
  if (!exam) return err("امتحان نہیں ملا۔", 404);
  // P0: a teacher may only add subjects to an exam of their own class.
  if (r.user.role === "teacher") {
    const { assertTeacherClass } = await import("@/lib/scope");
    if (!(await assertTeacherClass(db, r.user, exam.classId))) {
      return err("یہ کلاس آپ کی نہیں ہے۔", 403);
    }
  }
  // Branch (spec §15): a branch-scoped user may only add subjects to
  // an exam of their own branch's class.
  if (r.user.branchId !== null && r.user.branchId !== undefined) {
    const { loadBranchClass } = await import("@/lib/scope");
    if (!(await loadBranchClass(db, r.user, exam.classId))) return err("امتحان نہیں ملا۔", 404);
  }
  const [row] = await db
    .insert(examSubjects)
    .values({ schoolId: r.user.schoolId, examId: id, name, totalMarks })
    .returning({ id: examSubjects.id });
  return ok({ ok: true, subjectId: row.id }, 201);
}

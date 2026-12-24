import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { homework, homeworkSubmissions, students } from "@/db/schema";
import { authUser, err, loadSchoolRow, ok, parseId } from "@/lib/route-helpers";

/** POST /api/homework/[id]/submit — mark a student's submission (principal / admin / teacher). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authUser();
  if ("response" in r) return r.response;
  if (!["principal", "admin", "teacher"].includes(r.user.role)) {
    return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  }
  const id = parseId((await params).id);
  if (id === null) return err("Homework id is required.", 400);
  const body = await req.json().catch(() => null);
  const studentId = Number(body?.studentId);
  if (!Number.isInteger(studentId) || studentId <= 0) return err("Student id is required.", 400);
  const db = getDb();
  const hw = await loadSchoolRow(db, homework, id, r.user.schoolId);
  if (!hw) return err("ہوم ورک نہیں ملا۔", 404);
  // P0: a teacher may only mark submissions for their own classes, and
  // only for a student in the homework's class.
  if (r.user.role === "teacher") {
    const { assertTeacherClass } = await import("@/lib/scope");
    if (!(await assertTeacherClass(db, r.user, hw.classId))) {
      return err("یہ کلاس آپ کی نہیں ہے۔", 403);
    }
  }
  // M2: a branch-scoped user may only mark submissions for homework of
  // their own branch's classes.
  const { assertBranchClass } = await import("@/lib/scope");
  if (!(await assertBranchClass(db, r.user, hw.classId))) {
    return err("یہ کلاس آپ کی شاخ کی نہیں ہے۔", 403);
  }
  const [st] = await db
    .select()
    .from(students)
    .where(and(eq(students.id, studentId), eq(students.schoolId, r.user.schoolId)))
    .limit(1);
  if (!st) return err("طالب علم نہیں ملا۔", 404);
  if (st.classId !== hw.classId) return err("طالب علم اس ہوم ورک کی کلاس میں نہیں ہے۔", 400);
  const [existing] = await db
    .select()
    .from(homeworkSubmissions)
    .where(and(eq(homeworkSubmissions.homeworkId, id), eq(homeworkSubmissions.studentId, studentId)))
    .limit(1);
  if (existing) {
    await db
      .update(homeworkSubmissions)
      .set({ submitted: true, submittedAt: new Date() })
      .where(eq(homeworkSubmissions.id, existing.id));
    return ok({ ok: true, submissionId: existing.id, updated: true });
  }
  const [row] = await db
    .insert(homeworkSubmissions)
    .values({ schoolId: r.user.schoolId, homeworkId: id, studentId, submitted: true, submittedAt: new Date() })
    .returning({ id: homeworkSubmissions.id });
  return ok({ ok: true, submissionId: row.id }, 201);
}

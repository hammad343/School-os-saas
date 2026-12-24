import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { students } from "@/db/schema";
import { authRole, authUser, err, loadSchoolRow, ok, parseId } from "@/lib/route-helpers";
import { maskStudentForRole } from "@/lib/scope";

/** GET /api/students/[id] — one student, school-scoped, teacher-masked.
 * P0: teacher sees only students in assigned classes (the old code
 * checked the parent but never the teacher). Wrong-school id → 404.
 * Branch (spec §15): a branch-scoped user sees only their own branch's
 * students — another branch's id is 404, never data. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authUser();
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Student id is required.", 400);
  const row = await loadSchoolRow(getDb(), students, id, r.user.schoolId);
  if (!row) return err("طالب علم نہیں ملا۔", 404);
  if (r.user.branchId !== null && r.user.branchId !== undefined && row.branchId !== r.user.branchId) {
    return err("طالب علم نہیں ملا۔", 404);
  }
  if (r.user.role === "parent") {
    const { getParentStudentIds } = await import("@/lib/auth");
    const ids = await getParentStudentIds(r.user.id);
    if (!ids.includes(id)) return err("طالب علم نہیں ملا۔", 404);
  }
  if (r.user.role === "teacher") {
    const { assertTeacherClass } = await import("@/lib/scope");
    if (!(await assertTeacherClass(getDb(), r.user, row.classId))) return err("طالب علم نہیں ملا۔", 404);
  }
  return ok({ student: maskStudentForRole(row as never, r.user) });
}

/** PATCH /api/students/[id] — update (principal / admin). Branch-scoped actors edit only their own branch's students; changing the class to one in another branch moves the student's branch with it. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Student id is required.", 400);
  const db = getDb();
  const row = await loadSchoolRow(db, students, id, r.user.schoolId);
  if (!row) return err("طالب علم نہیں ملا۔", 404);
  if (r.user.branchId !== null && r.user.branchId !== undefined && row.branchId !== r.user.branchId) {
    return err("طالب علم نہیں ملا۔", 404);
  }
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid student data.", 400);
  const patch: Record<string, unknown> = {};
  for (const k of ["name", "rollNo", "guardianName", "guardianPhone", "bForm", "dob", "address", "scholarshipNote"]) {
    if (body[k] !== undefined) patch[k] = body[k] === "" ? null : body[k];
  }
  // LOW (v9): PATCH used to skip the 200 KB photo limit and the type
  // check entirely — a multi-MB or non-image value could be stored.
  if (body.photoData !== undefined) {
    const { validatePhotoData, StudentError } = await import("@/lib/students");
    try {
      patch.photoData = validatePhotoData(body.photoData);
    } catch (e) {
      if (e instanceof StudentError) return err(e.message, e.status);
      throw e;
    }
  }
  for (const k of ["concessionPercent", "concessionFixed"]) {
    if (body[k] !== undefined) patch[k] = Math.max(0, Math.floor(Number(body[k]) || 0));
  }
  if (body.status && ["active", "alumni", "left"].includes(String(body.status))) patch.status = body.status;
  if (body.alumniYear !== undefined) patch.alumniYear = body.alumniYear ? Number(body.alumniYear) : null;
  if (body.alumniContact !== undefined) patch.alumniContact = body.alumniContact || null;
  if (body.nextInstitution !== undefined) patch.nextInstitution = body.nextInstitution || null;
  if (body.classId !== undefined) {
    const { classes } = await import("@/db/schema");
    const [cls] = await db
      .select()
      .from(classes)
      .where(and(eq(classes.id, Number(body.classId)), eq(classes.schoolId, r.user.schoolId)))
      .limit(1);
    if (!cls) return err("کلاس نہیں ملی۔", 404);
    // Branch (spec §15): a branch-scoped actor may not move a student
    // into another branch's class; a school-wide move follows the new
    // class's branch (student and class stay on one campus).
    if (r.user.branchId !== null && r.user.branchId !== undefined && cls.branchId !== r.user.branchId) {
      return err("یہ کلاس آپ کی شاخ کی نہیں ہے۔", 403);
    }
    patch.classId = Number(body.classId);
    patch.branchId = cls.branchId ?? null;
  }
  await db.update(students).set(patch).where(eq(students.id, id));
  return ok({ ok: true });
}

/** DELETE /api/students/[id] — principal only. C4 + M5 (v9): refused
 * while the student has any fee history (archive with status `left`
 * instead); an active hostel allotment is vacated in the same
 * transaction, so the bed does not stay "occupied". */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Student id is required.", 400);
  const db = getDb();
  const row = await loadSchoolRow(db, students, id, r.user.schoolId);
  if (!row) return err("طالب علم نہیں ملا۔", 404);
  const { deleteStudent, StudentError } = await import("@/lib/students");
  try {
    const result = await deleteStudent(db, r.user.schoolId, id, r.user);
    return ok({ ok: true, ...result });
  } catch (e) {
    if (e instanceof StudentError) return err(e.message, e.status);
    throw e;
  }
}

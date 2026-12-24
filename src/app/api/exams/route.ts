import { NextResponse } from "next/server";
import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { classes, exams } from "@/db/schema";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";

/** GET /api/exams — exams in this school. P0: teacher sees only their
 * own classes' exams, parent only their children's classes' exams.
 * POST — create (principal / admin / teacher). */
export async function GET() {
  const r = await authUser();
  if ("response" in r) return r.response;
  const db = getDb();
  const { visibleClassIdsForLists } = await import("@/lib/scope");
  const classIds = await visibleClassIdsForLists(db, r.user);
  const conditions = [eq(exams.schoolId, r.user.schoolId)];
  if (classIds !== null) {
    if (classIds.length === 0) return ok({ exams: [] });
    conditions.push(inArray(exams.classId, classIds));
  }
  const rows = await db
    .select()
    .from(exams)
    .where(and(...conditions))
    .orderBy(asc(exams.date));
  return ok({ exams: rows });
}

export async function POST(req: Request) {
  const r = await authRole("principal", "admin", "teacher");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid exam data.", 400);
  const name = String(body.name ?? "").trim();
  const classId = Number(body.classId);
  const date = body.date ? String(body.date) : null;
  if (!name) return err("امتحان کا نام ضروری ہے۔", 400);
  if (!Number.isInteger(classId) || classId <= 0) return err("Class id is required.", 400);
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return err("تاریخ YYYY-MM-DD کی شکل میں لکھیں۔", 400);
  const db = getDb();
  const [cls] = await db
    .select()
    .from(classes)
    .where(and(eq(classes.id, classId), eq(classes.schoolId, r.user.schoolId)))
    .limit(1);
  if (!cls) return err("کلاس نہیں ملی۔", 404);
  if (r.user.role === "teacher") {
    const { assertTeacherClass } = await import("@/lib/scope");
    if (!(await assertTeacherClass(db, r.user, classId))) return err("یہ کلاس آپ کی نہیں ہے۔", 403);
  }
  // Branch (spec §15): a branch-scoped user may only create exams for
  // a class in their own branch.
  if (r.user.branchId !== null && r.user.branchId !== undefined && cls.branchId !== r.user.branchId) {
    return err("یہ کلاس آپ کی شاخ کی نہیں ہے۔", 403);
  }
  const [row] = await db.insert(exams).values({ schoolId: r.user.schoolId, name, classId, date }).returning({ id: exams.id });
  return ok({ ok: true, examId: row.id }, 201);
}

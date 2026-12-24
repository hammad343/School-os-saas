import { NextResponse } from "next/server";
import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { classes, homework } from "@/db/schema";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";
import { isBranchScoped } from "@/lib/scope";

/** GET /api/homework?classId=N — homework (teacher: assigned classes only). POST — create (principal / admin / teacher). */
export async function GET(req: Request) {
  const r = await authUser();
  if ("response" in r) return r.response;
  const classId = Number(new URL(req.url).searchParams.get("classId") ?? NaN);
  const conditions = [eq(homework.schoolId, r.user.schoolId)];
  if (Number.isInteger(classId)) conditions.push(eq(homework.classId, classId));
  if (r.user.role === "teacher") {
    const { getTeacherClassIds } = await import("@/lib/auth");
    const ids = await getTeacherClassIds(r.user.id);
    if (ids.length === 0) return ok({ homework: [] });
    conditions.push(inArray(homework.classId, ids));
  }
  // P0: a parent sees homework only for their children's classes (the
  // old code returned every class's homework to parents).
  if (r.user.role === "parent") {
    const { getParentClassIds } = await import("@/lib/scope");
    const ids = await getParentClassIds(getDb(), r.user);
    if (ids.length === 0) return ok({ homework: [] });
    conditions.push(inArray(homework.classId, ids));
  }
  // M2: a branch-scoped user sees only their own branch's classes'
  // homework (visibleClassIdsForLists is branch-aware for every role).
  if (isBranchScoped(r.user)) {
    const { visibleClassIdsForLists } = await import("@/lib/scope");
    const ids = await visibleClassIdsForLists(getDb(), r.user);
    if (ids !== null) {
      if (ids.length === 0) return ok({ homework: [] });
      conditions.push(inArray(homework.classId, ids));
    }
  }
  const rows = await getDb()
    .select()
    .from(homework)
    .where(and(...conditions))
    .orderBy(asc(homework.dueDate));
  return ok({ homework: rows });
}

export async function POST(req: Request) {
  const r = await authRole("principal", "admin", "teacher");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid homework data.", 400);
  const classId = Number(body.classId);
  const subject = String(body.subject ?? "").trim();
  const title = String(body.title ?? "").trim();
  const dueDate = String(body.dueDate ?? "");
  if (!Number.isInteger(classId) || classId <= 0 || !subject || !title || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    return err("کلاس، مضمون، عنوان اور آخری تاریخ درست لکھیں۔", 400);
  }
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
  // M2: a branch-scoped user may only create homework for a class in
  // their own branch (the old code let a branch-admin write to any
  // branch's class).
  const { assertBranchClass } = await import("@/lib/scope");
  if (!(await assertBranchClass(db, r.user, classId))) return err("یہ کلاس آپ کی شاخ کی نہیں ہے۔", 403);
  const [row] = await db
    .insert(homework)
    .values({ schoolId: r.user.schoolId, classId, subject, title, dueDate, createdBy: r.user.id })
    .returning({ id: homework.id });
  return ok({ ok: true, homeworkId: row.id }, 201);
}

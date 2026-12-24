import { NextResponse } from "next/server";
import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { classes, lessonPlans } from "@/db/schema";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";

/** GET /api/lesson-plans?classId=N — weekly lesson plans. P0: teacher
 * sees only their own classes' plans, parent only their children's
 * classes'; accountant gets 403. POST — create (principal / admin / teacher). */
export async function GET(req: Request) {
  const r = await authUser();
  if ("response" in r) return r.response;
  if (r.user.role === "accountant") return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  const classId = Number(new URL(req.url).searchParams.get("classId") ?? NaN);
  const conditions = [eq(lessonPlans.schoolId, r.user.schoolId)];
  if (Number.isInteger(classId)) conditions.push(eq(lessonPlans.classId, classId));
  const { visibleClassIdsForLists } = await import("@/lib/scope");
  const classIds = await visibleClassIdsForLists(getDb(), r.user);
  if (classIds !== null) {
    if (classIds.length === 0) return ok({ lessonPlans: [] });
    conditions.push(inArray(lessonPlans.classId, classIds));
  }
  const rows = await getDb()
    .select()
    .from(lessonPlans)
    .where(and(...conditions))
    .orderBy(asc(lessonPlans.weekStart));
  return ok({ lessonPlans: rows });
}

export async function POST(req: Request) {
  const r = await authRole("principal", "admin", "teacher");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid lesson plan data.", 400);
  const classId = Number(body.classId);
  const subject = String(body.subject ?? "").trim();
  const weekStart = String(body.weekStart ?? "");
  const topic = String(body.topic ?? "").trim();
  if (!Number.isInteger(classId) || classId <= 0 || !subject || !topic || !/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) {
    return err("کلاس، مضمون، ہفتہ اور موضوع درست لکھیں۔", 400);
  }
  const db = getDb();
  const [cls] = await db
    .select()
    .from(classes)
    .where(and(eq(classes.id, classId), eq(classes.schoolId, r.user.schoolId)))
    .limit(1);
  if (!cls) return err("کلاس نہیں ملی۔", 404);
  // P0: a teacher may only write plans for their own classes.
  if (r.user.role === "teacher") {
    const { assertTeacherClass } = await import("@/lib/scope");
    if (!(await assertTeacherClass(db, r.user, classId))) return err("یہ کلاس آپ کی نہیں ہے۔", 403);
  }
  // M2: a branch-scoped user may only write plans for a class in their
  // own branch (the old code let a branch-admin write to any branch).
  const { assertBranchClass } = await import("@/lib/scope");
  if (!(await assertBranchClass(db, r.user, classId))) return err("یہ کلاس آپ کی شاخ کی نہیں ہے۔", 403);
  const [row] = await db
    .insert(lessonPlans)
    .values({ schoolId: r.user.schoolId, classId, subject, weekStart, topic, objectives: String(body.objectives ?? "") })
    .returning({ id: lessonPlans.id });
  return ok({ ok: true, planId: row.id }, 201);
}

import { NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { classes, timetable } from "@/db/schema";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";
import { isTeacherOfSchool } from "@/lib/scope";

/** GET /api/timetable?classId=N — grid for a class. POST — add one slot (principal / admin / teacher). */
export async function GET(req: Request) {
  const r = await authUser();
  if ("response" in r) return r.response;
  const classId = Number(new URL(req.url).searchParams.get("classId"));
  if (!Number.isInteger(classId) || classId <= 0) return err("classId is required.", 400);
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
  const rows = await db
    .select()
    .from(timetable)
    .where(and(eq(timetable.schoolId, r.user.schoolId), eq(timetable.classId, classId)))
    .orderBy(asc(timetable.day), asc(timetable.period));
  return ok({ timetable: rows });
}

export async function POST(req: Request) {
  const r = await authRole("principal", "admin", "teacher");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid timetable data.", 400);
  const classId = Number(body.classId);
  const day = Math.floor(Number(body.day));
  const period = Math.floor(Number(body.period));
  const subject = String(body.subject ?? "").trim();
  if (!Number.isInteger(classId) || classId <= 0 || day < 0 || day > 5 || period < 1 || period > 8 || !subject) {
    return err("کلاس، دن، پیریڈ اور مضمون درست لکھیں۔", 400);
  }
  const db = getDb();
  const [cls] = await db
    .select()
    .from(classes)
    .where(and(eq(classes.id, classId), eq(classes.schoolId, r.user.schoolId)))
    .limit(1);
  if (!cls) return err("کلاس نہیں ملی۔", 404);
  // P0: a teacher may only edit their own classes' timetable.
  if (r.user.role === "teacher") {
    const { assertTeacherClass } = await import("@/lib/scope");
    if (!(await assertTeacherClass(db, r.user, classId))) return err("یہ کلاس آپ کی نہیں ہے۔", 403);
  }
  const [existing] = await db
    .select()
    .from(timetable)
    .where(and(eq(timetable.classId, classId), eq(timetable.day, day), eq(timetable.period, period)))
    .limit(1);
  if (existing) return err("اس دن اور پیریڈ میں پہلے سے سبق ہے۔", 409);
  // H8: the teacher must be a teacher of THIS school — an unchecked id
  // from another school poisons every later backup (restore rejects it).
  const teacherId = body.teacherId ? Number(body.teacherId) : null;
  if (teacherId !== null && !(await isTeacherOfSchool(db, r.user.schoolId, teacherId))) {
    return err("استاد اس اسکول کا نہیں ہے۔", 400);
  }
  const [row] = await db
    .insert(timetable)
    .values({
      schoolId: r.user.schoolId,
      classId,
      day,
      period,
      subject,
      teacherId,
      room: body.room ? String(body.room) : null,
    })
    .returning({ id: timetable.id });
  return ok({ ok: true, slotId: row.id }, 201);
}

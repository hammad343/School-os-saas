import { NextResponse } from "next/server";
import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { attendance, classes, students } from "@/db/schema";
import { authUser, err, ok } from "@/lib/route-helpers";
import { markAttendance, AttendanceError } from "@/lib/attendance";
import { visibleClassIds, visibleStudentIds } from "@/lib/scope";

/**
 * GET /api/attendance?classId=N&date=YYYY-MM-DD — register for one class+date.
 * Teacher: assigned classes only. Parent: linked children only.
 * POST /api/attendance — mark a whole class register (principal / admin / teacher).
 */
export async function GET(req: Request) {
  const r = await authUser();
  if ("response" in r) return r.response;
  const params = new URL(req.url).searchParams;
  const classId = Number(params.get("classId"));
  const date = params.get("date") ?? "";
  if (!Number.isInteger(classId) || classId <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return err("classId and date (YYYY-MM-DD) are required.", 400);
  }
  const db = getDb();
  const [cls] = await db
    .select()
    .from(classes)
    .where(and(eq(classes.id, classId), eq(classes.schoolId, r.user.schoolId)))
    .limit(1);
  if (!cls) return err("کلاس نہیں ملی۔", 404);
  const classIds = await visibleClassIds(db, r.user);
  if (classIds !== null && !classIds.includes(classId)) return err("یہ کلاس آپ کی نہیں ہے۔", 403);
  const studentIds = await visibleStudentIds(db, r.user);
  const rows = await db
    .select()
    .from(attendance)
    .where(and(eq(attendance.schoolId, r.user.schoolId), eq(attendance.classId, classId), eq(attendance.date, date)))
    .orderBy(asc(attendance.studentId));
  const filtered = studentIds === null ? rows : rows.filter((x) => studentIds.includes(x.studentId));
  const classStudents = await db
    .select()
    .from(students)
    .where(and(eq(students.schoolId, r.user.schoolId), eq(students.classId, classId)))
    .orderBy(asc(students.name));
  const visibleStudents = studentIds === null ? classStudents : classStudents.filter((s) => studentIds.includes(s.id));
  return ok({ attendance: filtered, students: visibleStudents });
}

export async function POST(req: Request) {
  const r = await authUser();
  if ("response" in r) return r.response;
  if (!["principal", "admin", "teacher"].includes(r.user.role)) {
    return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  }
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid attendance data.", 400);
  try {
    const result = await markAttendance(getDb(), r.user, {
      classId: Number(body.classId),
      date: String(body.date ?? ""),
      marks: Array.isArray(body.marks) ? body.marks : [],
    });
    return ok({ ok: true, ...result });
  } catch (e) {
    if (e instanceof AttendanceError) return err(e.message, e.status);
    throw e;
  }
}

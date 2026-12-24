import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { classes, timetable } from "@/db/schema";
import { authRole, err, ok } from "@/lib/route-helpers";
import { generateTimetable } from "@/lib/academics";

/**
 * POST /api/timetable/generate — greedy place-all generator (CONTRACT):
 * no teacher/class/room double-booked in the same day+period; hard
 * subjects (Math, Science) prefer periods 1–2; reports unplaced count.
 * Existing slots for the class are replaced.
 */
export async function POST(req: Request) {
  const r = await authRole("principal", "admin", "teacher");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || !Array.isArray(body.subjects)) return err("Invalid generator data.", 400);
  const classId = Number(body.classId);
  if (!Number.isInteger(classId) || classId <= 0) return err("Class id is required.", 400);
  const db = getDb();
  const [cls] = await db
    .select()
    .from(classes)
    .where(and(eq(classes.id, classId), eq(classes.schoolId, r.user.schoolId)))
    .limit(1);
  if (!cls) return err("کلاس نہیں ملی۔", 404);
  // P0: a teacher may only generate a timetable for their own class
  // (the old code let any teacher replace any class's timetable).
  if (r.user.role === "teacher") {
    const { assertTeacherClass } = await import("@/lib/scope");
    if (!(await assertTeacherClass(db, r.user, classId))) return err("یہ کلاس آپ کی نہیں ہے۔", 403);
  }
  const subjects = body.subjects
    .map((s: Record<string, unknown>) => ({
      name: String(s.name ?? "").trim(),
      weekly: Math.floor(Number(s.weekly ?? 0)),
      teacherId: s.teacherId ? Number(s.teacherId) : null,
      room: s.room ? String(s.room) : null,
    }))
    .filter((s: { name: string; weekly: number }) => s.name && s.weekly > 0);
  if (subjects.length === 0) return err("کم از کم ایک مضمون درکار ہے۔", 400);
  // H8: every named teacher must be a teacher of THIS school — checked
  // BEFORE any write, so one bad id cannot wipe the class timetable
  // (the old code deleted first and validated never).
  const { isTeacherOfSchool } = await import("@/lib/scope");
  for (const s of subjects) {
    if (s.teacherId !== null && !(await isTeacherOfSchool(db, r.user.schoolId, s.teacherId))) {
      return err(`استاد درست نہیں ہے (${s.name}) — صرف اس اسکول کا استاد منتخب کریں۔`, 400);
    }
  }
  // Slots already booked elsewhere in the school (other classes).
  const occupied = await db
    .select()
    .from(timetable)
    .where(eq(timetable.schoolId, r.user.schoolId));
  const result = generateTimetable(subjects, {
    occupied: occupied.filter((o) => o.classId !== classId).map((o) => ({ day: o.day, period: o.period, teacherId: o.teacherId, room: o.room })),
  });
  // M6: delete-then-insert in ONE transaction — an insert failure (bad
  // data, a unique-key clash) no longer leaves the class with no
  // timetable at all.
  await db.transaction(async (tx) => {
    await tx.delete(timetable).where(and(eq(timetable.schoolId, r.user.schoolId), eq(timetable.classId, classId)));
    if (result.placements.length > 0) {
      await tx.insert(timetable).values(
        result.placements.map((p) => ({
          schoolId: r.user.schoolId,
          classId,
          day: p.day,
          period: p.period,
          subject: p.subject,
          teacherId: p.teacherId,
          room: p.room,
        })),
      );
    }
  });
  return ok({ ok: true, placed: result.placements.length, unplaced: result.unplaced, unplacedBySubject: result.unplacedBySubject });
}

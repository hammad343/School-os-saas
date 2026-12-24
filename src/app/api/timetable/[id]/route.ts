import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { timetable } from "@/db/schema";
import { authRole, err, loadSchoolRow, ok, parseId } from "@/lib/route-helpers";

/** DELETE /api/timetable/[id] — remove one slot (principal / admin / teacher). */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin", "teacher");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Slot id is required.", 400);
  const db = getDb();
  const row = await loadSchoolRow(db, timetable, id, r.user.schoolId);
  if (!row) return err("سلاٹ نہیں ملا۔", 404);
  // M3: a teacher may only delete slots of a class they are assigned
  // to (the old code let a teacher with NO classes delete any slot),
  // and a branch-scoped user only slots of their own branch's classes.
  const { assertBranchClass, assertTeacherClass } = await import("@/lib/scope");
  if (r.user.role === "teacher" && !(await assertTeacherClass(db, r.user, row.classId))) {
    return err("یہ کلاس آپ کی نہیں ہے۔", 403);
  }
  if (!(await assertBranchClass(db, r.user, row.classId))) {
    return err("یہ کلاس آپ کی شاخ کی نہیں ہے۔", 403);
  }
  await db.delete(timetable).where(eq(timetable.id, id));
  return ok({ ok: true });
}

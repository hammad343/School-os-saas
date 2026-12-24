import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { biseEntries, students } from "@/db/schema";
import { authRole, err, loadSchoolRow, ok, parseId } from "@/lib/route-helpers";

/** PATCH /api/bise/[id] — update challan / status (principal / admin / teacher). DELETE — principal / admin. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin", "teacher");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Entry id is required.", 400);
  const db = getDb();
  const row = await loadSchoolRow(db, biseEntries, id, r.user.schoolId);
  if (!row) return err("اندراج نہیں ملا۔", 404);
  // P0: a teacher may only edit entries for their own classes.
  if (r.user.role === "teacher") {
    const { assertTeacherClass } = await import("@/lib/scope");
    const [st] = await db
      .select()
      .from(students)
      .where(and(eq(students.id, row.studentId), eq(students.schoolId, r.user.schoolId)))
      .limit(1);
    if (!st || !(await assertTeacherClass(db, r.user, st.classId))) {
      return err("یہ کلاس آپ کی نہیں ہے۔", 403);
    }
  }
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid data.", 400);
  const patch: Record<string, unknown> = {};
  if (body.challanNo !== undefined) patch.challanNo = body.challanNo ? String(body.challanNo) : null;
  if (body.challanPaid !== undefined) patch.challanPaid = body.challanPaid === true;
  if (body.status && ["ready", "incomplete", "submitted"].includes(String(body.status))) patch.status = body.status;
  await db.update(biseEntries).set(patch).where(eq(biseEntries.id, id));
  return ok({ ok: true });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Entry id is required.", 400);
  const db = getDb();
  const row = await loadSchoolRow(db, biseEntries, id, r.user.schoolId);
  if (!row) return err("اندراج نہیں ملا۔", 404);
  await db.delete(biseEntries).where(eq(biseEntries.id, id));
  return ok({ ok: true });
}

import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { biseEntries } from "@/db/schema";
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
  // N5 (v11): the entry's student must be in the caller's branch — a
  // branch-scoped user asking for another branch's entry gets 403
  // (the old code checked only the school). Deny by default: a
  // missing / other-branch student resolves to nothing here.
  const { loadBranchStudent } = await import("@/lib/scope");
  const st = await loadBranchStudent(db, r.user, row.studentId);
  if (!st) return err("یہ اندراج آپ کی شاخ کا نہیں ہے۔", 403);
  // P0: a teacher may only edit entries for their own classes.
  if (r.user.role === "teacher") {
    const { assertTeacherClass } = await import("@/lib/scope");
    if (!(await assertTeacherClass(db, r.user, st.classId))) {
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
  // N5 (v11): same branch gate as PATCH — a branch admin may not
  // delete another branch's entry.
  const { loadBranchStudent } = await import("@/lib/scope");
  if (!(await loadBranchStudent(db, r.user, row.studentId))) {
    return err("یہ اندراج آپ کی شاخ کا نہیں ہے۔", 403);
  }
  await db.delete(biseEntries).where(eq(biseEntries.id, id));
  return ok({ ok: true });
}

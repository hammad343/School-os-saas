import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { staff } from "@/db/schema";
import { authRole, authUser, err, loadSchoolRow, ok, parseId } from "@/lib/route-helpers";

/** GET /api/staff/[id] — one staff member. PATCH — update. DELETE — principal only. Accountant rejected (payroll data). Branch (spec §15): a branch-scoped user sees only their own branch's staff. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authUser();
  if ("response" in r) return r.response;
  // P0: staff records are principal / admin ONLY (see staff/route.ts).
  if (!["principal", "admin"].includes(r.user.role)) return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  const id = parseId((await params).id);
  if (id === null) return err("Staff id is required.", 400);
  const row = await loadSchoolRow(getDb(), staff, id, r.user.schoolId);
  if (!row) return err("عملہ نہیں ملا۔", 404);
  if (r.user.branchId !== null && r.user.branchId !== undefined && row.branchId !== r.user.branchId) {
    return err("عملہ نہیں ملا۔", 404);
  }
  return ok({ staff: row });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Staff id is required.", 400);
  const db = getDb();
  const row = await loadSchoolRow(db, staff, id, r.user.schoolId);
  if (!row) return err("عملہ نہیں ملا۔", 404);
  if (r.user.branchId !== null && r.user.branchId !== undefined && row.branchId !== r.user.branchId) {
    return err("عملہ نہیں ملا۔", 404);
  }
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid staff data.", 400);
  const patch: Record<string, unknown> = {};
  if (body.name !== undefined) patch.name = String(body.name).trim();
  if (body.jobTitle !== undefined) patch.jobTitle = String(body.jobTitle);
  if (body.phone !== undefined) patch.phone = String(body.phone);
  if (body.joiningDate !== undefined) patch.joiningDate = body.joiningDate ? String(body.joiningDate) : null;
  if (body.salary !== undefined) {
    const salary = Math.floor(Number(body.salary));
    if (!Number.isFinite(salary) || salary <= 0) return err("تنخواہ درست نہیں ہے۔", 400);
    patch.salary = salary;
  }
  await db.update(staff).set(patch).where(eq(staff.id, id));
  return ok({ ok: true });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Staff id is required.", 400);
  const db = getDb();
  const row = await loadSchoolRow(db, staff, id, r.user.schoolId);
  if (!row) return err("عملہ نہیں ملا۔", 404);
  // C4 (v9): refused while the staff member has advances, payroll or
  // leave history — deleting them used to cascade-erase it all.
  const { deleteStaff, PayrollError } = await import("@/lib/payroll");
  try {
    const result = await deleteStaff(db, r.user.schoolId, id, r.user);
    return ok({ ok: true, ...result });
  } catch (e) {
    if (e instanceof PayrollError) return err(e.message, e.status);
    throw e;
  }
}

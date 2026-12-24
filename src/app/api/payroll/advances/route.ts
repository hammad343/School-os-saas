import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { advances } from "@/db/schema";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";
import { giveAdvance, PayrollError } from "@/lib/payroll";

/** GET /api/payroll/advances — advances in this school. POST — give an advance (principal / admin). Accountant rejected. Branch (spec §15): a branch-scoped user sees only their branch's staff advances. */
export async function GET() {
  const r = await authUser();
  if ("response" in r) return r.response;
  // P0: advances are payroll data — principal / admin ONLY.
  if (!["principal", "admin"].includes(r.user.role)) return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  let rows = await getDb()
    .select()
    .from(advances)
    .where(eq(advances.schoolId, r.user.schoolId))
    .orderBy(asc(advances.date));
  const { visibleStaffIds } = await import("@/lib/scope");
  const staffIds = await visibleStaffIds(getDb(), r.user);
  if (staffIds !== null) rows = rows.filter((a) => staffIds.includes(a.staffId));
  return ok({ advances: rows });
}

export async function POST(req: Request) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid advance data.", 400);
  try {
    const row = await giveAdvance(getDb(), r.user.schoolId, {
      staffId: Number(body.staffId),
      amount: Number(body.amount),
      date: String(body.date ?? ""),
    }, r.user);
    return ok({ ok: true, advanceId: row.id }, 201);
  } catch (e) {
    if (e instanceof PayrollError) return err(e.message, e.status);
    throw e;
  }
}

import { NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { payroll } from "@/db/schema";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";
import { runPayroll, PayrollError } from "@/lib/payroll";

/**
 * GET /api/payroll?month=YYYY-MM — payroll rows. POST — run payroll for
 * one staff member + month (net = base − absent − advance, CONTRACT).
 * Accountant is rejected on both: accountant sees no payroll (spec §2).
 */
export async function GET(req: Request) {
  const r = await authUser();
  if ("response" in r) return r.response;
  // P0: payroll is principal / admin ONLY. The old code blocked only the
  // accountant — teachers and parents could read every payroll row.
  if (!["principal", "admin"].includes(r.user.role)) return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  const month = new URL(req.url).searchParams.get("month") ?? undefined;
  const conditions = [eq(payroll.schoolId, r.user.schoolId)];
  if (month) conditions.push(eq(payroll.month, month));
  let rows = await getDb()
    .select()
    .from(payroll)
    .where(and(...conditions))
    .orderBy(asc(payroll.month));
  // Branch (spec §15): a branch-scoped user sees only their branch's staff payroll rows.
  const { visibleStaffIds } = await import("@/lib/scope");
  const staffIds = await visibleStaffIds(getDb(), r.user);
  if (staffIds !== null) rows = rows.filter((p) => staffIds.includes(p.staffId));
  return ok({ payroll: rows });
}

export async function POST(req: Request) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid payroll data.", 400);
  try {
    const result = await runPayroll(getDb(), r.user.schoolId, {
      staffId: Number(body.staffId),
      month: String(body.month ?? ""),
      absentDeduction: Number(body.absentDeduction ?? 0),
      advanceDeduction: Number(body.advanceDeduction ?? 0),
    }, r.user);
    return ok({ ok: true, ...result }, 201);
  } catch (e) {
    if (e instanceof PayrollError) return err(e.message, e.status);
    throw e;
  }
}

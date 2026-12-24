import { NextResponse } from "next/server";
import { and, asc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { staff } from "@/db/schema";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";
import { createStaff, PayrollError } from "@/lib/payroll";
import { branchCondition } from "@/lib/scope";

/**
 * GET /api/staff — staff in this school (branch-scoped: own branch only; ?branchId= filters for the principal).
 * POST — create (principal / admin). Accountant is rejected: staff salaries are payroll data
 * (spec §2 — accountant sees no payroll).
 */
export async function GET(req: Request) {
  const r = await authUser();
  if ("response" in r) return r.response;
  // P0: staff records (incl. salaries) are principal / admin ONLY. The
  // old code blocked only the accountant — teachers and parents could
  // read every staff member's salary and phone.
  if (!["principal", "admin"].includes(r.user.role)) return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  const branchRaw = new URL(req.url).searchParams.get("branchId");
  const branchId = branchRaw === null ? undefined : branchRaw === "" ? null : Number(branchRaw);
  if (branchId !== undefined && branchId !== null && !Number.isInteger(branchId)) return err("branchId is not valid.", 400);
  const conditions = [eq(staff.schoolId, r.user.schoolId)];
  const bc = branchCondition(r.user, staff.branchId);
  if (bc) conditions.push(bc);
  else if (branchId !== undefined) {
    if (branchId === null) conditions.push(sql`(${staff.branchId} IS NULL)`);
    else conditions.push(eq(staff.branchId, branchId));
  }
  const rows = await getDb()
    .select()
    .from(staff)
    .where(and(...conditions))
    .orderBy(asc(staff.name));
  return ok({ staff: rows });
}

export async function POST(req: Request) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid staff data.", 400);
  try {
    const row = await createStaff(getDb(), r.user.schoolId, {
      name: String(body.name ?? ""),
      jobTitle: String(body.jobTitle ?? ""),
      salary: Number(body.salary),
      phone: String(body.phone ?? ""),
      joiningDate: body.joiningDate ? String(body.joiningDate) : null,
      branchId: body.branchId === null || body.branchId === undefined || body.branchId === "" ? undefined : Number(body.branchId),
    }, r.user);
    return ok({ ok: true, staffId: row.id }, 201);
  } catch (e) {
    if (e instanceof PayrollError) return err(e.message, e.status);
    throw e;
  }
}

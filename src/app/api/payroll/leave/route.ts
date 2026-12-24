import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { leaveRequests } from "@/db/schema";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";
import { requestLeave, PayrollError } from "@/lib/payroll";

/** GET /api/payroll/leave — leave requests. POST — request leave (principal / admin). Accountant rejected. */
export async function GET() {
  const r = await authUser();
  if ("response" in r) return r.response;
  // P0: leave requests are payroll data — principal / admin ONLY.
  if (!["principal", "admin"].includes(r.user.role)) return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  let rows = await getDb()
    .select()
    .from(leaveRequests)
    .where(eq(leaveRequests.schoolId, r.user.schoolId))
    .orderBy(asc(leaveRequests.fromDate));
  // Branch (spec §15): a branch-scoped user sees only their branch's staff leave.
  const { visibleStaffIds } = await import("@/lib/scope");
  const staffIds = await visibleStaffIds(getDb(), r.user);
  if (staffIds !== null) rows = rows.filter((l) => staffIds.includes(l.staffId));
  return ok({ leaves: rows });
}

export async function POST(req: Request) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid leave data.", 400);
  const type = String(body.type ?? "");
  if (!["sick", "casual", "annual"].includes(type)) return err("چھٹی کی قسم درست نہیں ہے۔", 400);
  try {
    const row = await requestLeave(getDb(), r.user.schoolId, {
      staffId: Number(body.staffId),
      type: type as "sick" | "casual" | "annual",
      fromDate: String(body.fromDate ?? ""),
      toDate: String(body.toDate ?? ""),
    }, r.user);
    return ok({ ok: true, leaveId: row.id }, 201);
  } catch (e) {
    if (e instanceof PayrollError) return err(e.message, e.status);
    throw e;
  }
}

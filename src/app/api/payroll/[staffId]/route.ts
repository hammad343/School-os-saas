import { NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { advances, leaveRequests, payroll, staff, staffAttendance } from "@/db/schema";
import { authUser, err, loadSchoolRow, ok, parseId } from "@/lib/route-helpers";

/**
 * GET /api/payroll/[staffId]?month=YYYY-MM — one staff member's payroll
 * history + advances + leave + attendance for the month. Accountant
 * rejected (payroll data, spec §2).
 */
export async function GET(req: Request, { params }: { params: Promise<{ staffId: string }> }) {
  const r = await authUser();
  if ("response" in r) return r.response;
  // P0: payroll detail is principal / admin ONLY (see payroll/route.ts).
  if (!["principal", "admin"].includes(r.user.role)) return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  const id = parseId((await params).staffId);
  if (id === null) return err("Staff id is required.", 400);
  const month = new URL(req.url).searchParams.get("month") ?? undefined;
  const db = getDb();
  const member = await loadSchoolRow(db, staff, id, r.user.schoolId);
  if (!member) return err("عملہ نہیں ملا۔", 404);
  // Branch (spec §15): a branch-scoped user sees only their own branch's staff.
  if (r.user.branchId !== null && r.user.branchId !== undefined && member.branchId !== r.user.branchId) {
    return err("عملہ نہیں ملا۔", 404);
  }
  const payrollRows = await db
    .select()
    .from(payroll)
    .where(and(eq(payroll.schoolId, r.user.schoolId), eq(payroll.staffId, id)))
    .orderBy(asc(payroll.month));
  const advancesRows = await db
    .select()
    .from(advances)
    .where(and(eq(advances.schoolId, r.user.schoolId), eq(advances.staffId, id)));
  const leaveRows = await db
    .select()
    .from(leaveRequests)
    .where(and(eq(leaveRequests.schoolId, r.user.schoolId), eq(leaveRequests.staffId, id)));
  const attRows = await db
    .select()
    .from(staffAttendance)
    .where(and(eq(staffAttendance.schoolId, r.user.schoolId), eq(staffAttendance.staffId, id)));
  const monthPayroll = month ? payrollRows.find((p) => p.month === month) ?? null : null;
  const monthAttendance = month ? attRows.filter((a) => a.date.startsWith(month)) : attRows;
  return ok({ staff: member, payroll: payrollRows, monthPayroll, advances: advancesRows, leaves: leaveRows, attendance: monthAttendance });
}

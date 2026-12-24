import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authUser, err, ok } from "@/lib/route-helpers";
import { scopedReport } from "@/lib/reports";
import { currentMonthForSchool } from "@/lib/dates";

/**
 * GET /api/reports?month=YYYY-MM — role-scoped report (P0). Principal /
 * admin: everything. Accountant: everything except payroll totals.
 * Teacher: only assigned classes. Parent: only linked children.
 * The old code returned the full management report to every role.
 */
export async function GET(req: Request) {
  const r = await authUser();
  if ("response" in r) return r.response;
  const month = new URL(req.url).searchParams.get("month") ?? (await currentMonthForSchool(getDb(), r.user.schoolId));
  if (!/^\d{4}-\d{2}$/.test(month)) return err("مہینہ YYYY-MM کی شکل میں لکھیں۔", 400);
  const report = await scopedReport(getDb(), r.user, month);
  return ok({ report });
}

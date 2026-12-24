import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authUser, err, ok } from "@/lib/route-helpers";
import { listDefaulters } from "@/lib/fees";
import { currentMonthForSchool } from "@/lib/dates";

/** GET /api/fees/defaulters?month=YYYY-MM — unpaid/partial bills for the month.
 * P0: principal / admin / accountant only. The old code returned every
 * defaulter (name + guardian phone) to any role, including parents and
 * teachers. */
export async function GET(req: Request) {
  const r = await authUser();
  if ("response" in r) return r.response;
  if (!["principal", "admin", "accountant"].includes(r.user.role)) {
    return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  }
  const month = new URL(req.url).searchParams.get("month") ?? (await currentMonthForSchool(getDb(), r.user.schoolId));
  if (!/^\d{4}-\d{2}$/.test(month)) return err("مہینہ YYYY-MM کی شکل میں لکھیں۔", 400);
  const branchRaw = new URL(req.url).searchParams.get("branchId");
  const branchId = branchRaw === null ? undefined : branchRaw === "" ? null : Number(branchRaw);
  if (branchId !== undefined && branchId !== null && !Number.isInteger(branchId)) return err("branchId is not valid.", 400);
  // Branch (spec §15): a branch-scoped caller sees only their branch's
  // defaulters; a principal may filter by branch (null = main campus).
  const effectiveBranch = r.user.branchId !== null && r.user.branchId !== undefined ? r.user.branchId : branchId;
  const rows = await listDefaulters(getDb(), r.user.schoolId, month, effectiveBranch);
  return ok({ month, defaulters: rows });
}

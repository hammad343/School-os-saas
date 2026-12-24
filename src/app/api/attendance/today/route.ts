import { getDb } from "@/db";
import { authUser, ok } from "@/lib/route-helpers";
import { todayForSchool } from "@/lib/dates";

/**
 * GET /api/attendance/today — this school's "today" (YYYY-MM-DD) in
 * the SCHOOL's timezone (M15). The attendance page must use this,
 * never `new Date().toISOString()` in the browser: UTC midnight is
 * 05:00 in Pakistan, so before 05:00 PKT the browser date was
 * yesterday.
 */
export async function GET() {
  const r = await authUser();
  if ("response" in r) return r.response;
  const today = await todayForSchool(getDb(), r.user.schoolId);
  return ok({ today });
}

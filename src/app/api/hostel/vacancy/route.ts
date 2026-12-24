import { getDb } from "@/db";
import { authUser, ok } from "@/lib/route-helpers";
import { getVacancy } from "@/lib/hostel";

/**
 * GET /api/hostel/vacancy — vacancy per room + whole hostel
 * (total / occupied / free beds). Every logged-in role reads it —
 * a parent's hostel need is their own child's allotment, which the
 * allotments list scopes; the vacancy counts themselves carry no
 * student data.
 */
export async function GET() {
  const r = await authUser();
  if ("response" in r) return r.response;
  const vacancy = await getVacancy(getDb(), r.user.schoolId);
  return ok({ vacancy });
}

import { getDb } from "@/db";
import { authRole, err, ok, parseId } from "@/lib/route-helpers";
import { HostelError, vacateAllotment } from "@/lib/hostel";

/**
 * POST /api/hostel/allotments/[id]/vacate — vacate an allotment
 * (principal / admin). Sets toDate (today in the school's timezone)
 * + status vacated, and frees the bed — in one transaction.
 */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("الاٹمنٹ کا id ضروری ہے۔", 400);
  try {
    const result = await vacateAllotment(getDb(), r.user.schoolId, id, r.user);
    return ok({ ok: true, ...result });
  } catch (e) {
    if (e instanceof HostelError) return err(e.message, e.status);
    throw e;
  }
}

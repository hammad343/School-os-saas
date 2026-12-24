import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { feeBills, feePayments } from "@/db/schema";
import { authUser, err, loadSchoolRow, ok, parseId } from "@/lib/route-helpers";

/** GET /api/fees/bills/[id] — one bill + its payments, school-scoped.
 * P0: teacher sees only bills of students in assigned classes, parent
 * only their own children's bills. Wrong-school id → 404. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authUser();
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Bill id is required.", 400);
  const bill = await loadSchoolRow(getDb(), feeBills, id, r.user.schoolId);
  if (!bill) return err("بل نہیں ملا۔", 404);
  const { visibleStudentIds } = await import("@/lib/scope");
  const ids = await visibleStudentIds(getDb(), r.user);
  if (ids !== null && !ids.includes(bill.studentId)) return err("بل نہیں ملا۔", 404);
  const payments = await getDb()
    .select()
    .from(feePayments)
    .where(eq(feePayments.billId, id));
  return ok({ bill, payments });
}

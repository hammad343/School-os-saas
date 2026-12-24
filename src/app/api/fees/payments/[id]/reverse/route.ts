import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authRole, err, ok, parseId } from "@/lib/route-helpers";
import { reversePayment, FeeError } from "@/lib/fees";

/**
 * POST /api/fees/payments/[id]/reverse — reverse one payment, audited
 * (H6, v9). Body: { reason }. Never hard-deletes: the payment is
 * marked reversed and the bill's amountPaid drops by the same amount
 * in the same transaction. Refuses an already-reversed payment, a
 * voided bill, or a bill already carried into a later bill.
 * principal / admin / accountant.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin", "accountant");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Payment id is required.", 400);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid reversal data.", 400);
  try {
    const result = await reversePayment(getDb(), r.user.schoolId, id, String(body.reason ?? ""), r.user);
    return ok({ ok: true, ...result });
  } catch (e) {
    if (e instanceof FeeError) return err(e.message, e.status);
    throw e;
  }
}

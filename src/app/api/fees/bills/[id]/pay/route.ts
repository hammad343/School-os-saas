import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authRole, err, ok, parseId } from "@/lib/route-helpers";
import { payBill, FeeError } from "@/lib/fees";

/**
 * POST /api/fees/bills/[id]/pay — record a payment. Overpayment is
 * REJECTED (payment ≤ remaining, CONTRACT). "App khud paisay nahi leti
 * — yahan payment record hoti hai, gateway nahi hai."
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin", "accountant");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Bill id is required.", 400);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid payment data.", 400);
  const method = String(body.method ?? "");
  if (!["jazzcash", "easypaisa", "onebill", "raast", "bank", "cash"].includes(method)) {
    return err("ادائیگی کا طریقہ درست نہیں ہے۔", 400);
  }
  try {
    const result = await payBill(
      getDb(),
      r.user.schoolId,
      id,
      {
        amount: Number(body.amount),
        method: method as "jazzcash" | "easypaisa" | "onebill" | "raast" | "bank" | "cash",
        txnId: body.txnId ? String(body.txnId) : null,
        // LOW (v9): idempotency key — a retried POST with the same key
        // returns the original payment instead of charging twice.
        idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : null,
      },
      r.user,
    );
    return ok({ ok: true, ...result });
  } catch (e) {
    if (e instanceof FeeError) return err(e.message, e.status);
    throw e;
  }
}

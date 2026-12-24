import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authRole, err, ok, parseId } from "@/lib/route-helpers";
import { voidBill, FeeError } from "@/lib/fees";

/**
 * POST /api/fees/bills/[id]/void — void one bill, audited (H5/H6,
 * v9). Body: { reason }. Never hard-deletes: the bill is marked
 * voided and the bills it carried are restored to open. Refuses a
 * carried bill (void the newest first) or a paid bill (reverse the
 * payment first). principal / admin / accountant.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin", "accountant");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Bill id is required.", 400);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid void data.", 400);
  try {
    const result = await voidBill(getDb(), r.user.schoolId, id, String(body.reason ?? ""), r.user);
    return ok({ ok: true, ...result });
  } catch (e) {
    if (e instanceof FeeError) return err(e.message, e.status);
    throw e;
  }
}

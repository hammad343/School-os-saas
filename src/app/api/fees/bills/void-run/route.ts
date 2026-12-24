import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authRole, err, ok } from "@/lib/route-helpers";
import { voidBillRun, FeeError } from "@/lib/fees";

/**
 * POST /api/fees/bills/void-run — void a WHOLE bill run (one month),
 * audited (H5, v9). Body: { month: "YYYY-MM", reason }. The repair for
 * a mistyped month: every live bill of the month is voided in one
 * transaction and the bills they carried are restored, so the month
 * can be re-generated cleanly. Refuses when any bill of the month was
 * already carried into a later month or already paid.
 * principal / admin / accountant.
 */
export async function POST(req: Request) {
  const r = await authRole("principal", "admin", "accountant");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid void data.", 400);
  try {
    const result = await voidBillRun(
      getDb(),
      r.user.schoolId,
      String(body.month ?? ""),
      String(body.reason ?? ""),
      r.user,
    );
    return ok({ ok: true, ...result });
  } catch (e) {
    if (e instanceof FeeError) return err(e.message, e.status);
    throw e;
  }
}

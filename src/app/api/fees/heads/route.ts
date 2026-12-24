import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { feeHeads } from "@/db/schema";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";
import { createFeeHead, FeeError } from "@/lib/fees";

/** GET /api/fees/heads — fee heads in this school. P0: principal / admin /
 * accountant only (the old code returned the fee structure to every role).
 * POST — create (principal / admin / accountant). */
export async function GET() {
  const r = await authUser();
  if ("response" in r) return r.response;
  if (!["principal", "admin", "accountant"].includes(r.user.role)) {
    return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  }
  const rows = await getDb()
    .select()
    .from(feeHeads)
    .where(eq(feeHeads.schoolId, r.user.schoolId))
    .orderBy(asc(feeHeads.name));
  return ok({ heads: rows });
}

export async function POST(req: Request) {
  const r = await authRole("principal", "admin", "accountant");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid fee head data.", 400);
  try {
    const row = await createFeeHead(getDb(), r.user.schoolId, {
      name: String(body.name ?? ""),
      amount: Number(body.amount),
      classId: body.classId ? Number(body.classId) : null,
    }, r.user);
    return ok({ ok: true, headId: row.id }, 201);
  } catch (e) {
    if (e instanceof FeeError) return err(e.message, e.status);
    throw e;
  }
}

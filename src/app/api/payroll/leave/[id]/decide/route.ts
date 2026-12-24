import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authRole, err, ok, parseId } from "@/lib/route-helpers";
import { decideLeave, PayrollError } from "@/lib/payroll";

/** POST /api/payroll/leave/[id]/decide {approve: true|false} — principal / admin. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Leave id is required.", 400);
  const body = await req.json().catch(() => null);
  try {
    const result = await decideLeave(getDb(), r.user.schoolId, id, body?.approve === true, r.user.id, r.user);
    return ok({ ok: true, ...result });
  } catch (e) {
    if (e instanceof PayrollError) return err(e.message, e.status);
    throw e;
  }
}

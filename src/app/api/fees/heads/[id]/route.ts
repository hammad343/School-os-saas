import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authRole, err, ok, parseId } from "@/lib/route-helpers";
import { setFeeHeadActive, updateFeeHead, FeeError } from "@/lib/fees";

/**
 * PATCH /api/fees/heads/[id] — edit a fee head, or deactivate /
 * re-activate it (H6, v9). Heads are never hard-deleted: a wrong head
 * is corrected here, or deactivated so it stops charging future runs.
 * Body: { name?, amount?, classId? (null = all classes), active? }.
 * principal / admin / accountant.
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin", "accountant");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Fee head id is required.", 400);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid fee head data.", 400);
  try {
    const db = getDb();
    if (body.active !== undefined) {
      if (typeof body.active !== "boolean") return err("active must be true or false.", 400);
      const result = await setFeeHeadActive(db, r.user.schoolId, id, body.active, r.user);
      return ok({ ok: true, ...result });
    }
    const result = await updateFeeHead(
      db,
      r.user.schoolId,
      id,
      {
        name: body.name !== undefined ? String(body.name) : undefined,
        amount: body.amount !== undefined ? Number(body.amount) : undefined,
        classId: body.classId !== undefined ? (body.classId === null ? null : Number(body.classId)) : undefined,
      },
      r.user,
    );
    return ok({ ok: true, ...result });
  } catch (e) {
    if (e instanceof FeeError) return err(e.message, e.status);
    throw e;
  }
}

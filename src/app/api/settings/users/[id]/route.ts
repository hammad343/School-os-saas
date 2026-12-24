import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authRole, err, ok, parseId } from "@/lib/route-helpers";
import { setSchoolUserActive, BranchError } from "@/lib/branches";

/**
 * PATCH /api/settings/users/[id] — activate / deactivate a user
 * (principal only at the route layer). The TAKEOVER RULE is enforced
 * in the service layer (src/lib/branches.ts setSchoolUserActive):
 * only the principal (or the super-admin) may change a principal's or
 * a branch-admin's active state — a branch-admin who could deactivate
 * the principal could take over the school. Body: { isActive: boolean }.
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("User id is required.", 400);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || typeof body.isActive !== "boolean") {
    return err("isActive (true/false) is required.", 400);
  }
  try {
    await setSchoolUserActive(getDb(), { kind: "user", user: r.user }, id, body.isActive);
    return ok({ ok: true, userId: id, isActive: body.isActive });
  } catch (e) {
    if (e instanceof BranchError) return err(e.message, e.status);
    throw e;
  }
}

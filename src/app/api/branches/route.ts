import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";
import { createBranch, listBranches, BranchError } from "@/lib/branches";
import { isBranchScoped } from "@/lib/scope";

/**
 * GET /api/branches — branches of this school. A branch-scoped user
 * sees ONLY their own branch (no filter to work around).
 * POST — create a branch (principal / school-wide admin only; the
 * service layer enforces the gate — a branch-admin gets 403).
 */
export async function GET() {
  const r = await authUser();
  if ("response" in r) return r.response;
  const rows = await listBranches(getDb(), r.user.schoolId);
  if (isBranchScoped(r.user)) {
    return ok({ branches: rows.filter((b) => b.id === r.user.branchId) });
  }
  return ok({ branches: rows });
}

export async function POST(req: Request) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid branch data.", 400);
  try {
    const result = await createBranch(getDb(), r.user, {
      name: String(body.name ?? ""),
      code: body.code ? String(body.code) : null,
      address: body.address ? String(body.address) : null,
      city: body.city ? String(body.city) : null,
    });
    return ok({ ok: true, ...result }, 201);
  } catch (e) {
    if (e instanceof BranchError) return err(e.message, e.status);
    throw e;
  }
}

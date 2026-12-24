import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authRole, authUser, err, ok, parseId } from "@/lib/route-helpers";
import { deleteBranch, listBranchUsers, loadSchoolBranch, updateBranch, BranchError } from "@/lib/branches";
import { isBranchScoped } from "@/lib/scope";

/** GET /api/branches/[id] — one branch (+ its users). A branch-scoped user may only read their own branch. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authUser();
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Branch id is required.", 400);
  if (isBranchScoped(r.user) && id !== r.user.branchId) return err("شاخ نہیں ملی۔", 404);
  const row = await loadSchoolBranch(getDb(), id, r.user.schoolId);
  if (!row) return err("شاخ نہیں ملی۔", 404);
  const users = await listBranchUsers(getDb(), r.user.schoolId, id);
  return ok({ branch: row, users });
}

/** PATCH /api/branches/[id] — rename / edit (principal / school-wide admin only; code never changes). */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Branch id is required.", 400);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid branch data.", 400);
  try {
    const result = await updateBranch(getDb(), r.user, id, {
      name: body.name !== undefined ? String(body.name) : undefined,
      address: body.address !== undefined ? (body.address ? String(body.address) : null) : undefined,
      city: body.city !== undefined ? (body.city ? String(body.city) : null) : undefined,
    });
    return ok({ ok: true, ...result });
  } catch (e) {
    if (e instanceof BranchError) return err(e.message, e.status);
    throw e;
  }
}

/** DELETE /api/branches/[id] — principal / school-wide admin only; 409 while students/staff/classes point at it. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Branch id is required.", 400);
  try {
    const result = await deleteBranch(getDb(), r.user, id);
    return ok({ ok: true, ...result });
  } catch (e) {
    if (e instanceof BranchError) return err(e.message, e.status);
    throw e;
  }
}

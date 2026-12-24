import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { authUser, err, ok } from "@/lib/route-helpers";
import { listAuditLog, AUDIT_ACTIONS } from "@/lib/audit";
import { isBranchScoped } from "@/lib/scope";

/**
 * GET /api/audit-log — the school's audit log (principal / admin
 * only). ?action= filters by one action; ?limit= caps the rows
 * (default 100, max 500). Rows are the school's own — never another
 * school's.
 */
export async function GET(req: Request) {
  const r = await authUser();
  if ("response" in r) return r.response;
  if (!["principal", "admin"].includes(r.user.role)) {
    return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  }
  const url = new URL(req.url);
  const action = url.searchParams.get("action");
  if (action !== null && !(AUDIT_ACTIONS as readonly string[]).includes(action)) {
    return err("Action درست نہیں ہے۔", 400);
  }
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 100) || 100, 1), 500);
  // M1: the audit log carries no branchId — branch scope is by actor:
  // a branch-scoped reader sees only rows written by users of their
  // own branch (school-wide / principal rows are not theirs to read).
  let actorUserIds: number[] | undefined;
  if (isBranchScoped(r.user)) {
    const db = getDb();
    const branchUsers = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.schoolId, r.user.schoolId), eq(users.branchId, r.user.branchId as number)));
    actorUserIds = branchUsers.map((u) => u.id);
    // No users in this branch → no rows by definition (and an empty
    // IN (...) list is not a query worth issuing).
    if (actorUserIds.length === 0) return ok({ rows: [] });
  }
  const rows = await listAuditLog(getDb(), r.user.schoolId, {
    action: action ?? undefined,
    limit,
    actorUserIds,
  });
  return ok({ rows });
}

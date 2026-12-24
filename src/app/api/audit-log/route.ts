import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authUser, err, ok } from "@/lib/route-helpers";
import { listAuditLog, AUDIT_ACTIONS } from "@/lib/audit";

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
  const rows = await listAuditLog(getDb(), r.user.schoolId, {
    action: action ?? undefined,
    limit,
  });
  return ok({ rows });
}

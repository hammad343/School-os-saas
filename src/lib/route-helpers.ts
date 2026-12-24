import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { AdminUnauthorizedError, requireAdmin } from "@/lib/admin-auth";
import { ForbiddenError, requireUser, UnauthorizedError, type CurrentUser } from "@/lib/auth";

/** JSON ok response. */
export function ok(data: Record<string, unknown>, status = 200): NextResponse {
  return NextResponse.json(data, { status });
}

/** JSON error response. */
export function err(message: string, status = 400): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

/** Require a school session; returns the user or a 401/403 response. */
export async function authUser(): Promise<{ user: CurrentUser } | { response: NextResponse }> {
  try {
    const user = await requireUser();
    return { user };
  } catch (e) {
    if (e instanceof UnauthorizedError) return { response: err("پہلے لاگ ان کریں۔", 401) };
    if (e instanceof ForbiddenError) return { response: err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403) };
    throw e;
  }
}

/** Require a school session with one of the given roles. */
export async function authRole(
  ...roles: CurrentUser["role"][]
): Promise<{ user: CurrentUser } | { response: NextResponse }> {
  const r = await authUser();
  if ("response" in r) return r;
  if (!roles.includes(r.user.role)) return { response: err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403) };
  return r;
}

/** Require the super-admin session; returns a 401 response when absent. */
export async function authAdmin(): Promise<{ response: NextResponse } | null> {
  try {
    await requireAdmin();
    return null;
  } catch (e) {
    if (e instanceof AdminUnauthorizedError) return { response: err("Admin sign-in required.", 401) };
    throw e;
  }
}

/** Parse a positive integer id from a route param. */
export function parseId(raw: string | undefined): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Load one row with the school predicate (row-id trap, spec §2): a
 * wrong-school id resolves to NOTHING — the caller answers 404 and never
 * reveals whether the row exists elsewhere.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadSchoolRow(db: Db, table: any, id: number, schoolId: number): Promise<any | null> {
  const rows = await db
    .select()
    .from(table)
    .where(and(eq(table.id, id), eq(table.schoolId, schoolId)))
    .limit(1);
  return rows[0] ?? null;
}

import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { ensureMigrated } from "@/db/migrate-pglite";
import { users } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { getCurrentAdmin } from "@/lib/admin-auth";
import {
  SCHOOL_CODE_INVALID_UR,
  checkSchoolLoginable,
  resolveSchoolByCode,
} from "@/lib/schools";

/**
 * GET /api/auth/users?schoolId=N — active users of ONE school, for the
 * login page (spec §4). Access requires ONE of:
 * - a super-admin session (any school — the admin provisions logins), or
 * - a school session for THIS school only, or
 * - the school's login-link code (?t=<code>) — the same code the login
 *   page already holds from /login?t=<code>. The code is NOT a password:
 *   it only opens the name list; the PIN is still required to log in.
 *
 * Unauthenticated requests without a valid code get 401 and NO user
 * data — school ids are NOT enumerable through this route: a wrong code
 * answers the same generic error whether or not the school exists, and
 * a school session asking for another school gets 403 before any school
 * lookup runs. Names + roles ONLY — PIN hashes never leave the server.
 * A suspended/expired school's users are not listed at all; the login
 * route enforces the same rule again.
 */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const schoolId = Number(params.get("schoolId"));
  if (!Number.isInteger(schoolId) || schoolId <= 0) {
    return NextResponse.json({ error: "schoolId is required." }, { status: 400 });
  }
  await ensureMigrated();
  const db = getDb();

  // 1. Super-admin session: any school (admin provisions the logins).
  const admin = await getCurrentAdmin();
  // 2. School session: ONLY its own school — checked BEFORE any school
  // lookup, so a cross-school probe learns nothing about other schools.
  const user = admin ? null : await getCurrentUser();
  if (user && user.schoolId !== schoolId) {
    return NextResponse.json({ error: "Not allowed for this school." }, { status: 403 });
  }
  // 3. No session: the login-link code must name THIS school.
  if (!admin && !user) {
    const resolved = await resolveSchoolByCode(db, params.get("t") ?? "");
    if (!resolved || resolved.id !== schoolId) {
      return NextResponse.json({ error: SCHOOL_CODE_INVALID_UR }, { status: 401 });
    }
  }

  const check = await checkSchoolLoginable(db, schoolId);
  if (!check.ok) {
    return NextResponse.json({ error: check.reason }, { status: check.status ?? 403 });
  }
  const rows = await db
    .select({ id: users.id, name: users.name, role: users.role })
    .from(users)
    .where(and(eq(users.schoolId, schoolId), eq(users.isActive, true)));
  return NextResponse.json({ users: rows });
}

import { NextResponse } from "next/server";
import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { schools, students, users } from "@/db/schema";
import { authAdmin, err, ok } from "@/lib/route-helpers";
import { createSchool, DuplicateSchoolError } from "@/lib/setup";
import { buildSchoolLoginUrl } from "@/lib/schools";

const createSchoolSchema = z.object({
  schoolName: z.string().trim().min(1, "School name is required.").max(200),
  principalName: z.string().trim().min(1, "Principal name is required.").max(200),
  /** Login name for the Principal (shown in the login page); defaults to the Principal name. */
  username: z.string().trim().min(1).max(200).optional(),
  phone: z.string().trim().min(1, "Phone is required.").max(30),
  email: z.string().trim().email("Email is not valid.").max(200).optional(),
  city: z.string().trim().max(100).optional(),
  pin: z.string().regex(/^\d{4,6}$/, "PIN must be 4–6 digits."),
  /** IANA timezone for the school's dates (M16). Invalid → Asia/Karachi (the column default). */
  timezone: z.string().trim().max(64).optional(),
});

/**
 * GET /api/admin/schools — super-admin school list (spec §5).
 * Admin-only. Counts and status ONLY: name, city, principal, phone,
 * status, trial end date, per-school user count, student count, created
 * date. The admin NEVER sees inside a school's students, fees, payroll,
 * marks, or attendance — no such data is selected here. Also returns
 * each school's login-link `code` + full `loginUrl` (spec §4) so the
 * admin panel can show/copy the link and regenerate it — the code is
 * admin-visible by design; it is what the admin hands to the Principal.
 */
export async function GET() {
  const denied = await authAdmin();
  if (denied) return denied.response;
  const db = getDb();
  const userCounts = await db
    .select({ schoolId: users.schoolId, count: sql<number>`count(*)::int` })
    .from(users)
    .groupBy(users.schoolId);
  const studentCounts = await db
    .select({ schoolId: students.schoolId, count: sql<number>`count(*)::int` })
    .from(students)
    .groupBy(students.schoolId);
  const userCountBySchool = new Map(userCounts.map((r) => [r.schoolId, r.count]));
  const studentCountBySchool = new Map(studentCounts.map((r) => [r.schoolId, r.count]));

  const rows = await db
    .select({
      id: schools.id,
      name: schools.name,
      city: schools.city,
      phone: schools.phone,
      principalName: schools.principalName,
      code: schools.code,
      status: schools.status,
      timezone: schools.timezone,
      trialEndsAt: schools.trialEndsAt,
      createdAt: schools.createdAt,
    })
    .from(schools)
    .orderBy(asc(schools.createdAt));
  return ok({
    schools: rows.map((t) => ({
      ...t,
      loginUrl: buildSchoolLoginUrl(t.code),
      trialEndsAt: t.trialEndsAt?.toISOString() ?? null,
      createdAt: t.createdAt.toISOString(),
      userCount: userCountBySchool.get(t.id) ?? 0,
      studentCount: studentCountBySchool.get(t.id) ?? 0,
    })),
  });
}

/**
 * POST /api/admin/schools — super-admin creates a new school (spec §3).
 * Admin-only. One transaction via `createSchool`: school row (status
 * `trial`, trialEndsAt = now + 30 days, login-link code) + Principal
 * user. NO default classes are seeded (CONTRACT rule 1 — the app starts
 * EMPTY). Duplicate name/phone → 409. NO email is sent — the admin shares
 * the credentials out-of-band. The response carries the login details
 * summary (username + school name + login link) so the admin can copy
 * them; the PIN is NEVER returned.
 */
export async function POST(req: Request) {
  const denied = await authAdmin();
  if (denied) return denied.response;
  const body = await req.json().catch(() => null);
  const parsed = createSchoolSchema.safeParse(body);
  if (!parsed.success) {
    return err(parsed.error.issues[0]?.message ?? "Invalid school data.", 400);
  }
  const input = parsed.data;
  try {
    const result = await createSchool(input);
    const db = getDb();
    const [school] = await db
      .select({ name: schools.name, status: schools.status, trialEndsAt: schools.trialEndsAt })
      .from(schools)
      .where(eq(schools.id, result.schoolId))
      .limit(1);
    return ok(
      {
        ok: true,
        schoolId: result.schoolId,
        userId: result.userId,
        school: {
          name: school.name,
          status: school.status,
          trialEndsAt: school.trialEndsAt?.toISOString() ?? null,
        },
        login: {
          username: result.loginName,
          schoolName: school.name,
          loginUrl: buildSchoolLoginUrl(result.code),
        },
      },
      201,
    );
  } catch (e) {
    if (e instanceof DuplicateSchoolError) {
      return err(e.message, 409);
    }
    // Race backstop: the unique indexes on lower(name) / phone (spec §1)
    // reject a concurrent duplicate that slipped past the check.
    const code = (e as { code?: string })?.code;
    const message = e instanceof Error ? e.message : "";
    if (code === "23505" || message.includes("duplicate key")) {
      return err("A school with this name or phone already exists.", 409);
    }
    throw e;
  }
}

import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { authAdmin, err, ok } from "@/lib/route-helpers";
import { adminCreateSchoolUser, AdminUserError } from "@/lib/admin-users";
import { getCurrentAdmin } from "@/lib/admin-auth";

const addUserSchema = z.object({
  name: z.string().trim().min(1, "Name is required.").max(200),
  role: z.enum(["principal", "admin", "teacher", "accountant", "parent"]),
  pin: z.string().regex(/^\d{4,6}$/, "PIN must be 4–6 digits."),
  phone: z.string().trim().max(30).optional(),
  /** Branch (spec §15): null = school-wide. role `admin` + branchId = a branch-admin. */
  branchId: z.coerce.number().int().positive().nullable().optional(),
});

/**
 * GET /api/admin/schools/[id]/users — users of one school (admin-only;
 * names + roles, never PIN hashes). Used by the admin panel's PIN-reset
 * and add-user sections.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await authAdmin();
  if (denied) return denied.response;
  const schoolId = Number((await params).id);
  if (!Number.isInteger(schoolId) || schoolId <= 0) return err("School id is required.", 400);
  const rows = await getDb()
    .select({ id: users.id, name: users.name, role: users.role, isActive: users.isActive, branchId: users.branchId })
    .from(users)
    .where(eq(users.schoolId, schoolId))
    .orderBy(asc(users.name));
  return ok({ users: rows });
}

/**
 * POST /api/admin/schools/[id]/users — super-admin adds a user to an
 * EXISTING school (spec §20). Name/role/PIN; per-school unique name
 * (409 on duplicate); same name in another school is fine (201). The
 * PIN is NEVER returned. Response carries the login link so the admin
 * can hand it over.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await authAdmin();
  if (denied) return denied.response;
  const schoolId = Number((await params).id);
  if (!Number.isInteger(schoolId) || schoolId <= 0) return err("School id is required.", 400);
  const body = await req.json().catch(() => null);
  const parsed = addUserSchema.safeParse(body);
  if (!parsed.success) {
    return err(parsed.error.issues[0]?.message ?? "Invalid user data.", 400);
  }
  try {
    const admin = await getCurrentAdmin();
    const result = await adminCreateSchoolUser(
      getDb(),
      schoolId,
      { ...parsed.data, branchId: parsed.data.branchId ?? null },
      admin ? { kind: "admin", name: admin.name } : null,
    );
    return ok(
      {
        ok: true,
        userId: result.userId,
        name: result.name,
        role: result.role,
        schoolName: result.schoolName,
        loginUrl: result.loginUrl,
      },
      201,
    );
  } catch (e) {
    if (e instanceof AdminUserError) return err(e.message, e.status);
    throw e;
  }
}

import { NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { authRole, err, ok } from "@/lib/route-helpers";
import { adminCreateSchoolUser, AdminUserError } from "@/lib/admin-users";

const createUserSchema = z.object({
  name: z.string().trim().min(1, "Name is required.").max(200),
  role: z.enum(["principal", "admin", "teacher", "accountant", "parent"]),
  pin: z.string().regex(/^\d{4,6}$/, "PIN must be 4–6 digits."),
  phone: z.string().trim().max(30).optional(),
  /** Branch (spec §15): null = school-wide. role `admin` + branchId = a branch-admin — principal-only (service layer). ApiForm sends select values as strings, so the number is coerced. */
  branchId: z.coerce.number().int().positive().nullable().optional(),
});

/**
 * GET /api/settings/users — users of this school (principal only; names
 * + roles + branch, never PIN hashes). POST — create a user in this
 * school (principal only; per-school unique name, 409 on duplicate).
 */
export async function GET() {
  const r = await authRole("principal");
  if ("response" in r) return r.response;
  const rows = await getDb()
    .select({ id: users.id, name: users.name, role: users.role, phone: users.phone, isActive: users.isActive, branchId: users.branchId })
    .from(users)
    .where(eq(users.schoolId, r.user.schoolId))
    .orderBy(asc(users.name));
  return ok({ users: rows });
}

export async function POST(req: Request) {
  const r = await authRole("principal");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  const parsed = createUserSchema.safeParse(body);
  if (!parsed.success) {
    return err(parsed.error.issues[0]?.message ?? "Invalid user data.", 400);
  }
  if (parsed.data.role === "principal" && r.user.role !== "principal") {
    return err("پرنسپل صرف پرنسپل بنا سکتا ہے۔", 403);
  }
  try {
    // The actor is passed so the service layer can enforce the
    // branch-admin takeover guard (only the principal may create a
    // branch-admin — src/lib/admin-users.ts).
    const result = await adminCreateSchoolUser(
      getDb(),
      r.user.schoolId,
      { ...parsed.data, branchId: parsed.data.branchId ?? null },
      { kind: "user", user: r.user },
    );
    return ok({ ok: true, userId: result.userId, name: result.name, role: result.role }, 201);
  } catch (e) {
    if (e instanceof AdminUserError) return err(e.message, e.status);
    throw e;
  }
}

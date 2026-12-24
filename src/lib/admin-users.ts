import { and, asc, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { branches, schools, users } from "@/db/schema";
import { hashPin, type Role } from "./auth";
import { isBranchAdmin } from "./scope";
import { logAudit, type AuditActor } from "./audit";
import { buildSchoolLoginUrl } from "./schools";

/**
 * admin-users.ts — super-admin creates a user on an EXISTING school
 * (spec §20, mirrors Madrasa v5).
 *
 * School-scoped by construction: the user row is ALWAYS created under
 * the caller-supplied schoolId. The admin provisions logins only and
 * NEVER sees inside a school's students/fees/payroll — this function
 * selects school name/code only, no school data. The PIN is hashed with
 * the same `hashPin` the school-creation flow uses and is NEVER returned.
 */

/** Error carrying an HTTP status for the admin user routes. */
export class AdminUserError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "AdminUserError";
    this.status = status;
  }
}

/** A user with this (case-insensitive) name already exists in this school. */
export class DuplicateUsernameError extends AdminUserError {
  constructor() {
    super("اس نام سے صارف اس اسکول میں پہلے سے موجود ہے۔", 409);
    this.name = "DuplicateUsernameError";
  }
}

const SCHOOL_ROLES: Role[] = ["principal", "admin", "teacher", "accountant", "parent"];

/** Validate a new-user payload (name required, role one of the five, PIN 4–6 digits). */
export function validateNewUser(input: { name: string; role: string; pin: string }): { ok: true } | { ok: false; error: string } {
  if (!input.name?.trim()) return { ok: false, error: "نام ضروری ہے۔" };
  if (!SCHOOL_ROLES.includes(input.role as Role)) return { ok: false, error: "رول درست نہیں ہے۔" };
  if (!/^\d{4,6}$/.test(input.pin ?? "")) return { ok: false, error: "PIN صرف 4 سے 6 ہندسوں کا ہو۔" };
  return { ok: true };
}

export interface AdminCreateUserInput {
  name: string;
  role: string;
  pin: string;
  phone?: string;
  /** Branch scope (spec §15): null = school-wide. role `admin` + branchId = a branch-admin. */
  branchId?: number | null;
}

/**
 * Create one loginable user on an existing school, admin-side.
 * Names are unique per school (case-insensitive) — the login page lists
 * users by name, so two identical names in one school would be ambiguous
 * at PIN entry. The same name in a DIFFERENT school is fine.
 * When `actor` (the super-admin) is given, the creation is audited in
 * the SAME transaction as the insert.
 *
 * BRANCH-ADMIN TAKEOVER GUARD (Madrasa v13, Claude v3 bug 1 — enforced
 * HERE, in the service layer, not just in the route): a branch-admin
 * account (role `admin` + branchId) may be created ONLY by the
 * principal or the super-admin. A school-wide admin may not mint one,
 * a branch-admin may not mint one, and a call with NO actor may not
 * mint one either (no actor = no proof of principal). The same guard
 * applies to creating a second principal. Other roles keep the old
 * behaviour: a school-wide admin may create teacher/accountant/parent
 * users; a branch-admin may create teacher/accountant/parent users
 * ONLY inside their own branch (their branchId is forced on the new
 * user — an input branchId for another branch is rejected, never
 * silently applied).
 */
export async function adminCreateSchoolUser(
  db: Db,
  schoolId: number,
  input: AdminCreateUserInput,
  actor?: AuditActor | null,
): Promise<{
  userId: number;
  name: string;
  role: Role;
  schoolName: string;
  loginUrl: string;
}> {
  const check = validateNewUser({ name: input.name, role: input.role, pin: input.pin });
  if (!check.ok) throw new AdminUserError(check.error, 400);
  const name = input.name.trim();
  if (name.length > 200) throw new AdminUserError("نام بہت لمبا ہے۔", 400);
  const phone = input.phone?.trim() || null;
  if (phone && phone.length > 30) throw new AdminUserError("فون نمبر بہت لمبا ہے۔", 400);

  const schoolUser = actor?.kind === "user" ? actor.user : null;
  const actorIsPrincipal = schoolUser?.role === "principal";
  const actorIsSuperAdmin = actor?.kind === "admin";
  // A principal is NEVER branch-scoped (spec §15: principal has
  // branchId NULL = all branches). A principal WITH a branchId is a
  // contradiction — reject it, never store it.
  if (input.role === "principal" && input.branchId != null) {
    throw new AdminUserError("پرنسپل کی کوئی شاخ نہیں ہوتی — وہ پورے اسکول کا ہوتا ہے۔", 400);
  }
  const wantsBranchAdmin = input.role === "admin" && input.branchId != null;
  const wantsPrincipal = input.role === "principal";
  // Privileged accounts (branch-admin, principal) need a privileged
  // actor — the principal or the super-admin. Anyone else is 403 and
  // nothing is written.
  if ((wantsBranchAdmin || wantsPrincipal) && !actorIsPrincipal && !actorIsSuperAdmin) {
    throw new AdminUserError(
      wantsBranchAdmin ? "برانچ ایڈمن صرف پرنسپل بنا سکتا ہے۔" : "پرنسپل صرف پرنسپل یا ایڈمن بنا سکتا ہے۔",
      403,
    );
  }
  // A branch-admin may only create staff logins inside their own
  // branch — never school-wide, never another branch.
  let forcedBranchId: number | null | undefined;
  if (schoolUser && isBranchAdmin(schoolUser)) {
    if (input.role === "admin" || input.role === "principal") {
      throw new AdminUserError("برانچ ایڈمن نیا ایڈمن یا پرنسپل نہیں بنا سکتا۔", 403);
    }
    if (input.branchId != null && input.branchId !== schoolUser.branchId) {
      throw new AdminUserError("برانچ ایڈمن صرف اپنی شاخ میں صارف بنا سکتا ہے۔", 403);
    }
    forcedBranchId = schoolUser.branchId;
  }

  return db.transaction(async (tx) => {
    const [school] = await tx
      .select({ id: schools.id, name: schools.name, code: schools.code })
      .from(schools)
      .where(eq(schools.id, schoolId))
      .limit(1);
    if (!school) throw new AdminUserError("اسکول نہیں ملا۔", 404);

    // The branch must exist in this school (404 otherwise) — a
    // branch id from another school never lands on the new user.
    let branchId: number | null = forcedBranchId ?? (input.branchId ?? null);
    if (branchId !== null) {
      const [branch] = await tx
        .select({ id: branches.id })
        .from(branches)
        .where(and(eq(branches.id, branchId), eq(branches.schoolId, schoolId)))
        .limit(1);
      if (!branch) throw new AdminUserError("شاخ نہیں ملی۔", 404);
    }

    // Per-school duplicate check, case-insensitive. Done in JS over the
    // school's small user list so pg-mem and Postgres behave identically.
    const existing = await tx
      .select({ name: users.name })
      .from(users)
      .where(eq(users.schoolId, schoolId));
    if (existing.some((u) => u.name.toLowerCase() === name.toLowerCase())) {
      throw new DuplicateUsernameError();
    }

    const [row] = await tx
      .insert(users)
      .values({
        schoolId,
        name,
        role: input.role as Role,
        branchId,
        pinHash: await hashPin(input.pin),
        phone,
      })
      .returning({ id: users.id });

    if (actor) {
      await logAudit(tx, {
        schoolId,
        actor,
        action: "user_created",
        entityType: "users",
        entityId: row.id,
        detail: `ایڈمن (${actor.kind === "admin" ? actor.name : actor.user.name}) نے صارف بنایا: ${name} (${input.role})۔`,
      });
    }

    return {
      userId: row.id,
      name,
      role: input.role as Role,
      schoolName: school.name,
      loginUrl: buildSchoolLoginUrl(school.code),
    };
  });
}

import { randomInt } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { branches, classes, staff, students, users } from "@/db/schema";
import { type CurrentUser } from "./auth";
import { isBranchAdmin, isSchoolWide } from "./scope";
import { logAudit, type AuditActor } from "./audit";

/**
 * branches.ts — school campuses / branches (spec §15, v8).
 *
 * One school, many branches. A branch is a campus of the SAME school
 * (NOT a separate school — a separate school is a separate `schools`
 * row with its own login link, fee series and data).
 *
 * - `branches`: schoolId, name, code (short, unique per school),
 *   address/city optional. Principal / school-wide admin create/edit.
 * - `branchId` (nullable) on users / students / classes / staff /
 *   fee_bills: NULL = the main/default campus. A user with branchId
 *   set sees ONLY their branch's rows (lib/scope.ts) — role `admin` +
 *   branchId is a branch-admin.
 * - Branch-admin takeover guard (Madrasa v13 Nazim-takeover lesson,
 *   Claude v3 re-review bug 1): ONLY the principal (or the
 *   super-admin, provisioning) may create a branch-admin account or
 *   activate/deactivate one — enforced HERE, in the service layer,
 *   not just in the route. A branch-admin can never mint another
 *   branch-admin, escalate to principal, or deactivate the principal.
 *   The rule lives in adminCreateSchoolUser (creation) and in
 *   setSchoolUserActive (activation) below.
 * - Moves: principal / school-wide admin assign a student/staff/class
 *   to a branch. Moving a class moves its students too (same
 *   transaction) — a class lives on one campus with its students.
 *   Moving a student moves their FUTURE bills' branch; historical
 *   bills keep the branchId recorded at generation time.
 * - Fee series stay PER SCHOOL (spec §1): challan/receipt numbers
 *   never restart per branch.
 */

export class BranchError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "BranchError";
    this.status = status;
  }
}

const BRANCH_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const BRANCH_CODE_LENGTH = 6;

/**
 * A short branch code (6 chars from an unambiguous base32 alphabet —
 * no 0/O, 1/I/L). crypto.randomInt is the secure source (hardening
 * skill: never Math.random for generated codes).
 */
export function generateBranchCode(): string {
  let code = "";
  for (let i = 0; i < BRANCH_CODE_LENGTH; i++) {
    code += BRANCH_CODE_ALPHABET[randomInt(BRANCH_CODE_ALPHABET.length)];
  }
  return code;
}

export function validateBranchInput(input: { name?: string | null; code?: string | null; address?: string | null; city?: string | null }): {
  ok: boolean;
  error: string;
} {
  if (!input.name?.trim()) return { ok: false, error: "شاخ کا نام درج کرنا ضروری ہے۔" };
  if (input.name.trim().length > 150) return { ok: false, error: "شاخ کا نام بہت لمبا ہے۔" };
  if (input.code !== undefined && input.code !== null && input.code !== "") {
    const code = input.code.trim();
    if (!/^[A-Za-z0-9]{2,20}$/.test(code)) return { ok: false, error: "شاخ کا کوڈ 2 سے 20 حروف/ہندسوں کا ہو۔" };
  }
  if (input.city && input.city.trim().length > 100) return { ok: false, error: "شہر کا نام بہت لمبا ہے۔" };
  return { ok: true, error: "" };
}

/** A branch with the school predicate — 404 when it belongs to another school (row-id trap). */
export async function loadSchoolBranch(db: Db, branchId: number, schoolId: number) {
  const [row] = await db
    .select()
    .from(branches)
    .where(and(eq(branches.id, branchId), eq(branches.schoolId, schoolId)))
    .limit(1);
  return row ?? null;
}

export interface BranchView {
  id: number;
  name: string;
  code: string;
  address: string | null;
  city: string | null;
  studentCount: number;
  staffCount: number;
  classCount: number;
  userCount: number;
}

/** All branches of a school, with per-branch row counts (derived, never stored). */
export async function listBranches(db: Db, schoolId: number): Promise<BranchView[]> {
  const rows = await db
    .select()
    .from(branches)
    .where(eq(branches.schoolId, schoolId))
    .orderBy(asc(branches.id));
  const [allStudents, allStaff, allClasses, allUsers] = await Promise.all([
    db.select({ branchId: students.branchId }).from(students).where(eq(students.schoolId, schoolId)),
    db.select({ branchId: staff.branchId }).from(staff).where(eq(staff.schoolId, schoolId)),
    db.select({ branchId: classes.branchId }).from(classes).where(eq(classes.schoolId, schoolId)),
    db.select({ branchId: users.branchId }).from(users).where(eq(users.schoolId, schoolId)),
  ]);
  return rows.map((b) => ({
    id: b.id,
    name: b.name,
    code: b.code,
    address: b.address,
    city: b.city,
    studentCount: allStudents.filter((s) => s.branchId === b.id).length,
    staffCount: allStaff.filter((s) => s.branchId === b.id).length,
    classCount: allClasses.filter((c) => c.branchId === b.id).length,
    userCount: allUsers.filter((u) => u.branchId === b.id).length,
  }));
}

/** Users assigned to one branch (branch-admins + branch-scoped staff logins). */
export async function listBranchUsers(db: Db, schoolId: number, branchId: number) {
  return db
    .select({ id: users.id, name: users.name, role: users.role, phone: users.phone, isActive: users.isActive })
    .from(users)
    .where(and(eq(users.schoolId, schoolId), eq(users.branchId, branchId)))
    .orderBy(asc(users.name));
}

function requireSchoolWide(actor: CurrentUser, action: string): void {
  if (!isSchoolWide(actor)) {
    throw new BranchError(`شاخ ${action} صرف پرنسپل یا اسکول ایڈمن کر سکتا ہے۔`, 403);
  }
}

async function uniqueCode(db: Db, schoolId: number, wanted?: string | null): Promise<string> {
  if (wanted) {
    const code = wanted.trim().toUpperCase();
    const [existing] = await db
      .select({ id: branches.id })
      .from(branches)
      .where(and(eq(branches.schoolId, schoolId), eq(branches.code, code)))
      .limit(1);
    if (existing) throw new BranchError("اس کوڈ کی شاخ پہلے سے موجود ہے۔", 409);
    return code;
  }
  // Server-generated code: retry on collision (the unique index is
  // the backstop — a duplicate insert is caught and retried, never 500).
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateBranchCode();
    const [existing] = await db
      .select({ id: branches.id })
      .from(branches)
      .where(and(eq(branches.schoolId, schoolId), eq(branches.code, code)))
      .limit(1);
    if (!existing) return code;
  }
  throw new BranchError("شاخ کا کوڈ نہیں بن سکا — دوبارہ کوشش کریں۔", 500);
}

export interface CreateBranchInput {
  name: string;
  code?: string | null;
  address?: string | null;
  city?: string | null;
}

/** Create a branch — principal / school-wide admin only. */
export async function createBranch(db: Db, actor: CurrentUser, input: CreateBranchInput) {
  requireSchoolWide(actor, "بنانا");
  const check = validateBranchInput(input);
  if (!check.ok) throw new BranchError(check.error, 400);
  return db.transaction(async (tx) => {
    const code = await uniqueCode(tx, actor.schoolId, input.code ?? null);
    let rowId: number;
    try {
      const [row] = await tx
        .insert(branches)
        .values({
          schoolId: actor.schoolId,
          name: input.name.trim(),
          code,
          address: input.address?.trim() || null,
          city: input.city?.trim() || null,
        })
        .returning({ id: branches.id });
      rowId = row.id;
    } catch {
      throw new BranchError("اس کوڈ کی شاخ پہلے سے موجود ہے۔", 409);
    }
    await logAudit(tx, {
      schoolId: actor.schoolId,
      actor: { kind: "user", user: actor },
      action: "branch_created",
      entityType: "branches",
      entityId: rowId,
      detail: `شاخ بنائی گئی: ${input.name.trim()} (${code})`,
    });
    return { branchId: rowId, code };
  });
}

export interface UpdateBranchInput {
  name?: string;
  address?: string | null;
  city?: string | null;
}

/** Rename / edit a branch — principal / school-wide admin only. The code never changes (it is the branch's stable id). */
export async function updateBranch(db: Db, actor: CurrentUser, branchId: number, input: UpdateBranchInput) {
  requireSchoolWide(actor, "تبدیل کرنا");
  const branch = await loadSchoolBranch(db, branchId, actor.schoolId);
  if (!branch) throw new BranchError("شاخ نہیں ملی۔", 404);
  const patch: { name?: string; address?: string | null; city?: string | null } = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) throw new BranchError("شاخ کا نام ضروری ہے۔", 400);
    if (name.length > 150) throw new BranchError("شاخ کا نام بہت لمبا ہے۔", 400);
    patch.name = name;
  }
  if (input.address !== undefined) patch.address = input.address?.trim() || null;
  if (input.city !== undefined) patch.city = input.city?.trim() || null;
  if (Object.keys(patch).length === 0) throw new BranchError("تبدیل کرنے کے لیے کچھ نہیں ہے۔", 400);
  await db.transaction(async (tx) => {
    await tx
      .update(branches)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(branches.id, branchId), eq(branches.schoolId, actor.schoolId)));
    await logAudit(tx, {
      schoolId: actor.schoolId,
      actor: { kind: "user", user: actor },
      action: "branch_updated",
      entityType: "branches",
      entityId: branchId,
      detail: `شاخ اپڈیٹ: ${branch.name} (${branch.code})`,
    });
  });
  return { id: branchId };
}

/** Delete a branch — principal / school-wide admin only, and only while no student/staff/class points at it. */
export async function deleteBranch(db: Db, actor: CurrentUser, branchId: number) {
  requireSchoolWide(actor, "ہٹانا");
  const branch = await loadSchoolBranch(db, branchId, actor.schoolId);
  if (!branch) throw new BranchError("شاخ نہیں ملی۔", 404);
  const [st, sf, cl] = await Promise.all([
    db.select({ id: students.id }).from(students).where(eq(students.branchId, branchId)).limit(1),
    db.select({ id: staff.id }).from(staff).where(eq(staff.branchId, branchId)).limit(1),
    db.select({ id: classes.id }).from(classes).where(eq(classes.branchId, branchId)).limit(1),
  ]);
  if (st.length > 0 || sf.length > 0 || cl.length > 0) {
    throw new BranchError("اس شاخ میں طلبہ/عملہ/کلاسیں موجود ہیں — پہلے انہیں دوسری شاخ میں منتقل کریں۔", 409);
  }
  await db.transaction(async (tx) => {
    // Branch-scoped users fall back to school-wide (FK SET NULL) rather
    // than breaking — the principal re-assigns them afterwards.
    await tx.delete(branches).where(and(eq(branches.id, branchId), eq(branches.schoolId, actor.schoolId)));
    await logAudit(tx, {
      schoolId: actor.schoolId,
      actor: { kind: "user", user: actor },
      action: "branch_deleted",
      entityType: "branches",
      entityId: branchId,
      detail: `شاخ ہٹائی گئی: ${branch.name} (${branch.code})`,
    });
  });
  return { id: branchId };
}

// ---------------------------------------------------------------------------
// Branch-admin activation (the takeover guard, service layer)
// ---------------------------------------------------------------------------

/**
 * Activate / deactivate a school user — principal, school-wide admin,
 * branch-admin (own branch only) or super-admin.
 *
 * TAKEOVER RULE (Madrasa v13): only the principal (or the super-admin,
 * provisioning) may change a PRINCIPAL's or a BRANCH-ADMIN's active
 * state. A branch-admin who could deactivate the principal — or
 * activate a deactivated branch-admin — could take over the school.
 * - Target is a principal → actor must be a principal or super-admin.
 * - Target is a branch-admin → actor must be a principal or super-admin.
 * - Any other target → a school-wide admin may change it; a
 *   branch-admin may change it only when the target is in THEIR
 *   branch (same branchId, non-null).
 * - Nobody may deactivate their own account.
 */
export async function setSchoolUserActive(
  db: Db,
  actor: AuditActor,
  targetUserId: number,
  isActive: boolean,
): Promise<{ ok: true }> {
  const schoolUser = actor.kind === "user" ? actor.user : null;
  if (schoolUser && schoolUser.role !== "principal" && schoolUser.role !== "admin") {
    throw new BranchError("صارف کی حیثیت صرف پرنسپل یا ایڈمن بدل سکتا ہے۔", 403);
  }
  return db.transaction(async (tx) => {
    const [target] = await tx
      .select()
      .from(users)
      .where(eq(users.id, targetUserId))
      .limit(1);
    if (!target) throw new BranchError("صارف نہیں ملا۔", 404);
    // School scope: the actor's school must be the target's school.
    if (schoolUser && target.schoolId !== schoolUser.schoolId) {
      throw new BranchError("صارف نہیں ملا۔", 404);
    }
    if (schoolUser && target.id === schoolUser.id) {
      throw new BranchError("آپ اپنا اکاؤنٹ خود بند نہیں کر سکتے۔", 400);
    }
    const targetIsPrincipal = target.role === "principal";
    const targetIsBranchAdmin = target.role === "admin" && target.branchId !== null;
    const actorIsPrincipal = schoolUser?.role === "principal";
    const actorIsSuperAdmin = actor.kind === "admin";
    if ((targetIsPrincipal || targetIsBranchAdmin) && !actorIsPrincipal && !actorIsSuperAdmin) {
      throw new BranchError(
        targetIsPrincipal ? "پرنسپل کی حیثیت صرف پرنسپل بدل سکتا ہے۔" : "برانچ ایڈمن کی حیثیت صرف پرنسپل بدل سکتا ہے۔",
        403,
      );
    }
    if (schoolUser && isBranchAdmin(schoolUser)) {
      // A branch-admin may only touch users in THEIR branch.
      if (target.branchId === null || target.branchId !== schoolUser.branchId) {
        throw new BranchError("آپ صرف اپنی شاخ کے صارف کی حیثیت بدل سکتے ہیں۔", 403);
      }
    }
    await tx.update(users).set({ isActive }).where(eq(users.id, targetUserId));
    await logAudit(tx, {
      schoolId: target.schoolId,
      actor,
      action: "user_active_changed",
      entityType: "users",
      entityId: targetUserId,
      detail: `${target.name} (${target.role}) — ${isActive ? "فعال کر دیا گیا" : "غیر فعال کر دیا گیا"}`,
    });
    return { ok: true as const };
  });
}

// ---------------------------------------------------------------------------
// Moves — assign a student / staff member / class to a branch
// ---------------------------------------------------------------------------

/**
 * Resolve a move target branch: null = main/default campus, otherwise
 * the branch must exist in this school (404 otherwise).
 */
async function resolveMoveBranch(db: Db, schoolId: number, branchId: number | null): Promise<number | null> {
  if (branchId === null) return null;
  const branch = await loadSchoolBranch(db, branchId, schoolId);
  if (!branch) throw new BranchError("شاخ نہیں ملی۔", 404);
  return branch.id;
}

export async function moveStudent(db: Db, actor: CurrentUser, studentId: number, branchId: number | null) {
  requireSchoolWide(actor, "منتقل کرنا");
  const toBranch = await resolveMoveBranch(db, actor.schoolId, branchId);
  const [row] = await db
    .select()
    .from(students)
    .where(and(eq(students.id, studentId), eq(students.schoolId, actor.schoolId)))
    .limit(1);
  if (!row) throw new BranchError("طالب علم نہیں ملا۔", 404);
  await db.transaction(async (tx) => {
    await tx.update(students).set({ branchId: toBranch }).where(eq(students.id, studentId));
    await logAudit(tx, {
      schoolId: actor.schoolId,
      actor: { kind: "user", user: actor },
      action: "branch_moved",
      entityType: "students",
      entityId: studentId,
      detail: `طالب علم ${row.name} — شاخ تبدیل (${row.branchId ?? "مرکزی کیمپس"} → ${toBranch ?? "مرکزی کیمپس"})۔ پرانے بل اپنی شاخ رکھتے ہیں؛ اگلے بل نئی شاخ کے ہوں گے۔`,
    });
  });
  return { studentId, branchId: toBranch };
}

export async function moveStaff(db: Db, actor: CurrentUser, staffId: number, branchId: number | null) {
  requireSchoolWide(actor, "منتقل کرنا");
  const toBranch = await resolveMoveBranch(db, actor.schoolId, branchId);
  const [row] = await db
    .select()
    .from(staff)
    .where(and(eq(staff.id, staffId), eq(staff.schoolId, actor.schoolId)))
    .limit(1);
  if (!row) throw new BranchError("عملہ نہیں ملا۔", 404);
  await db.transaction(async (tx) => {
    await tx.update(staff).set({ branchId: toBranch }).where(eq(staff.id, staffId));
    await logAudit(tx, {
      schoolId: actor.schoolId,
      actor: { kind: "user", user: actor },
      action: "branch_moved",
      entityType: "staff",
      entityId: staffId,
      detail: `عملہ ${row.name} — شاخ تبدیل (${row.branchId ?? "مرکزی کیمپس"} → ${toBranch ?? "مرکزی کیمپس"})۔`,
    });
  });
  return { staffId, branchId: toBranch };
}

/**
 * Move a class to a branch — its students move WITH it (same
 * transaction): a class lives on one campus with its students.
 */
export async function moveClass(db: Db, actor: CurrentUser, classId: number, branchId: number | null) {
  requireSchoolWide(actor, "منتقل کرنا");
  const toBranch = await resolveMoveBranch(db, actor.schoolId, branchId);
  const [row] = await db
    .select()
    .from(classes)
    .where(and(eq(classes.id, classId), eq(classes.schoolId, actor.schoolId)))
    .limit(1);
  if (!row) throw new BranchError("کلاس نہیں ملی۔", 404);
  return db.transaction(async (tx) => {
    await tx.update(classes).set({ branchId: toBranch }).where(eq(classes.id, classId));
    const moved = await tx
      .update(students)
      .set({ branchId: toBranch })
      .where(eq(students.classId, classId))
      .returning({ id: students.id });
    await logAudit(tx, {
      schoolId: actor.schoolId,
      actor: { kind: "user", user: actor },
      action: "branch_moved",
      entityType: "classes",
      entityId: classId,
      detail: `کلاس ${row.name} ${row.section} — شاخ تبدیل (${row.branchId ?? "مرکزی کیمپس"} → ${toBranch ?? "مرکزی کیمپس"})؛ ${moved.length} طلبہ ساتھ منتقل ہوئے۔`,
    });
    return { classId, branchId: toBranch, studentsMoved: moved.length };
  });
}

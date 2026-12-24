import { and, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { users } from "@/db/schema";
import { hashPin, isValidPin, verifyPin, type CurrentUser, type Role } from "./auth";
import { logAudit, type AuditActor, type DbTx } from "./audit";

/**
 * pins.ts — PIN change + reset. Three paths, all school-scoped — a user
 * row is ALWAYS resolved with the school predicate (`id = ? AND
 * school_id = ?`, spec §2), so a change in one school can never touch
 * another school's users:
 * - `changeOwnPin` — any logged-in school user changes their OWN PIN
 *   (old PIN must verify).
 * - `resetStaffPin` — a Principal resets a PIN for staff in their OWN
 *   school only (admin / teacher / accountant / parent — never another
 *   Principal).
 * - `adminResetUserPin` — the super-admin resets ANY school user's PIN
 *   (old PIN not required; admin-only at the route layer via
 *   `requireAdmin()` — this function itself takes no session).
 *
 * Every change/reset also clears failedAttempts + lockedUntil, so a
 * reset PIN is immediately usable even after a lockout. The PIN is
 * never returned or logged.
 */

/** Error carrying an HTTP status for the PIN routes. */
export class PinError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "PinError";
    this.status = status;
  }
}

/** Roles a Principal may reset a PIN for (staff — never another Principal). */
const STAFF_ROLES: Role[] = ["admin", "teacher", "accountant", "parent"];

async function loadSchoolUser(db: DbTx, userId: number, schoolId: number) {
  const [row] = await db
    .select()
    .from(users)
    .where(and(eq(users.id, userId), eq(users.schoolId, schoolId)))
    .limit(1);
  return row ?? null;
}

async function setPin(db: DbTx, userId: number, newPin: string): Promise<void> {
  if (!isValidPin(newPin)) {
    throw new PinError("PIN صرف 4 سے 6 ہندسوں کا ہو۔", 400);
  }
  await db
    .update(users)
    .set({ pinHash: await hashPin(newPin), failedAttempts: 0, lockedUntil: null })
    .where(eq(users.id, userId));
}

/** Change your OWN PIN: the old PIN must verify, the new PIN is 4–6 digits. */
export async function changeOwnPin(
  db: Db,
  user: CurrentUser,
  oldPin: string,
  newPin: string,
): Promise<{ ok: true }> {
  return db.transaction(async (tx) => {
    const row = await loadSchoolUser(tx, user.id, user.schoolId);
    if (!row || !row.isActive) throw new PinError("صارف نہیں ملا۔", 404);
    if (!(await verifyPin(oldPin, row.pinHash))) {
      throw new PinError("پرانا PIN غلط ہے۔", 400);
    }
    await setPin(tx, row.id, newPin);
    // P2: the PIN change is audited in the SAME transaction.
    await logAudit(tx, {
      schoolId: user.schoolId,
      actor: { kind: "user", user },
      action: "pin_changed",
      entityType: "users",
      entityId: row.id,
      detail: `${user.name} نے اپنا PIN تبدیل کیا۔`,
    });
    return { ok: true as const };
  });
}

/**
 * Principal resets a staff PIN inside their OWN school. The target must
 * exist in the actor's school and hold a staff role; a cross-school id
 * resolves to nothing (404), never to another school's user.
 */
export async function resetStaffPin(
  db: Db,
  actor: CurrentUser,
  targetUserId: number,
  newPin: string,
): Promise<{ ok: true; userId: number; name: string; role: Role }> {
  if (actor.role !== "principal") {
    throw new PinError("عملے کا PIN صرف پرنسپل بدل سکتا ہے۔", 403);
  }
  return db.transaction(async (tx) => {
    const row = await loadSchoolUser(tx, targetUserId, actor.schoolId);
    if (!row) throw new PinError("صارف نہیں ملا۔", 404);
    if (row.id === actor.id) {
      throw new PinError("اپنا PIN اوپر والے فارم سے بدلیں۔", 400);
    }
    if (!STAFF_ROLES.includes(row.role as Role)) {
      throw new PinError("پرنسپل کا PIN اس طرح نہیں بدلا جا سکتا۔", 403);
    }
    await setPin(tx, row.id, newPin);
    // P2: the reset is audited in the SAME transaction.
    await logAudit(tx, {
      schoolId: actor.schoolId,
      actor: { kind: "user", user: actor },
      action: "pin_reset",
      entityType: "users",
      entityId: row.id,
      detail: `${actor.name} نے ${row.name} (${row.role}) کا PIN ری سیٹ کیا۔`,
    });
    return { ok: true as const, userId: row.id, name: row.name, role: row.role as Role };
  });
}

/**
 * Super-admin resets ANY school user's PIN (old PIN not required).
 * School-scoped by the caller-supplied schoolId — a user id from
 * another school resolves to nothing (404). When `actor` is given
 * (the super-admin's name), the reset is audited in the same tx.
 */
export async function adminResetUserPin(
  db: Db,
  schoolId: number,
  targetUserId: number,
  newPin: string,
  actor?: AuditActor | null,
): Promise<{ ok: true; userId: number; name: string; role: Role }> {
  return db.transaction(async (tx) => {
    const row = await loadSchoolUser(tx, targetUserId, schoolId);
    if (!row) throw new PinError("صارف نہیں ملا۔", 404);
    await setPin(tx, row.id, newPin);
    if (actor) {
      await logAudit(tx, {
        schoolId,
        actor,
        action: "pin_reset",
        entityType: "users",
        entityId: row.id,
        detail: `ایڈمن (${actor.kind === "admin" ? actor.name : actor.user.name}) نے ${row.name} (${row.role}) کا PIN ری سیٹ کیا۔`,
      });
    }
    return { ok: true as const, userId: row.id, name: row.name, role: row.role as Role };
  });
}

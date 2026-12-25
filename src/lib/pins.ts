import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { sessions, users } from "@/db/schema";
import {
  hashPin,
  isLockedOut,
  isValidPin,
  LOCKOUT_MINUTES,
  lockoutMinutesLeft,
  MAX_PIN_ATTEMPTS,
  verifyPin,
  type CurrentUser,
  type Role,
} from "./auth";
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
 *
 * H4: every change/reset also DELETES all of the user's sessions
 * (in `setPin`, so all three paths share it) — a stolen 30-day session
 * must not survive a PIN reset. And `changeOwnPin` applies the same
 * per-account lockout to old-PIN guesses as login does (atomic claim
 * before bcrypt, C1 pattern), so the old PIN cannot be guessed forever.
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
  // H4: the credential changed — every session dies, including the
  // current one. The user logs in again with the new PIN; a stolen
  // session cannot outlive the reset that was meant to kill it.
  await db.delete(sessions).where(eq(sessions.userId, userId));
}

/** Change your OWN PIN: the old PIN must verify, the new PIN is 4–6 digits. */
export async function changeOwnPin(
  db: Db,
  user: CurrentUser,
  oldPin: string,
  newPin: string,
): Promise<{ ok: true }> {
  // Validate the new PIN BEFORE counting anything: a malformed new PIN
  // must not burn one of the old-PIN guesses.
  if (!isValidPin(newPin)) {
    throw new PinError("PIN صرف 4 سے 6 ہندسوں کا ہو۔", 400);
  }
  const row = await loadSchoolUser(db, user.id, user.schoolId);
  if (!row || !row.isActive) throw new PinError("صارف نہیں ملا۔", 404);
  if (isLockedOut(row)) {
    throw new PinError(
      `غلط PIN کی کئی کوششوں کے بعد اکاؤنٹ ${lockoutMinutesLeft(row)} منٹ کے لیے بند ہے۔`,
      423,
    );
  }
  // H4: claim the old-PIN guess in its OWN COMMITTED statement (on
  // `db`, NOT inside the transaction below) BEFORE bcrypt — the old
  // code counted inside the transaction, which rolled back on a wrong
  // PIN and erased the count to 0, so old PINs could be guessed
  // forever. Same C1 pattern as login: step 1 is one UPDATE that
  // increments the counter and returns the new value, guarded by the
  // lock condition, so parallel guesses cannot all pass the check
  // first; step 2 sets the lock once the returned count reaches the
  // threshold. Two steps, not one UPDATE with a CASE on the same
  // column — see loginWithPin for why (pg-mem evaluates SET
  // assignments left to right, Postgres against the old row). No row
  // returned means a parallel request locked the account between the
  // load above and this UPDATE — re-read for the truth instead of
  // trusting the stale row.
  // N1: the lock condition is built with or(isNull(), lt()) — never a
  // raw `locked_until IS NULL OR locked_until < now` fragment inside
  // and(...). The claim and the lock-set are also scoped with the
  // school predicate.
  const now = new Date();
  // An expired lock leaves a stale counter behind (e.g. 5). Clear it
  // in its own committed statement BEFORE claiming, so the new guess
  // starts a fresh run of 5 — and so the over-limit refusal below can
  // only fire on guesses counted live, never on a stale counter.
  if (row.lockedUntil) {
    await db
      .update(users)
      .set({ failedAttempts: 0, lockedUntil: null })
      .where(
        and(
          eq(users.id, row.id),
          eq(users.schoolId, user.schoolId),
          lt(users.lockedUntil, now),
        ),
      );
  }
  const [claimed] = await db
    .update(users)
    .set({ failedAttempts: sql`${users.failedAttempts} + 1` })
    .where(
      and(
        eq(users.id, row.id),
        eq(users.schoolId, user.schoolId),
        or(isNull(users.lockedUntil), lt(users.lockedUntil, now)),
      ),
    )
    .returning({ id: users.id, failedAttempts: users.failedAttempts });
  if (!claimed) {
    const fresh = await loadSchoolUser(db, user.id, user.schoolId);
    if (fresh && isLockedOut(fresh)) {
      throw new PinError(
        `غلط PIN کی کئی کوششوں کے بعد اکاؤنٹ ${lockoutMinutesLeft(fresh)} منٹ کے لیے بند ہے۔`,
        423,
      );
    }
    throw new PinError("پرانا PIN غلط ہے۔", 400);
  }
  if (claimed.failedAttempts >= MAX_PIN_ATTEMPTS) {
    await db
      .update(users)
      .set({ lockedUntil: new Date(now.getTime() + LOCKOUT_MINUTES * 60 * 1000) })
      .where(
        and(
          eq(users.id, row.id),
          eq(users.schoolId, user.schoolId),
          sql`${users.failedAttempts} >= ${MAX_PIN_ATTEMPTS}`,
          or(isNull(users.lockedUntil), lt(users.lockedUntil, now)),
        ),
      );
  }
  if (claimed.failedAttempts > MAX_PIN_ATTEMPTS) {
    // Guesses already above the limit (parallel guesses that claimed
    // before the lock was set) — refuse WITHOUT verifying the old PIN.
    // The lock was set by the step above.
    throw new PinError(
      `غلط PIN کی کئی کوششوں کے بعد اکاؤنٹ ${LOCKOUT_MINUTES} منٹ کے لیے بند ہے۔`,
      423,
    );
  }
  if (!(await verifyPin(oldPin, row.pinHash))) {
    // The failure is already counted by the claim above — and the
    // claim is committed, so it survives this error.
    throw new PinError("پرانا PIN غلط ہے۔", 400);
  }
  // Only the PIN change itself (+ its audit row) runs in a
  // transaction; the guess count above is already committed.
  return db.transaction(async (tx) => {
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

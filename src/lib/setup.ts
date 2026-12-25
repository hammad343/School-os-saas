import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { schools, users } from "@/db/schema";
import { hashPin, isLockedOut, isValidPin, lockoutMinutesLeft, verifyPin, MAX_PIN_ATTEMPTS, LOCKOUT_MINUTES } from "./auth";
import { checkSchoolLoginable, generateSchoolCode } from "./schools";
import { DEFAULT_TIMEZONE, isValidTimezone } from "./dates";
import { ensureMigrated } from "@/db/migrate-pglite";

/** A school with this (lower-cased) name or phone already exists (spec §3). */
export class DuplicateSchoolError extends Error {
  constructor() {
    super("A school with this name or phone already exists.");
    this.name = "DuplicateSchoolError";
  }
}

export interface SetupSchoolInput {
  schoolName: string;
  principalName: string;
  pin: string;
  city?: string;
  phone?: string;
  email?: string;
  /** Login name for the Principal user. Defaults to `principalName`. */
  username?: string;
  /** IANA timezone for the school's dates (M16). Invalid/missing → Asia/Karachi (the column default). */
  timezone?: string;
}

/**
 * Create one school + its Principal user, in the CALLER's transaction
 * (spec §3): school row (status `trial`, trialEndsAt = now + 30 days,
 * login-link code generated server-side) + the Principal user (PIN
 * hashed). NO default classes are seeded — the School CONTRACT's golden
 * rule 1 is "the app starts EMPTY"; classes are created by the school
 * itself on the students page. The caller owns the transaction, so the
 * duplicate-name/phone check and this setup run in one atomic unit.
 */
export async function setupSchool(
  db: Db,
  input: SetupSchoolInput,
): Promise<{ schoolId: number; userId: number; loginName: string; code: string }> {
  if (!input.schoolName.trim()) throw new Error("School name is required.");
  if (!input.principalName.trim()) throw new Error("Principal name is required.");
  if (!isValidPin(input.pin)) throw new Error("PIN must be 4–6 digits.");

  const code = generateSchoolCode();
  const loginName = (input.username?.trim() || input.principalName.trim()).slice(0, 200);
  const timezone = isValidTimezone(input.timezone) ? input.timezone : DEFAULT_TIMEZONE;
  const trialEndsAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  const [school] = await db
    .insert(schools)
    .values({
      name: input.schoolName.trim(),
      city: input.city?.trim() || null,
      phone: input.phone?.trim() || null,
      email: input.email?.trim() || null,
      principalName: input.principalName.trim(),
      code,
      status: "trial",
      trialEndsAt,
      timezone,
    })
    .returning({ id: schools.id });
  const [user] = await db
    .insert(users)
    .values({
      schoolId: school.id,
      name: loginName,
      role: "principal",
      pinHash: await hashPin(input.pin),
      phone: input.phone?.trim() || null,
    })
    .returning({ id: users.id });
  return { schoolId: school.id, userId: user.id, loginName, code };
}

/**
 * Create a school (admin-only route). Duplicate name (case-insensitive)
 * or phone → DuplicateSchoolError (409 at the route). Runs setupSchool
 * inside a transaction so a half-created school can never exist.
 */
export async function createSchool(input: SetupSchoolInput): Promise<{
  schoolId: number;
  userId: number;
  loginName: string;
  code: string;
}> {
  const db = getDb();
  const name = input.schoolName.trim();
  const phone = input.phone?.trim() || null;
  const existing = await db
    .select({ id: schools.id, name: schools.name, phone: schools.phone })
    .from(schools);
  if (
    existing.some(
      (s) =>
        s.name.toLowerCase() === name.toLowerCase() ||
        (phone && s.phone && s.phone === phone),
    )
  ) {
    throw new DuplicateSchoolError();
  }
  return db.transaction(async (tx) => setupSchool(tx as Db, input));
}

export interface LoginResult {
  ok: boolean;
  reason?: string;
  status?: number;
  userId?: number;
  schoolId?: number;
}

/**
 * PIN login, school-bound (spec §2/§4): the user row must satisfy
 * `id = userId AND school_id = schoolId AND isActive`; then the lockout /
 * PIN logic runs. A school-A session can never be minted for a school-B
 * user id. An expired/suspended school is refused BEFORE any PIN attempt
 * is counted, with 403 + the Urdu subscription message.
 */
export async function loginWithPin(
  userId: number,
  pin: string,
  schoolId: number,
): Promise<LoginResult> {
  await ensureMigrated();
  const db = getDb();
  const check = await checkSchoolLoginable(db, schoolId);
  if (!check.ok) return { ok: false, reason: check.reason, status: check.status ?? 403 };
  const [user] = await db
    .select()
    .from(users)
    .where(and(eq(users.id, userId), eq(users.schoolId, schoolId), eq(users.isActive, true)))
    .limit(1);
  if (!user) return { ok: false, reason: "صارف نہیں ملا۔", status: 401 };
  if (isLockedOut(user)) {
    return {
      ok: false,
      reason: `غلط PIN کی کئی کوششوں کے بعد اکاؤنٹ ${lockoutMinutesLeft(user)} منٹ کے لیے بند ہے۔`,
      status: 423,
    };
  }
  const now = new Date();
  // N1/C1: an expired lock leaves a stale counter behind (e.g. 5).
  // Clear it in its own committed statement BEFORE claiming, so the
  // new attempt starts a fresh run of 5 — and so the over-limit
  // refusal below can only fire on attempts counted live, never on a
  // stale counter. Guarded on lockedUntil < now, so a lock set by a
  // parallel request in between is never cleared.
  if (user.lockedUntil) {
    await db
      .update(users)
      .set({ failedAttempts: 0, lockedUntil: null })
      .where(
        and(
          eq(users.id, user.id),
          eq(users.schoolId, schoolId),
          lt(users.lockedUntil, now),
        ),
      );
  }
  // C1: claim the attempt ATOMICALLY *before* bcrypt runs. Step 1 is
  // one UPDATE that increments the counter and returns the new value,
  // guarded by the lock condition — parallel requests serialize on the
  // row, so N parallel wrong PINs count as N failures (the old
  // read-then-write counted 40 parallel attempts as 1). Step 2 sets the
  // lock once the returned count reaches the threshold. Two steps, not
  // one UPDATE with a CASE on the same column: Postgres evaluates all
  // SET assignments against the old row, but the pg-mem test harness
  // evaluates them left to right, so a CASE would lock at the 4th
  // failure in tests and the 5th in production. The two-step form
  // behaves identically on both.
  // N1: the lock condition is built with or(isNull(), lt()) — never a
  // raw `locked_until IS NULL OR locked_until < now` fragment inside
  // and(...): SQL reads the unbracketed OR as
  // (id = X AND ... AND locked_until IS NULL) OR locked_until < now,
  // so the UPDATE hit EVERY user with an expired lock, in EVERY
  // school. The claim and the lock-set are also scoped with the
  // school predicate, so a school-A attempt can never move a
  // school-B row.
  const [claimed] = await db
    .update(users)
    .set({ failedAttempts: sql`${users.failedAttempts} + 1` })
    .where(
      and(
        eq(users.id, user.id),
        eq(users.schoolId, schoolId),
        eq(users.isActive, true),
        or(isNull(users.lockedUntil), lt(users.lockedUntil, now)),
      ),
    )
    .returning({ id: users.id, failedAttempts: users.failedAttempts });
  if (!claimed) {
    const [fresh] = await db
      .select()
      .from(users)
      .where(and(eq(users.id, userId), eq(users.schoolId, schoolId)))
      .limit(1);
    if (fresh && isLockedOut(fresh)) {
      return {
        ok: false,
        reason: `غلط PIN کی کئی کوششوں کے بعد اکاؤنٹ ${lockoutMinutesLeft(fresh)} منٹ کے لیے بند ہے۔`,
        status: 423,
      };
    }
    return { ok: false, reason: "غلط PIN۔", status: 401 };
  }
  if (claimed.failedAttempts >= MAX_PIN_ATTEMPTS) {
    // Threshold hit — set the lock (only when none is active, so
    // in-flight parallel claims cannot extend a lock that is already
    // set). Guarded on the live counter, so a success that already
    // reset it leaves no stale lock behind.
    await db
      .update(users)
      .set({ lockedUntil: new Date(now.getTime() + LOCKOUT_MINUTES * 60 * 1000) })
      .where(
        and(
          eq(users.id, user.id),
          eq(users.schoolId, schoolId),
          sql`${users.failedAttempts} >= ${MAX_PIN_ATTEMPTS}`,
          or(isNull(users.lockedUntil), lt(users.lockedUntil, now)),
        ),
      );
  }
  if (claimed.failedAttempts > MAX_PIN_ATTEMPTS) {
    // Counted attempts are already above the limit: this request
    // claimed AFTER the threshold was reached (parallel requests that
    // all claimed before the lock was set). Refuse WITHOUT verifying
    // the PIN, so a correct PIN that arrives late cannot slip through
    // a lock that is already due. The lock was set by the step above.
    return {
      ok: false,
      reason: `غلط PIN کی کئی کوششوں کے بعد اکاؤنٹ ${LOCKOUT_MINUTES} منٹ کے لیے بند ہے۔`,
      status: 423,
    };
  }
  if (!(await verifyPin(pin, user.pinHash))) {
    // The failure is already counted by the claim above — nothing more
    // to write. The attempt that hits the threshold gets the plain
    // "wrong PIN" answer (as before); the lock answers from the next
    // attempt on.
    return { ok: false, reason: "غلط PIN۔", status: 401 };
  }
  // Success proves the PIN — clear the counter and any lock (the claim
  // above already incremented it once, so always reset here).
  await db
    .update(users)
    .set({ failedAttempts: 0, lockedUntil: null })
    .where(eq(users.id, user.id));
  return { ok: true, userId: user.id, schoolId };
}

export { sql };

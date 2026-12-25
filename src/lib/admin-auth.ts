import bcrypt from "bcryptjs";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { ensureMigrated } from "@/db/migrate-pglite";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { adminSessions, adminUsers } from "@/db/schema";
import { hashPin, isValidPin, verifyPin } from "./auth";

/**
 * Super-admin auth (spec §5) — deliberately SEPARATE from school auth:
 * separate table (`admin_users`), separate session table (`admin_sessions`),
 * separate cookie (`school_admin_session`), separate guard
 * (`requireAdmin()`). An admin session can never open a school page and a
 * school session can never open `/admin/*`.
 *
 * The admin NEVER sees inside a school's ledger, students, receipts, or
 * payroll — counts and status only. No admin helper in this file takes a
 * school id to read school data.
 */
export const ADMIN_SESSION_COOKIE = "school_admin_session";
/** 30 days, in seconds — same as the school session. */
export const ADMIN_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

export interface CurrentAdmin {
  id: number;
  name: string;
  email: string;
}

export class AdminUnauthorizedError extends Error {
  constructor(message = "Admin sign-in required.") {
    super(message);
    this.name = "AdminUnauthorizedError";
  }
}

function adminSessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) {
    throw new Error("SESSION_SECRET is not set. Copy .env.example to .env.local and fill it in.");
  }
  return secret;
}

/** Cookie value: `<sessionId>.<randomSecret>` — same pattern as school sessions. */
export async function createAdminSession(adminUserId: number): Promise<string> {
  const db = getDb();
  const secret = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + ADMIN_SESSION_TTL_SECONDS * 1000);
  const [row] = await db
    .insert(adminSessions)
    .values({ adminUserId, tokenHash: "pending", expiresAt })
    .returning({ id: adminSessions.id });
  const tokenHash = createHash("sha256")
    .update(`${adminSessionSecret()}:${secret}`)
    .digest("hex");
  await db.update(adminSessions).set({ tokenHash }).where(eq(adminSessions.id, row.id));
  return `${row.id}.${secret}`;
}

function parseAdminSessionToken(token: string): { id: number; secret: string } | null {
  const [idPart, secret] = token.split(".");
  if (!idPart || !secret) return null;
  const id = Number(idPart);
  if (!Number.isInteger(id) || id <= 0) return null;
  return { id, secret };
}

function adminTokenMatches(secret: string, storedHash: string): boolean {
  const hash = createHash("sha256").update(`${adminSessionSecret()}:${secret}`).digest("hex");
  const a = Buffer.from(hash);
  const b = Buffer.from(storedHash);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function destroyAdminSession(token: string): Promise<void> {
  const parsed = parseAdminSessionToken(token);
  if (!parsed) return;
  await getDb().delete(adminSessions).where(eq(adminSessions.id, parsed.id));
}

/**
 * Read the current admin from the admin session cookie. Returns null when
 * there is no session, it expired, the signature is bad, or the admin was
 * deactivated. Never reads the school session cookie.
 */
export async function getCurrentAdmin(): Promise<CurrentAdmin | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(ADMIN_SESSION_COOKIE)?.value;
  if (!token) return null;
  const parsed = parseAdminSessionToken(token);
  if (!parsed) return null;
  await ensureMigrated();

  const db = getDb();
  const [row] = await db
    .select({
      sessionId: adminSessions.id,
      tokenHash: adminSessions.tokenHash,
      expiresAt: adminSessions.expiresAt,
      adminId: adminUsers.id,
      name: adminUsers.name,
      email: adminUsers.email,
      isActive: adminUsers.isActive,
    })
    .from(adminSessions)
    .innerJoin(adminUsers, eq(adminSessions.adminUserId, adminUsers.id))
    .where(eq(adminSessions.id, parsed.id))
    .limit(1);
  if (!row) return null;
  if (!adminTokenMatches(parsed.secret, row.tokenHash)) return null;
  if (row.expiresAt.getTime() < Date.now()) return null;
  if (!row.isActive) return null;
  return { id: row.adminId, name: row.name, email: row.email };
}

/** Reject non-admin access. Use at the top of every /admin page and /api/admin route. */
export async function requireAdmin(): Promise<CurrentAdmin> {
  const admin = await getCurrentAdmin();
  if (!admin) throw new AdminUnauthorizedError();
  return admin;
}

/** Cookie options for the admin session. httpOnly, 30-day, same-site lax. */
export function adminSessionCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: ADMIN_SESSION_TTL_SECONDS,
  };
}

/** Email + password/PIN login for the super-admin. Email is matched case-insensitively. */
export const ADMIN_MAX_FAILED_ATTEMPTS = 5;
/** Lockout length after 5 failed attempts, in minutes. */
export const ADMIN_LOCKOUT_MINUTES = 15;
/**
 * The ONE generic failure message — unknown email, inactive account and
 * wrong credential all answer the same, so a login attempt can never
 * prove whether an email has an account. Only a LOCKOUT answers
 * differently (and only after 5 real failures against that account).
 * P0 (Madrasa v7 pattern): the old code gave a different message per
 * reason ("Admin nahi mila…" vs "Ghalat email ya PIN"), which leaks
 * whether the email exists.
 */
export const ADMIN_GENERIC_LOGIN_ERROR = "Ghalat email ya password.";

/**
 * First-admin setup token (M14 — spec §5): POST /api/admin/setup
 * requires this token. Env var name, kept in one place so the route's
 * "not configured" error names exactly the var to set.
 */
export const SETUP_TOKEN_ENV_VAR = "SETUP_TOKEN";

/** Is a setup token configured on this server? */
export function isSetupTokenConfigured(): boolean {
  return !!process.env[SETUP_TOKEN_ENV_VAR]?.trim();
}

/**
 * Verify the setup token supplied to POST /api/admin/setup. Returns ok
 * only when a token IS configured and the supplied value matches it
 * (timing-safe compare, so the check never leaks the token by timing).
 * A missing env var is a distinct failure (`unconfigured: true`) — the
 * route answers 503 naming the var, so a fresh install fails CLOSED
 * (setup denied), never open. A wrong token answers 403 and reveals
 * nothing about whether a token is configured.
 */
export function verifySetupToken(
  provided: string | undefined,
): { ok: true } | { ok: false; unconfigured: boolean } {
  const expected = process.env[SETUP_TOKEN_ENV_VAR]?.trim();
  if (!expected) return { ok: false, unconfigured: true };
  if (!provided) return { ok: false, unconfigured: false };
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return { ok: false, unconfigured: false };
  return timingSafeEqual(a, b)
    ? { ok: true }
    : { ok: false, unconfigured: false };
}

/** Strong password: at least 8 chars, at least one letter and one digit. */
export function isValidAdminPassword(password: string): boolean {
  return password.length >= 8 && /[A-Za-z]/.test(password) && /\d/.test(password);
}

export async function hashAdminPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

/**
 * Super-admin login (P0 — Madrasa v7 pattern): strong password first,
 * legacy 4–6 digit PIN only while the account has no password set.
 * 5 wrong attempts → 15-minute lock; the 6th attempt is blocked even
 * with the correct credential. A success clears the failure counter.
 * Unknown email / inactive account / wrong credential all return the
 * same generic message (no user enumeration).
 */
export async function loginAdmin(
  email: string,
  credential: string,
): Promise<
  | { ok: true; adminId: number }
  | { ok: false; reason: string; locked?: boolean; lockedMinutesLeft?: number }
> {
  await ensureMigrated();
  const db = getDb();
  const [admin] = await db
    .select()
    .from(adminUsers)
    .where(sql`lower(${adminUsers.email}) = lower(${email.trim()})`)
    .limit(1);
  if (!admin || !admin.isActive) return { ok: false, reason: ADMIN_GENERIC_LOGIN_ERROR };
  if (admin.lockedUntil && admin.lockedUntil.getTime() > Date.now()) {
    const left = Math.ceil((admin.lockedUntil.getTime() - Date.now()) / 60000);
    return {
      ok: false,
      reason: `Bohat zyada ghalat koshishain. ${left} minute baad dobara koshish karein.`,
      locked: true,
      lockedMinutesLeft: left,
    };
  }
  // C1: claim the attempt ATOMICALLY *before* bcrypt runs. Step 1 is
  // one UPDATE that increments the counter and returns the new value,
  // guarded by the lock condition — parallel requests serialize on the
  // row, so N parallel wrong credentials count as N failures. Step 2
  // sets the lock and resets the counter to 0 once the returned count
  // reaches the threshold (the pre-existing behaviour: after a lock
  // expires the account gets 5 fresh attempts). Two steps, not one
  // UPDATE with a CASE on the same column: Postgres evaluates all SET
  // assignments against the old row, but the pg-mem test harness
  // evaluates them left to right, so a CASE would lock at the 4th
  // failure in tests and the 5th in production. The two-step form
  // behaves identically on both. No row returned means a parallel
  // request locked the account — or it was deactivated — between the
  // SELECT above and this UPDATE; re-read for the truth instead of
  // trusting the stale SELECT.
  // N1: the lock condition is built with or(isNull(), lt()) — never a
  // raw `locked_until IS NULL OR locked_until < now` fragment inside
  // and(...): the unbracketed OR widens the UPDATE to EVERY admin
  // whose lock has expired, not just this one.
  const now = new Date();
  // An expired lock leaves a stale counter behind (e.g. 5). Clear it
  // in its own committed statement BEFORE claiming, so the new attempt
  // starts a fresh run of 5 — and so the over-limit refusal below can
  // only fire on attempts counted live, never on a stale counter.
  // Guarded on lockedUntil < now, so a lock set by a parallel request
  // in between is never cleared.
  if (admin.lockedUntil) {
    await db
      .update(adminUsers)
      .set({ failedAttempts: 0, lockedUntil: null })
      .where(and(eq(adminUsers.id, admin.id), lt(adminUsers.lockedUntil, now)));
  }
  const [claimed] = await db
    .update(adminUsers)
    .set({ failedAttempts: sql`${adminUsers.failedAttempts} + 1` })
    .where(
      and(
        eq(adminUsers.id, admin.id),
        eq(adminUsers.isActive, true),
        or(isNull(adminUsers.lockedUntil), lt(adminUsers.lockedUntil, now)),
      ),
    )
    .returning({ id: adminUsers.id, failedAttempts: adminUsers.failedAttempts });
  if (!claimed) {
    const [fresh] = await db
      .select()
      .from(adminUsers)
      .where(eq(adminUsers.id, admin.id))
      .limit(1);
    if (fresh && fresh.lockedUntil && fresh.lockedUntil.getTime() > Date.now()) {
      const left = Math.ceil((fresh.lockedUntil.getTime() - Date.now()) / 60000);
      return {
        ok: false,
        reason: `Bohat zyada ghalat koshishain. ${left} minute baad dobara koshish karein.`,
        locked: true,
        lockedMinutesLeft: left,
      };
    }
    return { ok: false, reason: ADMIN_GENERIC_LOGIN_ERROR };
  }
  if (claimed.failedAttempts >= ADMIN_MAX_FAILED_ATTEMPTS) {
    // Threshold hit — set the lock and reset the counter (only when no
    // lock is active, so in-flight parallel claims cannot extend a lock
    // that is already set). Guarded on the live counter, so a success
    // that already reset it leaves no stale lock behind.
    await db
      .update(adminUsers)
      .set({
        failedAttempts: 0,
        lockedUntil: new Date(now.getTime() + ADMIN_LOCKOUT_MINUTES * 60 * 1000),
      })
      .where(
        and(
          eq(adminUsers.id, admin.id),
          sql`${adminUsers.failedAttempts} >= ${ADMIN_MAX_FAILED_ATTEMPTS}`,
          or(isNull(adminUsers.lockedUntil), lt(adminUsers.lockedUntil, now)),
        ),
      );
  }
  if (claimed.failedAttempts > ADMIN_MAX_FAILED_ATTEMPTS) {
    // Counted attempts are already above the limit: this request
    // claimed AFTER the threshold was reached (parallel requests that
    // all claimed before the lock was set). Refuse WITHOUT checking
    // the credential, so a correct credential that arrives late cannot
    // slip through a lock that is already due.
    return {
      ok: false,
      reason: `Bohat zyada ghalat koshishain. ${ADMIN_LOCKOUT_MINUTES} minute ke liye band hai.`,
      locked: true,
      lockedMinutesLeft: ADMIN_LOCKOUT_MINUTES,
    };
  }
  const valid = admin.passwordHash
    ? await bcrypt.compare(credential, admin.passwordHash)
    : await verifyPin(credential, admin.pinHash);
  if (!valid) {
    // The failure is already counted by the claim above. The attempt
    // that hits the threshold answers with the lock message (as before).
    if (claimed.failedAttempts >= ADMIN_MAX_FAILED_ATTEMPTS) {
      return {
        ok: false,
        reason: `Bohat zyada ghalat koshishain. ${ADMIN_LOCKOUT_MINUTES} minute ke liye band hai.`,
        locked: true,
        lockedMinutesLeft: ADMIN_LOCKOUT_MINUTES,
      };
    }
    return { ok: false, reason: ADMIN_GENERIC_LOGIN_ERROR };
  }
  await db
    .update(adminUsers)
    .set({ failedAttempts: 0, lockedUntil: null })
    .where(eq(adminUsers.id, admin.id));
  return { ok: true, adminId: admin.id };
}

/**
 * Create an admin user (used by scripts/create-admin.mjs + the
 * first-admin setup route). New accounts take a STRONG PASSWORD; `pin`
 * is the legacy path (accounts created before passwords existed).
 * Exactly one of the two is required. The PIN hash column is NOT NULL,
 * so a password-based account stores an unusable placeholder hash there
 * (the PIN is never checked once a password is set). Credential values
 * are hashed, never stored raw.
 */
export async function createAdminUser(input: {
  name: string;
  email: string;
  pin?: string;
  password?: string;
}): Promise<{ id: number; email: string }> {
  if (!input.name.trim()) throw new Error("Name is required.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim())) {
    throw new Error("Email is not valid.");
  }
  const hasPin = input.pin !== undefined && input.pin !== "";
  const hasPassword = input.password !== undefined && input.password !== "";
  if (hasPin === hasPassword) {
    throw new Error("Provide exactly one of PIN or password.");
  }
  let pinHash: string;
  let passwordHash: string | null = null;
  if (hasPassword) {
    if (!isValidAdminPassword(input.password!)) {
      throw new Error("Password must be at least 8 characters with a letter and a number.");
    }
    passwordHash = await hashAdminPassword(input.password!);
    // Placeholder — never checked (login uses passwordHash when it is set).
    pinHash = await bcrypt.hash(randomBytes(32).toString("hex"), 12);
  } else {
    if (!isValidPin(input.pin!)) throw new Error("PIN must be 4–6 digits.");
    pinHash = await hashPin(input.pin!);
  }
  await ensureMigrated();
  const db = getDb();
  const [row] = await db
    .insert(adminUsers)
    .values({
      name: input.name.trim(),
      email: input.email.trim().toLowerCase(),
      pinHash,
      passwordHash,
    })
    .returning({ id: adminUsers.id, email: adminUsers.email });
  return row;
}

/**
 * Set (or change) the super-admin's password. The admin proves they are
 * the admin with their CURRENT credential (password if one is set, else
 * the legacy PIN), then the new password must be strong. Once set, the
 * old PIN stops working — login checks the password only. Also clears
 * any lockout, so a password set after a lockout is usable immediately.
 * This is the migration path for the existing PIN-based admin account.
 */
export async function setAdminPassword(input: {
  adminId: number;
  currentCredential: string;
  newPassword: string;
}): Promise<{ ok: true }> {
  if (!isValidAdminPassword(input.newPassword)) {
    throw new Error("Password must be at least 8 characters with a letter and a number.");
  }
  const db = getDb();
  await ensureMigrated();
  const [admin] = await db
    .select()
    .from(adminUsers)
    .where(eq(adminUsers.id, input.adminId))
    .limit(1);
  if (!admin || !admin.isActive) throw new Error("Admin nahi mila.");
  const currentValid = admin.passwordHash
    ? await bcrypt.compare(input.currentCredential, admin.passwordHash)
    : await verifyPin(input.currentCredential, admin.pinHash);
  if (!currentValid) throw new Error("Maujooda password ya PIN ghalat hai.");
  await db
    .update(adminUsers)
    .set({
      passwordHash: await hashAdminPassword(input.newPassword),
      failedAttempts: 0,
      lockedUntil: null,
    })
    .where(eq(adminUsers.id, admin.id));
  return { ok: true };
}

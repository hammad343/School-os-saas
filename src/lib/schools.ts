import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { schools } from "@/db/schema";
import type { Db } from "@/db";

/**
 * School subscription status (SaaS, spec §6). No payment gateway — payment
 * stays manual (JazzCash / bank) and the super-admin flips status by hand.
 * The ONE automatic flip the app is allowed to make: a `trial` school whose
 * `trialEndsAt` has passed becomes `expired` the moment anyone tries to
 * use it (login or an already-logged-in session check, spec §5).
 */
export type SchoolStatus = "trial" | "active" | "suspended" | "expired";

/** Shown when a school's subscription has run out (login + session checks). */
export const SUBSCRIPTION_EXPIRED_UR =
  "Is school ki subscription khatam ho gayi hai — tajdeed (renewal) ke liye admin se rabta karein.";

/** Shown when the super-admin has suspended a school. */
export const SUBSCRIPTION_SUSPENDED_UR =
  "Is school ka account muattal (suspended) hai — tafseel ke liye admin se rabta karein.";

export interface SchoolStatusCheck {
  ok: boolean;
  /** Urdu message for the user when `ok` is false. */
  reason?: string;
  /** HTTP status the login route should answer with (403 for expired/suspended). */
  status?: number;
}

/**
 * Is this school allowed to log in / stay logged in right now?
 *
 * - `suspended` / `expired` → no, with the matching Urdu message.
 * - `trial` past `trialEndsAt` → treated as expired AND the stored status
 *   is flipped to `expired` (the one automatic flip spec §5 permits), so
 *   the next check reads the truth from the row instead of re-deriving it.
 * - `trial` (in date) / `active` → yes.
 */
export async function checkSchoolLoginable(
  db: Db,
  schoolId: number,
): Promise<SchoolStatusCheck> {
  const [school] = await db
    .select({ status: schools.status, trialEndsAt: schools.trialEndsAt })
    .from(schools)
    .where(eq(schools.id, schoolId))
    .limit(1);
  if (!school) return { ok: false, reason: "School nahi mili.", status: 404 };

  if (school.status === "suspended") {
    return { ok: false, reason: SUBSCRIPTION_SUSPENDED_UR, status: 403 };
  }
  if (school.status === "expired") {
    return { ok: false, reason: SUBSCRIPTION_EXPIRED_UR, status: 403 };
  }
  if (
    school.status === "trial" &&
    school.trialEndsAt &&
    school.trialEndsAt.getTime() <= Date.now()
  ) {
    // Trial ran out: flip the stored status (the one automatic flip) and
    // refuse, so the school cannot slip in on a stale `trial` row.
    await db
      .update(schools)
      .set({ status: "expired", updatedAt: new Date() })
      .where(eq(schools.id, schoolId));
    return { ok: false, reason: SUBSCRIPTION_EXPIRED_UR, status: 403 };
  }
  return { ok: true };
}

/**
 * Session-liveness version of the same check, for `getCurrentUser()`
 * (spec §4): an already-logged-in session dies the moment its school is
 * suspended, expired, or its trial runs out.
 */
export async function isSchoolSessionAlive(db: Db, schoolId: number): Promise<boolean> {
  const check = await checkSchoolLoginable(db, schoolId);
  return check.ok;
}

// ---------------------------------------------------------------------------
// Per-school login-link code (spec §18).
//
// The public school picker is gone: each school logs in through its own
// link, /login?t=<code>. The code is a per-school secret, NOT a password —
// the PIN is still required to log in (loginWithPin is unchanged), and the
// code alone opens nothing: it only reveals WHICH school the link belongs
// to, so the login page can show that one school's name + PIN form.
// Decision (spec §18): GET /api/schools/public?t=<code> returns ONLY that
// one school; without ?t= it answers 410 and never lists anything — the
// code itself is the secret, and the endpoint must never enumerate schools.
// ---------------------------------------------------------------------------

/** Length of a school login-link code. 62^12 ≈ 3.2e21 combinations. */
export const SCHOOL_CODE_LENGTH = 12;

/** Characters a generated code may contain (base62 — URL-safe, no look-alikes removed). */
const SCHOOL_CODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** Shape check for a code coming from a URL — anything else is "unknown code", never an error detail. */
export function isValidSchoolCodeFormat(code: string): boolean {
  return (
    code.length === SCHOOL_CODE_LENGTH &&
    [...code].every((ch) => SCHOOL_CODE_ALPHABET.includes(ch))
  );
}

/**
 * Generate one random unguessable login-link code, server-side only
 * (node:crypto — never Math.random). Callers must NEVER accept a
 * client-supplied code: `setupSchool` generates it, `regenerateSchoolCode`
 * generates the replacement. A duplicate is astronomically unlikely, but
 * the unique index is the backstop and `createSchool` retries on it.
 */
export function generateSchoolCode(): string {
  const bytes = randomBytes(SCHOOL_CODE_LENGTH);
  let code = "";
  for (let i = 0; i < SCHOOL_CODE_LENGTH; i++) {
    code += SCHOOL_CODE_ALPHABET[bytes[i] % SCHOOL_CODE_ALPHABET.length];
  }
  return code;
}

/** Generic Urdu error for a wrong / unknown / missing login link — the SAME message in every case, so a wrong code cannot be distinguished from a missing one and no school info leaks. */
export const SCHOOL_CODE_INVALID_UR =
  "Ye login link durust nahi hai — apni school ka login link dobara kholen ya admin se rabta karein.";

/** Shown on /login with no ?t= — no school list, no names, nothing else. */
export const SCHOOL_CODE_MISSING_UR =
  "Log in ke liye apni school ka login link istemal karen — link admin ne aap ko diya tha. Link nahi hai to admin se rabta karein.";

export interface PublicSchoolByCode {
  id: number;
  name: string;
  city: string | null;
  status: SchoolStatus;
}

/**
 * Resolve a login-link code to its ONE school (id, name, city, status
 * only — no emails/phones, no user lists). Returns null for a wrong,
 * unknown, or malformed code — the caller answers with the generic
 * message above and must NOT say whether the code existed. Suspended /
 * expired schools still resolve here (the link-holder already knows
 * their own school); the users + login routes enforce the subscription
 * and refuse with the expiry/suspension message.
 */
export async function resolveSchoolByCode(
  db: Db,
  code: string,
): Promise<PublicSchoolByCode | null> {
  if (!isValidSchoolCodeFormat(code)) return null;
  const [row] = await db
    .select({ id: schools.id, name: schools.name, city: schools.city, status: schools.status })
    .from(schools)
    .where(eq(schools.code, code))
    .limit(1);
  return row ?? null;
}

/**
 * H3: does this login-link code name THIS school? The school login route
 * requires the code in the body and refuses when it names another school
 * (or no school) — so a bare schoolId + userId can no longer be used to
 * guess PINs or lock out another school's users. A wrong or malformed
 * code answers the same as a code for another school: false, no detail.
 */
export async function schoolCodeMatchesSchool(
  db: Db,
  schoolId: number,
  code: string,
): Promise<boolean> {
  const resolved = await resolveSchoolByCode(db, code);
  return resolved !== null && resolved.id === schoolId;
}

/**
 * Regenerate a school's login-link code (admin-only — the route guards
 * it with requireAdmin()). The old code dies IMMEDIATELY: it is replaced
 * in the same UPDATE, so the old link answers the generic error from
 * that moment on. Returns the new code; the caller builds the new link.
 */
export async function regenerateSchoolCode(db: Db, schoolId: number): Promise<string> {
  const code = generateSchoolCode();
  const updated = await db
    .update(schools)
    .set({ code, updatedAt: new Date() })
    .where(eq(schools.id, schoolId))
    .returning({ id: schools.id });
  if (updated.length === 0) throw new Error("School nahi mili.");
  return code;
}

/**
 * Base URL the admin panel uses for school login links. Env override
 * first (SCHOOL_PUBLIC_URL — set it when the public host differs from
 * the app's own origin); default is the public subdomain
 * https://school.autoverses.com. The hostingersite.com deploy URL is
 * deliberately NOT hardcoded here — it is a temporary host, not the
 * schools' login address.
 */
export function getSchoolLoginBaseUrl(): string {
  const env = process.env.SCHOOL_PUBLIC_URL?.trim().replace(/\/+$/, "");
  return env || "https://school.autoverses.com";
}

/** Full login link for one school: <base>/login?t=<code>. */
export function buildSchoolLoginUrl(code: string, baseUrl?: string): string {
  return `${baseUrl ?? getSchoolLoginBaseUrl()}/login?t=${code}`;
}

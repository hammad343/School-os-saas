import bcrypt from "bcryptjs";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { ensureMigrated } from "@/db/migrate-pglite";
import { and, eq } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { sessions, users } from "@/db/schema";
import { isSchoolSessionAlive } from "./schools";

/**
 * A Drizzle client OR an open transaction client. The query-builder
 * calls in the scoping helpers work on both — and a helper called
 * INSIDE a transaction MUST run on that transaction's client: on
 * PGlite (one connection, one writer) a query on a second connection
 * blocks forever behind the open transaction's write lock (found
 * 23 Dec 2026: a teacher's marks POST hung the request and wedged
 * every later write until restart — see src/lib/marks.ts).
 */
export type DbOrTx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

export const SESSION_COOKIE = "school_session";
/** 30 days, in seconds. */
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
export const MAX_PIN_ATTEMPTS = 5;
export const LOCKOUT_MINUTES = 15;

export type Role = "principal" | "admin" | "teacher" | "accountant" | "parent";

export interface CurrentUser {
  id: number;
  /** SaaS school this user belongs to — every data query is scoped by it (spec §2). */
  schoolId: number;
  name: string;
  role: Role;
  /**
   * Branch scope (spec §15): NULL = school-wide (the principal and
   * school-wide admins see ALL branches). A user with a branchId set
   * sees ONLY that branch's rows — role `admin` + branchId is a
   * branch-admin. Enforced server-side in the query (lib/scope.ts),
   * never UI-only.
   */
  branchId: number | null;
}

export class UnauthorizedError extends Error {
  constructor(message = "Not signed in.") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

export class ForbiddenError extends Error {
  constructor(message = "Not allowed for this role.") {
    super(message);
    this.name = "ForbiddenError";
  }
}

/** PINs are 4–6 digits, nothing else. */
export function isValidPin(pin: string): boolean {
  return /^\d{4,6}$/.test(pin);
}

export async function hashPin(pin: string): Promise<string> {
  return bcrypt.hash(pin, 12);
}

export async function verifyPin(pin: string, pinHash: string): Promise<boolean> {
  return bcrypt.compare(pin, pinHash);
}

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) {
    throw new Error("SESSION_SECRET is not set. Copy .env.example to .env.local and fill it in.");
  }
  return secret;
}

/**
 * Cookie value: `<sessionId>.<randomSecret>`. The DB stores only
 * SHA-256(secret) (plus SESSION_SECRET as a pepper) — a leaked DB row
 * alone cannot mint a cookie, and a leaked cookie can be revoked by
 * deleting its row.
 */
export async function createSession(userId: number, schoolId: number): Promise<string> {
  const db = getDb();
  const secret = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000);
  const [row] = await db
    .insert(sessions)
    .values({ schoolId, userId, tokenHash: "pending", expiresAt })
    .returning({ id: sessions.id });
  const tokenHash = createHash("sha256")
    .update(`${sessionSecret()}:${secret}`)
    .digest("hex");
  await db.update(sessions).set({ tokenHash }).where(eq(sessions.id, row.id));
  return `${row.id}.${secret}`;
}

function parseSessionToken(token: string): { id: number; secret: string } | null {
  const [idPart, secret] = token.split(".");
  if (!idPart || !secret) return null;
  const id = Number(idPart);
  if (!Number.isInteger(id) || id <= 0) return null;
  return { id, secret };
}

function tokenMatches(secret: string, storedHash: string): boolean {
  const hash = createHash("sha256").update(`${sessionSecret()}:${secret}`).digest("hex");
  const a = Buffer.from(hash);
  const b = Buffer.from(storedHash);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function destroySession(token: string): Promise<void> {
  const parsed = parseSessionToken(token);
  if (!parsed) return;
  await getDb().delete(sessions).where(eq(sessions.id, parsed.id));
}

/**
 * Read the current user from the session cookie. Returns null when there
 * is no session, it expired, or the signature is bad. NEVER trust the
 * client: every data endpoint must call requireUser() / requireRole().
 */
export async function getCurrentUser(): Promise<CurrentUser | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const parsed = parseSessionToken(token);
  if (!parsed) return null;

  await ensureMigrated();
  const db = getDb();
  const [row] = await db
    .select({
      sessionId: sessions.id,
      tokenHash: sessions.tokenHash,
      expiresAt: sessions.expiresAt,
      sessionSchoolId: sessions.schoolId,
      userId: users.id,
      userSchoolId: users.schoolId,
      name: users.name,
      role: users.role,
      branchId: users.branchId,
      isActive: users.isActive,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.id, parsed.id), eq(sessions.userId, users.id)))
    .limit(1);
  if (!row) return null;
  if (!tokenMatches(parsed.secret, row.tokenHash)) return null;
  if (row.expiresAt.getTime() < Date.now()) return null;
  if (!row.isActive) return null;
  // School binding (spec §2): the session's school must be the user's
  // school. A mismatch means a cross-school session — treat as no session.
  if (row.sessionSchoolId !== row.userSchoolId) return null;
  // Subscription enforcement (spec §4/§6): the session dies the moment its
  // school is suspended, expired, or its trial runs out. A trial past
  // trialEndsAt is flipped to `expired` inside this check (spec §5).
  if (!(await isSchoolSessionAlive(db, row.userSchoolId))) return null;
  return { id: row.userId, schoolId: row.userSchoolId, name: row.name, role: row.role as Role, branchId: row.branchId ?? null };
}

/** Reject unauthenticated access. Use at the top of every page / route handler that serves data. */
export async function requireUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) throw new UnauthorizedError();
  return user;
}

/** Reject access unless the user holds one of the given roles. */
export async function requireRole(...roles: Role[]): Promise<CurrentUser> {
  const user = await requireUser();
  if (!roles.includes(user.role)) throw new ForbiddenError();
  return user;
}

/** Is this user currently locked out from wrong PINs? */
export function isLockedOut(user: { lockedUntil: Date | null }): boolean {
  return !!user.lockedUntil && user.lockedUntil.getTime() > Date.now();
}

/** Minutes left on a lockout (0 when not locked). */
export function lockoutMinutesLeft(user: { lockedUntil: Date | null }): number {
  if (!user.lockedUntil) return 0;
  return Math.max(0, Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60000));
}

/** Cookie options shared by login + setup. httpOnly, 30-day, same-site lax. */
export function sessionCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  };
}

/** Class ids a teacher is assigned to (teacherClasses join). Empty for non-teachers. */
export async function getTeacherClassIds(userId: number, db: DbOrTx = getDb()): Promise<number[]> {
  const { teacherClasses } = await import("@/db/schema");
  const rows = await db
    .select({ classId: teacherClasses.classId })
    .from(teacherClasses)
    .where(eq(teacherClasses.teacherId, userId));
  return rows.map((r) => r.classId);
}

/** Student ids a parent is linked to (parentStudents join). Empty for non-parents. */
export async function getParentStudentIds(userId: number, db: DbOrTx = getDb()): Promise<number[]> {
  const { parentStudents } = await import("@/db/schema");
  const rows = await db
    .select({ studentId: parentStudents.studentId })
    .from(parentStudents)
    .where(eq(parentStudents.parentId, userId));
  return rows.map((r) => r.studentId);
}

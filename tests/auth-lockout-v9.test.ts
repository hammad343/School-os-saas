import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb } from "@/lib/__tests__/test-db";
import { sessions, users } from "@/db/schema";
import { hashPin, type CurrentUser } from "@/lib/auth";
import { setupSchool, loginWithPin } from "@/lib/setup";
import {
  createAdminUser,
  isSetupTokenConfigured,
  loginAdmin,
  verifySetupToken,
} from "@/lib/admin-auth";
import { adminResetUserPin, changeOwnPin, PinError, resetStaffPin } from "@/lib/pins";
import { schoolCodeMatchesSchool } from "@/lib/schools";
import {
  ADMIN_LOGIN_IP_MAX_FAILURES,
  SCHOOL_LOGIN_IP_MAX_FAILURES,
  checkAdminLoginIp,
  getTrustedClientIp,
  releaseAdminLoginIp,
  releaseSchoolLoginIp,
  reserveAdminLoginIp,
  reserveSchoolLoginIp,
  _resetAdminLoginIpBucketsForTests,
  _resetSchoolLoginIpBucketsForTests,
} from "@/lib/rate-limit";

// Sessions need a secret; the lib reads it at call time.
process.env.SESSION_SECRET = "test-secret-for-v9-auth-tests-1234567890abcdef";

async function mkSession(db: ReturnType<typeof makeTestDb>["db"], schoolId: number, userId: number) {
  await db.insert(sessions).values({
    schoolId,
    userId,
    tokenHash: `test-token-${userId}-${Date.now()}-${Math.random()}`,
    expiresAt: new Date(Date.now() + 3600_000),
  });
}

async function sessionCount(db: ReturnType<typeof makeTestDb>["db"], userId: number) {
  const rows = await db.select().from(sessions).where(eq(sessions.userId, userId));
  return rows.length;
}

describe("C1: PIN lockout cannot be bypassed by parallel requests", () => {
  it("10 parallel wrong school PINs lock the account (counter 5, not 1)", async () => {
    const t = makeTestDb();
    const db = t.db;
    const { schoolId, userId } = await setupSchool(db, {
      schoolName: "Parallel School",
      principalName: "Parallel Principal",
      pin: "1234",
    });
    const results = await Promise.all(
      Array.from({ length: 10 }, () => loginWithPin(userId, "9999", schoolId)),
    );
    expect(results.every((r) => r.ok === false)).toBe(true);
    const [row] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    // Every parallel attempt is counted (the old read-then-write code
    // left the counter at 1 and no lock at all). The exact count
    // depends on how many claims land before the lock step runs, but
    // the threshold is always reached and the lock is always set.
    expect(row.failedAttempts).toBeGreaterThanOrEqual(5);
    expect(row.lockedUntil).not.toBeNull();
    const locked = await loginWithPin(userId, "1234", schoolId);
    expect(locked.ok).toBe(false);
    expect(locked.status).toBe(423);
  });

  it("4 parallel wrong PINs count as 4, and a correct PIN then resets", async () => {
    const t = makeTestDb();
    const db = t.db;
    const { schoolId, userId } = await setupSchool(db, {
      schoolName: "Parallel 4 School",
      principalName: "P4 Principal",
      pin: "1234",
    });
    await Promise.all(Array.from({ length: 4 }, () => loginWithPin(userId, "9999", schoolId)));
    const [row] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    expect(row.failedAttempts).toBe(4);
    expect(row.lockedUntil).toBeNull();
    expect((await loginWithPin(userId, "1234", schoolId)).ok).toBe(true);
    const [after] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    expect(after.failedAttempts).toBe(0);
  });

  it("10 parallel wrong admin PINs lock the admin account", async () => {
    makeTestDb();
    await createAdminUser({ email: "admin@test.local", pin: "4321", name: "Super Admin" });
    const results = await Promise.all(
      Array.from({ length: 10 }, () => loginAdmin("admin@test.local", "0000")),
    );
    expect(results.every((r) => r.ok === false)).toBe(true);
    const locked = await loginAdmin("admin@test.local", "4321");
    expect(locked).toMatchObject({ ok: false, locked: true });
  });
});

describe("H3: school login needs the link code", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let code: string;
  let schoolId: number;
  let otherCode: string;

  beforeEach(async () => {
    const t = makeTestDb();
    db = t.db;
    const s = await setupSchool(db, {
      schoolName: "Code School",
      principalName: "Code Principal",
      pin: "1234",
    });
    schoolId = s.schoolId;
    code = s.code;
    const other = await setupSchool(db, {
      schoolName: "Other Code School",
      principalName: "Other Principal",
      pin: "5678",
    });
    otherCode = other.code;
    expect(otherCode).not.toBe(code);
  });

  it("the school's own code matches; another school's code, a wrong code and a malformed code do not", async () => {
    expect(await schoolCodeMatchesSchool(db, schoolId, code)).toBe(true);
    expect(await schoolCodeMatchesSchool(db, schoolId, otherCode)).toBe(false);
    expect(await schoolCodeMatchesSchool(db, schoolId, "NoSuchCode99")).toBe(false);
    expect(await schoolCodeMatchesSchool(db, schoolId, "short")).toBe(false);
    expect(await schoolCodeMatchesSchool(db, schoolId, "")).toBe(false);
  });
});

describe("H4: PIN change/reset kills sessions and locks old-PIN guesses", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let schoolId: number;
  let principalId: number;
  let principalUser: CurrentUser;

  beforeEach(async () => {
    const t = makeTestDb();
    db = t.db;
    const s = await setupSchool(db, {
      schoolName: "PIN School",
      principalName: "PIN Principal",
      pin: "1234",
    });
    schoolId = s.schoolId;
    principalId = s.userId;
    principalUser = { id: principalId, schoolId, name: "PIN Principal", role: "principal", branchId: null };
  });

  it("changeOwnPin deletes all of the user's sessions (including the current one)", async () => {
    await mkSession(db, schoolId, principalId);
    await mkSession(db, schoolId, principalId);
    expect(await sessionCount(db, principalId)).toBe(2);
    expect(await changeOwnPin(db, principalUser, "1234", "9876")).toEqual({ ok: true });
    expect(await sessionCount(db, principalId)).toBe(0);
    // New PIN works, old PIN does not.
    expect((await loginWithPin(principalId, "9876", schoolId)).ok).toBe(true);
    expect((await loginWithPin(principalId, "1234", schoolId)).ok).toBe(false);
  });

  it("5 wrong old PINs lock changeOwnPin; even the correct old PIN is then refused", async () => {
    for (let i = 0; i < 5; i++) {
      await expect(changeOwnPin(db, principalUser, "0000", "9876")).rejects.toThrow(PinError);
    }
    await expect(changeOwnPin(db, principalUser, "1234", "9876")).rejects.toMatchObject({
      status: 423,
    });
    const [row] = await db.select().from(users).where(eq(users.id, principalId)).limit(1);
    expect(row.failedAttempts).toBeGreaterThanOrEqual(5);
    expect(row.lockedUntil).not.toBeNull();
  });

  it("10 parallel wrong old PINs lock changeOwnPin too", async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => changeOwnPin(db, principalUser, "0000", "9876")),
    );
    expect(results.every((r) => r.status === "rejected")).toBe(true);
    await expect(changeOwnPin(db, principalUser, "1234", "9876")).rejects.toMatchObject({
      status: 423,
    });
  });

  it("resetStaffPin and adminResetUserPin delete the target's sessions", async () => {
    const [teacher] = await db
      .insert(users)
      .values({ schoolId, name: "Teacher T", role: "teacher", pinHash: await hashPin("5555") })
      .returning({ id: users.id });
    await mkSession(db, schoolId, teacher.id);
    expect(await sessionCount(db, teacher.id)).toBe(1);
    const res = await resetStaffPin(db, principalUser, teacher.id, "7777");
    expect(res.ok).toBe(true);
    expect(await sessionCount(db, teacher.id)).toBe(0);
    expect((await loginWithPin(teacher.id, "7777", schoolId)).ok).toBe(true);

    await mkSession(db, schoolId, teacher.id);
    await adminResetUserPin(db, schoolId, teacher.id, "8888");
    expect(await sessionCount(db, teacher.id)).toBe(0);
    expect((await loginWithPin(teacher.id, "8888", schoolId)).ok).toBe(true);
  });
});

describe("M14: first-admin setup needs a token", () => {
  const OLD_TOKEN = process.env.SETUP_TOKEN;

  afterEach(() => {
    if (OLD_TOKEN === undefined) delete process.env.SETUP_TOKEN;
    else process.env.SETUP_TOKEN = OLD_TOKEN;
  });

  it("unconfigured env var is a distinct failure; a configured token must match exactly", () => {
    delete process.env.SETUP_TOKEN;
    expect(isSetupTokenConfigured()).toBe(false);
    expect(verifySetupToken("anything")).toEqual({ ok: false, unconfigured: true });
    expect(verifySetupToken(undefined)).toEqual({ ok: false, unconfigured: true });

    process.env.SETUP_TOKEN = "setup-token-123";
    expect(isSetupTokenConfigured()).toBe(true);
    expect(verifySetupToken("setup-token-123")).toEqual({ ok: true });
    expect(verifySetupToken("setup-token-124")).toEqual({ ok: false, unconfigured: false });
    expect(verifySetupToken("wrong")).toEqual({ ok: false, unconfigured: false });
    expect(verifySetupToken(undefined)).toEqual({ ok: false, unconfigured: false });
  });
});

describe("LOW: per-IP limit trusts the proxy position, and reserve/release is atomic", () => {
  beforeEach(() => {
    _resetAdminLoginIpBucketsForTests();
    _resetSchoolLoginIpBucketsForTests();
  });

  it("getTrustedClientIp takes the LAST x-forwarded-for value (the trusted proxy's append)", () => {
    const req = (xff?: string) =>
      new Request("http://localhost/api/auth/login", {
        headers: xff ? { "x-forwarded-for": xff } : {},
      });
    expect(getTrustedClientIp(req("203.0.113.7"))).toBe("203.0.113.7");
    expect(getTrustedClientIp(req("1.1.1.1, 203.0.113.7"))).toBe("203.0.113.7");
    // A client-supplied first value is ignored, even when it looks plausible.
    expect(getTrustedClientIp(req("10.9.9.9, 203.0.113.7"))).toBe("203.0.113.7");
    expect(getTrustedClientIp(req("  10.0.0.1 , 10.0.0.2  "))).toBe("10.0.0.2");
    expect(getTrustedClientIp(req())).toBeNull();
  });

  it("reserving the school limit blocks the 21st parallel attempt; releasing on success frees a slot", () => {
    const ip = "203.0.113.50";
    const t0 = 2_000_000;
    for (let i = 0; i < SCHOOL_LOGIN_IP_MAX_FAILURES; i++) {
      expect(reserveSchoolLoginIp(ip, { now: t0 + i * 1000 }).allowed).toBe(true);
    }
    expect(reserveSchoolLoginIp(ip, { now: t0 + 20_000 }).allowed).toBe(false);
    // A successful login releases its slot.
    releaseSchoolLoginIp(ip, { now: t0 + 20_000 });
    expect(reserveSchoolLoginIp(ip, { now: t0 + 20_000 }).allowed).toBe(true);
    // After the window, allowed again.
    expect(reserveSchoolLoginIp(ip, { now: t0 + 16 * 60 * 1000 }).allowed).toBe(true);
  });

  it("reserving the admin limit blocks the 11th attempt and the probe agrees", () => {
    const ip = "203.0.113.51";
    const t0 = 3_000_000;
    for (let i = 0; i < ADMIN_LOGIN_IP_MAX_FAILURES; i++) {
      expect(reserveAdminLoginIp(ip, { now: t0 + i * 1000 }).allowed).toBe(true);
    }
    expect(reserveAdminLoginIp(ip, { now: t0 + 10_000 }).allowed).toBe(false);
    expect(checkAdminLoginIp(ip, { now: t0 + 10_000 }).allowed).toBe(false);
    releaseAdminLoginIp(ip, { now: t0 + 10_000 });
    expect(checkAdminLoginIp(ip, { now: t0 + 10_000 }).allowed).toBe(true);
  });
});

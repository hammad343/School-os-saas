import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb } from "@/lib/__tests__/test-db";
import { adminUsers } from "@/db/schema";
import {
  ADMIN_GENERIC_LOGIN_ERROR,
  ADMIN_LOCKOUT_MINUTES,
  ADMIN_MAX_FAILED_ATTEMPTS,
  createAdminUser,
  isValidAdminPassword,
  loginAdmin,
  setAdminPassword,
} from "@/lib/admin-auth";
import {
  checkAdminLoginIp,
  recordAdminLoginIpFailure,
  _resetAdminLoginIpBucketsForTests,
} from "@/lib/rate-limit";

/**
 * admin-lockout.test.ts — P0 (Madrasa v7 pattern).
 * The old School admin login had NO lockout, NO rate limit, and a
 * different error per reason (unknown email vs wrong PIN) — an attacker
 * could enumerate accounts and guess PINs forever. Now: 5 failures →
 * 15-minute lock, one generic error for every failure, per-IP limit.
 */
describe("super-admin lockout", () => {
  let db: ReturnType<typeof makeTestDb>["db"];

  beforeEach(async () => {
    const t = makeTestDb();
    db = t.db;
    await createAdminUser({ email: "admin@test.local", pin: "4321", name: "Super Admin" });
  });

  it("unknown email and wrong PIN answer the SAME generic error (no enumeration)", async () => {
    const a = await loginAdmin("nobody@test.local", "4321");
    const b = await loginAdmin("admin@test.local", "0000");
    expect(a).toEqual({ ok: false, reason: ADMIN_GENERIC_LOGIN_ERROR });
    expect(b).toEqual({ ok: false, reason: ADMIN_GENERIC_LOGIN_ERROR });
  });

  it("5 wrong PINs lock the account for 15 minutes; the 6th attempt is blocked even with the correct PIN", async () => {
    for (let i = 0; i < ADMIN_MAX_FAILED_ATTEMPTS; i++) {
      const r = await loginAdmin("admin@test.local", "0000");
      expect(r.ok).toBe(false);
    }
    // Locked now — even the right PIN is refused.
    const locked = await loginAdmin("admin@test.local", "4321");
    expect(locked).toMatchObject({ ok: false, locked: true, lockedMinutesLeft: ADMIN_LOCKOUT_MINUTES });
    // A wrong PIN while locked does not extend/reset anything observable.
    const stillLocked = await loginAdmin("admin@test.local", "0000");
    expect(stillLocked).toMatchObject({ ok: false, locked: true });
  });

  it("a successful login clears the failure counter", async () => {
    await loginAdmin("admin@test.local", "0000");
    await loginAdmin("admin@test.local", "0000");
    expect(await loginAdmin("admin@test.local", "4321")).toMatchObject({ ok: true });
    // Counter reset: 4 more wrong attempts do NOT lock (needs 5 fresh).
    for (let i = 0; i < ADMIN_MAX_FAILED_ATTEMPTS - 1; i++) {
      const r = await loginAdmin("admin@test.local", "0000");
      expect(r.ok).toBe(false);
      expect("locked" in r).toBe(false);
    }
    const fifth = await loginAdmin("admin@test.local", "0000");
    expect(fifth).toMatchObject({ ok: false, locked: true });
  });

  it("strong password: once set, the old PIN stops working and the password works", async () => {
    const created = await createAdminUser({ email: "pw@test.local", pin: "1111", name: "PW Admin" });
    expect(isValidAdminPassword("short")).toBe(false);
    expect(isValidAdminPassword("allletters")).toBe(false);
    expect(isValidAdminPassword("Password1")).toBe(true);
    await setAdminPassword({ adminId: created.id, currentCredential: "1111", newPassword: "Password1" });
    expect(await loginAdmin("pw@test.local", "1111")).toEqual({
      ok: false,
      reason: ADMIN_GENERIC_LOGIN_ERROR,
    });
    expect(await loginAdmin("pw@test.local", "Password1")).toMatchObject({ ok: true });
  });

  it("setting a password clears a lockout", async () => {
    for (let i = 0; i < ADMIN_MAX_FAILED_ATTEMPTS; i++) {
      await loginAdmin("admin@test.local", "0000");
    }
    expect(await loginAdmin("admin@test.local", "4321")).toMatchObject({ ok: false, locked: true });
    // The locked account's owner proves identity with the current PIN
    // and sets a password — usable immediately.
    const [row] = await db.select().from(adminUsers).where(eq(adminUsers.email, "admin@test.local")).limit(1);
    await setAdminPassword({ adminId: row.id, currentCredential: "4321", newPassword: "NewPass123" });
    expect(await loginAdmin("admin@test.local", "NewPass123")).toMatchObject({ ok: true });
  });
});

describe("admin login per-IP rate limit", () => {
  beforeEach(() => {
    _resetAdminLoginIpBucketsForTests();
  });

  it("10 failures in 15 minutes block the IP; the window expiring re-allows it", () => {
    const ip = "203.0.113.7";
    const t0 = 1_000_000;
    for (let i = 0; i < 10; i++) {
      expect(checkAdminLoginIp(ip, { now: t0 + i * 1000 }).allowed).toBe(true);
      recordAdminLoginIpFailure(ip, { now: t0 + i * 1000 });
    }
    const blocked = checkAdminLoginIp(ip, { now: t0 + 10_000 });
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    // After the window, allowed again.
    expect(checkAdminLoginIp(ip, { now: t0 + 16 * 60 * 1000 }).allowed).toBe(true);
  });

  it("a missing IP never blocks (the DB lockout still applies)", () => {
    expect(checkAdminLoginIp(null).allowed).toBe(true);
    recordAdminLoginIpFailure(null);
    expect(checkAdminLoginIp(null).allowed).toBe(true);
  });
});

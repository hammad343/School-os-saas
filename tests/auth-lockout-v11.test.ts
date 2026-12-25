import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzleLite } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { migratePGlite } from "@/db/migrate-pglite";
import { setTestDb, type Db } from "@/db";
import * as schema from "@/db/schema";
import { adminUsers, users } from "@/db/schema";
import { hashPin, type CurrentUser } from "@/lib/auth";
import { setupSchool, loginWithPin } from "@/lib/setup";
import { changeOwnPin, PinError } from "@/lib/pins";
import { createAdminUser, loginAdmin } from "@/lib/admin-auth";

// Sessions need a secret; the lib reads it at call time.
process.env.SESSION_SECRET = "test-secret-for-v11-auth-tests-1234567890abcdef";

/**
 * auth-lockout-v11.test.ts — N1 + C1 + H3 + H4 (v9 re-review).
 *
 * Runs on REAL PGlite (temp dir, real migrations), NOT pg-mem: pg-mem
 * cannot run requests in parallel, so a suite can pass there while the
 * lockout race still lives on real Postgres. Every test below proves
 * its behaviour against the real engine, including the two-tenant
 * scoping (N1) and the 40-way parallel race (C1).
 */

let db: Db;
let lite: PGlite;
let dir: string;
let oldPgliteDir: string | undefined;
let oldDatabaseUrl: string | undefined;

beforeAll(async () => {
  oldPgliteDir = process.env.PGLITE_DIR;
  oldDatabaseUrl = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  dir = mkdtempSync(join(tmpdir(), "school-v11-lockout-"));
  process.env.PGLITE_DIR = dir;
  await migratePGlite();
  lite = new PGlite(dir);
  await lite.waitReady;
  db = drizzleLite(lite, { schema }) as unknown as Db;
  setTestDb(db);
}, 60000);

afterAll(async () => {
  await lite.close();
  rmSync(dir, { recursive: true, force: true });
  if (oldPgliteDir === undefined) delete process.env.PGLITE_DIR;
  else process.env.PGLITE_DIR = oldPgliteDir;
  if (oldDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = oldDatabaseUrl;
});

async function readUser(userId: number) {
  const [row] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  return row;
}

describe("N1 + H3: lockout updates are scoped to their own school", () => {
  it("wrong PINs at school A do not move school B counters, do not re-lock school B users, and a school B user with the correct PIN still logs in", async () => {
    const a = await setupSchool(db, {
      schoolName: "Lockout A School",
      principalName: "A Principal",
      pin: "1111",
    });
    const b = await setupSchool(db, {
      schoolName: "Lockout B School",
      principalName: "B Principal",
      pin: "2222",
    });
    // Two school B users with EXPIRED locks and a stale counter of 5 —
    // the exact rows the unbracketed-OR bug re-locked from school A.
    const expiredLock = new Date(Date.now() - 60_000);
    const mkBUser = async (name: string, pin: string) => {
      const [u] = await db
        .insert(users)
        .values({
          schoolId: b.schoolId,
          name,
          role: "teacher",
          pinHash: await hashPin(pin),
          failedAttempts: 5,
          lockedUntil: expiredLock,
        })
        .returning({ id: users.id });
      return u.id;
    };
    const bTeacher1 = await mkBUser("B Teacher One", "3333");
    const bTeacher2 = await mkBUser("B Teacher Two", "4444");

    // 5 wrong PINs at school A lock school A.
    for (let i = 0; i < 5; i++) {
      expect((await loginWithPin(a.userId, "9999", a.schoolId)).ok).toBe(false);
    }
    expect((await loginWithPin(a.userId, "1111", a.schoolId)).status).toBe(423);

    // A school B user id guessed against school A must not count either.
    expect((await loginWithPin(bTeacher1, "0000", a.schoolId)).ok).toBe(false);

    // School B rows are untouched: same stale counter, same expired lock.
    const t1 = await readUser(bTeacher1);
    const t2 = await readUser(bTeacher2);
    expect(t1.failedAttempts).toBe(5);
    expect(t2.failedAttempts).toBe(5);
    expect(t1.lockedUntil?.getTime()).toBe(expiredLock.getTime());
    expect(t2.lockedUntil?.getTime()).toBe(expiredLock.getTime());

    // And a school B user with the correct PIN still logs in (no 423):
    // the expired lock's stale counter is cleared, not held against them.
    expect((await loginWithPin(bTeacher1, "3333", b.schoolId)).ok).toBe(true);
    const t1After = await readUser(bTeacher1);
    expect(t1After.failedAttempts).toBe(0);
    expect(t1After.lockedUntil).toBeNull();
  });
});

describe("C1: PIN lockout cannot be bypassed by parallel requests (real PGlite)", () => {
  it("40 parallel tries with the correct PIN last do NOT log in", async () => {
    const s = await setupSchool(db, {
      schoolName: "Parallel 40 School",
      principalName: "P40 Principal",
      pin: "1234",
    });
    const attempts = Array.from({ length: 39 }, () =>
      loginWithPin(s.userId, "9999", s.schoolId),
    );
    attempts.push(loginWithPin(s.userId, "1234", s.schoolId));
    const results = await Promise.all(attempts);
    expect(results.every((r) => r.ok === false)).toBe(true);
    // The correct PIN was last: it claimed after the threshold and was
    // refused, not let through.
    expect(results[39].ok).toBe(false);
    // The lock holds afterwards: even a fresh correct PIN is refused.
    const locked = await loginWithPin(s.userId, "1234", s.schoolId);
    expect(locked.ok).toBe(false);
    expect(locked.status).toBe(423);
    const row = await readUser(s.userId);
    expect(row.failedAttempts).toBeGreaterThanOrEqual(5);
    expect(row.lockedUntil).not.toBeNull();
  });

  it("sequential: 4 wrong PINs count as 4 and a correct PIN then resets; 5 wrong PINs lock, and the correct PIN is then refused", async () => {
    const s = await setupSchool(db, {
      schoolName: "Sequential School",
      principalName: "Seq Principal",
      pin: "1234",
    });
    for (let i = 0; i < 4; i++) {
      expect((await loginWithPin(s.userId, "9999", s.schoolId)).ok).toBe(false);
    }
    let row = await readUser(s.userId);
    expect(row.failedAttempts).toBe(4);
    expect(row.lockedUntil).toBeNull();
    expect((await loginWithPin(s.userId, "1234", s.schoolId)).ok).toBe(true);
    row = await readUser(s.userId);
    expect(row.failedAttempts).toBe(0);
    for (let i = 0; i < 5; i++) {
      expect((await loginWithPin(s.userId, "9999", s.schoolId)).ok).toBe(false);
    }
    const locked = await loginWithPin(s.userId, "1234", s.schoolId);
    expect(locked.ok).toBe(false);
    expect(locked.status).toBe(423);
  });
});

describe("H4: old-PIN guesses are counted in their own committed transaction", () => {
  it("12 wrong old PINs leave a non-zero counter and lock the account (no rollback erase)", async () => {
    const s = await setupSchool(db, {
      schoolName: "Old PIN School",
      principalName: "Old Principal",
      pin: "1234",
    });
    const me: CurrentUser = {
      id: s.userId,
      schoolId: s.schoolId,
      name: "Old Principal",
      role: "principal",
      branchId: null,
    };
    for (let i = 0; i < 12; i++) {
      await expect(changeOwnPin(db, me, "0000", "9876")).rejects.toThrow(PinError);
    }
    const row = await readUser(s.userId);
    // The v9 bug left this at 0 after the rollback; now every guess counts.
    expect(row.failedAttempts).toBeGreaterThan(0);
    expect(row.failedAttempts).toBeGreaterThanOrEqual(5);
    expect(row.lockedUntil).not.toBeNull();
    // Even the correct old PIN is refused while locked.
    await expect(changeOwnPin(db, me, "1234", "9876")).rejects.toMatchObject({ status: 423 });
  });

  it("10 parallel wrong old PINs lock changeOwnPin too", async () => {
    const s = await setupSchool(db, {
      schoolName: "Old PIN Parallel School",
      principalName: "OPP Principal",
      pin: "1234",
    });
    const me: CurrentUser = {
      id: s.userId,
      schoolId: s.schoolId,
      name: "OPP Principal",
      role: "principal",
      branchId: null,
    };
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => changeOwnPin(db, me, "0000", "9876")),
    );
    expect(results.every((r) => r.status === "rejected")).toBe(true);
    await expect(changeOwnPin(db, me, "1234", "9876")).rejects.toMatchObject({ status: 423 });
    const row = await readUser(s.userId);
    expect(row.failedAttempts).toBeGreaterThanOrEqual(5);
    expect(row.lockedUntil).not.toBeNull();
  });
});

describe("C1 (admin): the same claim-before-verify + over-limit refusal", () => {
  it("5 wrong + correct credential last in parallel do NOT log in", async () => {
    await createAdminUser({ email: "v11admin@test.local", pin: "4321", name: "V11 Admin" });
    const attempts = Array.from({ length: 5 }, () =>
      loginAdmin("v11admin@test.local", "0000"),
    );
    attempts.push(loginAdmin("v11admin@test.local", "4321"));
    const results = await Promise.all(attempts);
    expect(results.every((r) => r.ok === false)).toBe(true);
    expect(results[5]).toMatchObject({ ok: false, locked: true });
    const locked = await loginAdmin("v11admin@test.local", "4321");
    expect(locked).toMatchObject({ ok: false, locked: true });
  });

  it("a correct credential after an expired lock still logs in", async () => {
    const created = await createAdminUser({
      email: "v11admin2@test.local",
      pin: "4321",
      name: "V11 Admin 2",
    });
    // Expired lock + stale counter, as the old code left behind.
    await db
      .update(adminUsers)
      .set({ failedAttempts: 5, lockedUntil: new Date(Date.now() - 60_000) })
      .where(eq(adminUsers.id, created.id));
    expect(await loginAdmin("v11admin2@test.local", "4321")).toMatchObject({ ok: true });
  });
});

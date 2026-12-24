import { beforeEach, describe, expect, it } from "vitest";
import { makeTestDb, seedBase, TEST_SCHOOL_CODE, TEST_SCHOOL_ID } from "@/lib/__tests__/test-db";
import {
  checkSchoolLoginable,
  generateSchoolCode,
  isValidSchoolCodeFormat,
  regenerateSchoolCode,
  resolveSchoolByCode,
} from "@/lib/schools";
import { createSchool, DuplicateSchoolError, loginWithPin, setupSchool } from "@/lib/setup";
import { createAdminUser, loginAdmin } from "@/lib/admin-auth";
import { adminCreateSchoolUser, AdminUserError, DuplicateUsernameError } from "@/lib/admin-users";
import { eq } from "drizzle-orm";
import { schools } from "@/db/schema";

// Sessions need a secret; the lib reads it at call time.
process.env.SESSION_SECRET = "test-session-secret-for-vitest-only-0123456789abcdef";

describe("code-gated login", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;

  beforeEach(async () => {
    const t = makeTestDb();
    db = t.db;
    base = await seedBase(db);
  });

  it("resolves a valid code, rejects a wrong one with the generic error", async () => {
    const school = await resolveSchoolByCode(db, TEST_SCHOOL_CODE);
    expect(school).not.toBeNull();
    expect(school?.id).toBe(TEST_SCHOOL_ID);
    expect(school?.name).toBe("Test School");

    const missing = await resolveSchoolByCode(db, "NoSuchCode99");
    expect(missing).toBeNull();
    const badFormat = await resolveSchoolByCode(db, "short");
    expect(badFormat).toBeNull();
  });

  it("generated codes are 12 base62 chars", () => {
    for (let i = 0; i < 20; i++) {
      const code = generateSchoolCode();
      expect(code).toHaveLength(12);
      expect(isValidSchoolCodeFormat(code)).toBe(true);
    }
    expect(isValidSchoolCodeFormat("has space!")).toBe(false);
  });

  it("regenerating a code kills the old link immediately", async () => {
    const fresh = await regenerateSchoolCode(db, TEST_SCHOOL_ID);
    expect(fresh).not.toBe(TEST_SCHOOL_CODE);
    expect(await resolveSchoolByCode(db, TEST_SCHOOL_CODE)).toBeNull();
    expect((await resolveSchoolByCode(db, fresh))?.id).toBe(TEST_SCHOOL_ID);
  });

  it("subscription: suspended and expired schools cannot log in", async () => {
    const suspended = await checkSchoolLoginable(db, TEST_SCHOOL_ID);
    expect(suspended.ok).toBe(true); // trial, still valid

    await db.update(schools).set({ status: "suspended" }).where(eq(schools.id, TEST_SCHOOL_ID));
    const blocked = await checkSchoolLoginable(db, TEST_SCHOOL_ID);
    expect(blocked.ok).toBe(false);
    expect(blocked.status).toBe(403);

    await db.update(schools).set({ status: "expired" }).where(eq(schools.id, TEST_SCHOOL_ID));
    expect((await checkSchoolLoginable(db, TEST_SCHOOL_ID)).ok).toBe(false);
  });

  it("trial past trialEndsAt flips to expired at login (the one automatic flip)", async () => {
    await db
      .update(schools)
      .set({ status: "trial", trialEndsAt: new Date(Date.now() - 1000) })
      .where(eq(schools.id, TEST_SCHOOL_ID));
    const check = await checkSchoolLoginable(db, TEST_SCHOOL_ID);
    expect(check.ok).toBe(false);
    expect(check.status).toBe(403);
    const [row] = await db.select({ status: schools.status }).from(schools).where(eq(schools.id, TEST_SCHOOL_ID));
    expect(row.status).toBe("expired");
  });

  it("loginWithPin: wrong PIN 401, correct PIN ok, 5 wrong -> 15-min lockout", async () => {
    const { schoolId, userId } = await setupSchool(db, {
      schoolName: "PIN Test School",
      principalName: "PIN Principal",
      pin: "1234",
    });
    // Wrong PIN
    const wrong = await loginWithPin(userId, "9999", schoolId);
    expect(wrong.ok).toBe(false);
    expect(wrong.status).toBe(401);
    // Correct PIN (also resets the failure counter)
    const good = await loginWithPin(userId, "1234", schoolId);
    expect(good.ok).toBe(true);
    expect(good.userId).toBe(userId);
    // Five consecutive wrong PINs -> locked
    for (let i = 0; i < 5; i++) {
      const w = await loginWithPin(userId, "9999", schoolId);
      expect(w.ok).toBe(false);
      expect(w.status).toBe(401);
    }
    const locked = await loginWithPin(userId, "1234", schoolId);
    expect(locked.ok).toBe(false);
    expect(locked.status).toBe(423);
    void base;
  });

  it("loginWithPin on an expired school is refused before the PIN check", async () => {
    const { schoolId, userId } = await setupSchool(db, {
      schoolName: "Expired PIN School",
      principalName: "Exp Principal",
      pin: "1234",
    });
    await db.update(schools).set({ status: "expired" }).where(eq(schools.id, schoolId));
    const res = await loginWithPin(userId, "1234", schoolId);
    expect(res.ok).toBe(false);
    expect(res.status).toBe(403);
  });

  it("duplicate school name (case-insensitive) or phone -> DuplicateSchoolError", async () => {
    await createSchool({ schoolName: "Unique School", principalName: "P One", pin: "1234", phone: "03001234567" });
    await expect(
      createSchool({ schoolName: "unique school", principalName: "P Two", pin: "1234" }),
    ).rejects.toThrow(DuplicateSchoolError);
    await expect(
      createSchool({ schoolName: "Another School", principalName: "P Three", pin: "1234", phone: "03001234567" }),
    ).rejects.toThrow(DuplicateSchoolError);
  });

  it("setupSchool creates NO classes — the app starts empty", async () => {
    const { schoolId } = await setupSchool(db, {
      schoolName: "Empty School",
      principalName: "E Principal",
      pin: "1234",
    });
    const { classes } = await import("@/db/schema");
    const rows = await db.select().from(classes).where(eq(classes.schoolId, schoolId));
    expect(rows).toHaveLength(0);
  });
});

describe("admin separation + admin add-user", () => {
  let db: ReturnType<typeof makeTestDb>["db"];

  beforeEach(async () => {
    const t = makeTestDb();
    db = t.db;
  });

  it("createAdminUser + loginAdmin round-trip; wrong PIN fails", async () => {
    const created = await createAdminUser({ email: "admin@test.local", pin: "4321", name: "Super Admin" });
    expect(created.id).toBeGreaterThan(0);
    // Email match is case-insensitive
    const ok = await loginAdmin("ADMIN@test.local", "4321");
    expect(ok).toEqual({ ok: true, adminId: created.id });
    expect(await loginAdmin("admin@test.local", "0000")).toEqual(
      expect.objectContaining({ ok: false }),
    );
    expect(await loginAdmin("nobody@test.local", "4321")).toEqual(
      expect.objectContaining({ ok: false }),
    );
  });

  it("admin add-user: 201 shape, duplicate name 409, bad role 400, missing school 404", async () => {
    const { schoolId } = await setupSchool(db, {
      schoolName: "Add User School",
      principalName: "AU Principal",
      pin: "1234",
    });
    const created = await adminCreateSchoolUser(db, schoolId, {
      name: "New Teacher",
      role: "teacher",
      pin: "5678",
    });
    expect(created.userId).toBeGreaterThan(0);
    expect(created.role).toBe("teacher");
    expect(created.schoolName).toBe("Add User School");
    expect(created.loginUrl).toContain("/login?t=");

    await expect(
      adminCreateSchoolUser(db, schoolId, { name: "new teacher", role: "teacher", pin: "5678" }),
    ).rejects.toThrow(DuplicateUsernameError);

    await expect(
      adminCreateSchoolUser(db, schoolId, { name: "Bad Role", role: "superuser", pin: "5678" }),
    ).rejects.toThrow(AdminUserError);

    await expect(
      adminCreateSchoolUser(db, 999999, { name: "Ghost", role: "teacher", pin: "5678" }),
    ).rejects.toThrow(AdminUserError);
  });

  it("same username in a DIFFERENT school is fine", async () => {
    const a = await setupSchool(db, { schoolName: "School A", principalName: "PA", pin: "1234" });
    const b = await setupSchool(db, { schoolName: "School B", principalName: "PB", pin: "1234" });
    await adminCreateSchoolUser(db, a.schoolId, { name: "Shared Name", role: "teacher", pin: "5678" });
    const second = await adminCreateSchoolUser(db, b.schoolId, { name: "Shared Name", role: "teacher", pin: "5678" });
    expect(second.userId).toBeGreaterThan(0);
  });
});

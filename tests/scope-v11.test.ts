import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/db/schema";
import { MIGRATION_STATEMENTS } from "@/db/migration-sql";
import type { Db } from "@/db";
import { makeTestDb, seedBase, TEST_SCHOOL_ID } from "@/lib/__tests__/test-db";
import { biseEntries, classes, schools, students, users } from "@/db/schema";
import { branchCondition, isBranchScoped } from "@/lib/scope";
import { listAuditLog, logAudit } from "@/lib/audit";
import { createBranch } from "@/lib/branches";
import { adminCreateSchoolUser } from "@/lib/admin-users";
import { linkParentStudents } from "@/lib/students";
import {
  ATTENDANCE_CODE_MAX_ATTEMPTS,
  _resetAttendanceCodeAttemptsForTests,
  createAttendanceCode,
  useAttendanceCode,
} from "@/lib/attendance";
import type { CurrentUser } from "@/lib/auth";

/**
 * scope-v11.test.ts — School v11 scope/branch cluster (M1, N5, M7).
 *
 * - M1: the /alumni and /audit PAGES are cookie-bound server
 *   components, so vitest cannot invoke them directly. These tests run
 *   the exact query each page now runs (copied verbatim from the page)
 *   against a two-branch seed, which pins the branch filter the pages
 *   apply. The /api/audit-log route already applied the same actor
 *   filter; the audit page now mirrors it.
 * - N5: the BISE [id] route handlers are invoked directly, with
 *   requireUser mocked to return the acting branch admin.
 * - M7: the parallel-guess test runs on REAL PGlite (pg-mem cannot run
 *   requests in parallel, so a suite can pass while the race lives).
 */

// The BISE route reads the session through requireUser; the mock lets
// each test pick the acting user. (Name must start with `mock` for
// vi.mock's factory to reference it.)
let mockCurrentUser: CurrentUser | null = null;

vi.mock("@/lib/auth", async (importOriginal) => {
  const orig = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...orig,
    requireUser: async () => {
      if (!mockCurrentUser) throw new orig.UnauthorizedError("not signed in");
      return mockCurrentUser;
    },
    getCurrentUser: async () => mockCurrentUser,
  };
});

// Imported AFTER the mock so the route reads the mocked session.
import { DELETE, PATCH } from "@/app/api/bise/[id]/route";

async function makeBranchAdmin(
  db: ReturnType<typeof makeTestDb>["db"],
  principal: CurrentUser,
  name: string,
  branchId: number,
): Promise<CurrentUser> {
  const created = await adminCreateSchoolUser(
    db,
    TEST_SCHOOL_ID,
    { name, role: "admin", pin: "4444", branchId },
    { kind: "user", user: principal },
  );
  return { id: created.userId, schoolId: TEST_SCHOOL_ID, name, role: "admin", branchId };
}

describe("M1: alumni + audit pages are branch-scoped", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;
  let branchAId: number;
  let branchBId: number;
  let branchAdminA: CurrentUser;
  let branchAdminB: CurrentUser;

  beforeEach(async () => {
    db = makeTestDb().db;
    base = await seedBase(db);
    branchAId = (await createBranch(db, base.principal, { name: "Branch A" })).branchId;
    branchBId = (await createBranch(db, base.principal, { name: "Branch B" })).branchId;
    branchAdminA = await makeBranchAdmin(db, base.principal, "Branch Admin A", branchAId);
    branchAdminB = await makeBranchAdmin(db, base.principal, "Branch Admin B", branchBId);
  });

  /** The exact query src/app/(app)/alumni/page.tsx now runs. */
  async function alumniFor(user: CurrentUser) {
    const conditions = [eq(students.schoolId, user.schoolId)];
    const bc = branchCondition(user, students.branchId);
    if (bc) conditions.push(bc);
    const rows = await db
      .select()
      .from(students)
      .where(and(...conditions))
      .orderBy(asc(students.alumniYear), asc(students.name));
    return rows.filter((s) => s.status === "alumni");
  }

  /** The exact branch filter src/app/(app)/audit/page.tsx now applies. */
  async function auditFor(user: CurrentUser) {
    if (isBranchScoped(user)) {
      const branchUsers = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.schoolId, user.schoolId), eq(users.branchId, user.branchId as number)));
      const actorUserIds = branchUsers.map((u) => u.id);
      if (actorUserIds.length === 0) return [];
      return listAuditLog(db, user.schoolId, { limit: 200, actorUserIds });
    }
    return listAuditLog(db, user.schoolId, { limit: 200 });
  }

  it("branch admin on /alumni sees ONLY their own branch's alumni (not the other branch, not main campus)", async () => {
    await db.insert(students).values([
      { schoolId: TEST_SCHOOL_ID, classId: base.classAId, branchId: branchAId, name: "Alumni A", admissionDate: "2020-01-05", status: "alumni", alumniYear: 2024 },
      { schoolId: TEST_SCHOOL_ID, classId: base.classAId, branchId: branchBId, name: "Alumni B", admissionDate: "2020-01-05", status: "alumni", alumniYear: 2024 },
      { schoolId: TEST_SCHOOL_ID, classId: base.classAId, branchId: null, name: "Alumni Main", admissionDate: "2020-01-05", status: "alumni", alumniYear: 2024 },
      // Active students are not alumni for anyone.
      { schoolId: TEST_SCHOOL_ID, classId: base.classAId, branchId: branchAId, name: "Active A", admissionDate: "2026-01-05", status: "active" },
    ]);
    expect((await alumniFor(branchAdminA)).map((s) => s.name)).toEqual(["Alumni A"]);
    expect((await alumniFor(branchAdminB)).map((s) => s.name)).toEqual(["Alumni B"]);
    // School-wide principal still sees every branch + main campus.
    expect((await alumniFor(base.principal)).map((s) => s.name).sort()).toEqual([
      "Alumni A",
      "Alumni B",
      "Alumni Main",
    ]);
  });

  it("branch admin on /audit sees ONLY their own branch's entries", async () => {
    await logAudit(db, { schoolId: TEST_SCHOOL_ID, actor: { kind: "user", user: branchAdminA }, action: "user_created", detail: "by A" });
    await logAudit(db, { schoolId: TEST_SCHOOL_ID, actor: { kind: "user", user: branchAdminB }, action: "user_created", detail: "by B" });
    await logAudit(db, { schoolId: TEST_SCHOOL_ID, actor: { kind: "user", user: base.principal }, action: "user_created", detail: "by principal" });
    expect((await auditFor(branchAdminA)).map((r) => r.detail)).toEqual(["by A"]);
    expect((await auditFor(branchAdminB)).map((r) => r.detail)).toEqual(["by B"]);
    // School-wide principal sees all three — plus the audit rows the
    // setup itself wrote (branch creation + branch-admin creation, all
    // by the principal).
    const principalRows = (await auditFor(base.principal)).map((r) => r.detail);
    expect(principalRows).toHaveLength(7);
    expect(principalRows).toEqual(expect.arrayContaining(["by A", "by B", "by principal"]));
  });
});

describe("N5: branch admin cannot edit/delete another branch's BISE entry", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;
  let branchAId: number;
  let branchBId: number;
  let branchAdminA: CurrentUser;
  let entryAId: number;
  let entryBId: number;

  beforeEach(async () => {
    db = makeTestDb().db;
    base = await seedBase(db);
    branchAId = (await createBranch(db, base.principal, { name: "Branch A" })).branchId;
    branchBId = (await createBranch(db, base.principal, { name: "Branch B" })).branchId;
    branchAdminA = await makeBranchAdmin(db, base.principal, "Branch Admin A", branchAId);
    const [classA] = await db
      .insert(classes)
      .values({ schoolId: TEST_SCHOOL_ID, name: "Class 7", section: "", branchId: branchAId })
      .returning({ id: classes.id });
    const [classB] = await db
      .insert(classes)
      .values({ schoolId: TEST_SCHOOL_ID, name: "Class 8", section: "", branchId: branchBId })
      .returning({ id: classes.id });
    const [kidA] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: classA.id, branchId: branchAId, name: "Kid A", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    const [kidB] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: classB.id, branchId: branchBId, name: "Kid B", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    [entryAId] = (
      await db
        .insert(biseEntries)
        .values({ schoolId: TEST_SCHOOL_ID, studentId: kidA.id, examYear: 2026 })
        .returning({ id: biseEntries.id })
    ).map((r) => r.id);
    [entryBId] = (
      await db
        .insert(biseEntries)
        .values({ schoolId: TEST_SCHOOL_ID, studentId: kidB.id, examYear: 2026 })
        .returning({ id: biseEntries.id })
    ).map((r) => r.id);
    mockCurrentUser = branchAdminA;
  });

  function patchReq(body: unknown): Request {
    return new Request(`http://test/api/bise/${entryBId}`, {
      method: "PATCH",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  }

  it("PATCH on another branch's entry is 403 and changes nothing; own branch still edits", async () => {
    const denied = await PATCH(patchReq({ challanNo: "CH-999" }), {
      params: Promise.resolve({ id: String(entryBId) }),
    });
    expect(denied.status).toBe(403);
    const [untouched] = await db.select().from(biseEntries).where(eq(biseEntries.id, entryBId));
    expect(untouched.challanNo).toBeNull();

    const allowed = await PATCH(
      new Request(`http://test/api/bise/${entryAId}`, {
        method: "PATCH",
        body: JSON.stringify({ challanNo: "CH-111", status: "ready" }),
        headers: { "content-type": "application/json" },
      }),
      { params: Promise.resolve({ id: String(entryAId) }) },
    );
    expect(allowed.status).toBe(200);
    const [edited] = await db.select().from(biseEntries).where(eq(biseEntries.id, entryAId));
    expect(edited.challanNo).toBe("CH-111");
    expect(edited.status).toBe("ready");
  });

  it("DELETE on another branch's entry is 403 and the row survives; own branch deletes", async () => {
    const denied = await DELETE(new Request(`http://test/api/bise/${entryBId}`, { method: "DELETE" }), {
      params: Promise.resolve({ id: String(entryBId) }),
    });
    expect(denied.status).toBe(403);
    expect(await db.select().from(biseEntries).where(eq(biseEntries.id, entryBId))).toHaveLength(1);

    const allowed = await DELETE(new Request(`http://test/api/bise/${entryAId}`, { method: "DELETE" }), {
      params: Promise.resolve({ id: String(entryAId) }),
    });
    expect(allowed.status).toBe(200);
    expect(await db.select().from(biseEntries).where(eq(biseEntries.id, entryAId))).toHaveLength(0);
  });

  it("school-wide principal can still edit/delete either branch's entry", async () => {
    mockCurrentUser = base.principal;
    const edited = await PATCH(patchReq({ challanNo: "CH-777" }), {
      params: Promise.resolve({ id: String(entryBId) }),
    });
    expect(edited.status).toBe(200);
    const deleted = await DELETE(new Request(`http://test/api/bise/${entryBId}`, { method: "DELETE" }), {
      params: Promise.resolve({ id: String(entryBId) }),
    });
    expect(deleted.status).toBe(200);
  });

  it("teacher gate still holds: own class edits, other class 403", async () => {
    // Teacher is assigned to seedBase classAId only.
    const [kidInA] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Kid In A", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    const [entryInA] = await db
      .insert(biseEntries)
      .values({ schoolId: TEST_SCHOOL_ID, studentId: kidInA.id, examYear: 2026 })
      .returning({ id: biseEntries.id });
    mockCurrentUser = base.teacher;
    const own = await PATCH(
      new Request(`http://test/api/bise/${entryInA.id}`, {
        method: "PATCH",
        body: JSON.stringify({ challanNo: "CH-T1" }),
        headers: { "content-type": "application/json" },
      }),
      { params: Promise.resolve({ id: String(entryInA.id) }) },
    );
    expect(own.status).toBe(200);
    const other = await PATCH(patchReq({ challanNo: "CH-T2" }), {
      params: Promise.resolve({ id: String(entryBId) }),
    });
    expect(other.status).toBe(403);
  });
});

describe("M7: attendance code — reserve-before-verify on real PGlite", () => {
  let client: PGlite;
  let db: Db;
  let base: Awaited<ReturnType<typeof seedBase>>;
  let kidId: number;

  beforeAll(async () => {
    client = new PGlite();
    await client.waitReady;
    for (const stmt of MIGRATION_STATEMENTS) {
      try {
        await client.query(stmt);
      } catch (err) {
        if (/already exists/i.test(err instanceof Error ? err.message : String(err))) continue;
        throw err;
      }
    }
    db = drizzle(client, { schema }) as unknown as Db;
    await db.insert(schools).values({
      id: TEST_SCHOOL_ID,
      name: "PGlite Test School",
      city: "Multan",
      principalName: "Test Principal",
      code: "PGliteCode1",
      status: "trial",
    });
    base = await seedBase(db);
    const [kid] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Code Kid", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    kidId = kid.id;
    await linkParentStudents(db, TEST_SCHOOL_ID, base.parent.id, [kidId]);
  }, 60000);

  afterAll(async () => {
    await client.close();
  });

  beforeEach(() => {
    _resetAttendanceCodeAttemptsForTests();
  });

  it("200 parallel wrong guesses: only 5 are evaluated, the rest are refused, and the right code then fails", async () => {
    const date = "2026-12-21";
    const { code } = await createAttendanceCode(db, base.principal, base.classAId, date);
    // 200 distinct wrong codes (000000–000199; the real code is >= 100000).
    const wrongCodes = Array.from({ length: 200 }, (_, i) => String(i).padStart(6, "0"));
    expect(wrongCodes).not.toContain(code);
    const results = await Promise.all(
      wrongCodes.map((c) => useAttendanceCode(db, base.parent, { classId: base.classAId, date, code: c, studentId: kidId })),
    );
    const evaluated = results.filter((r) => r.status === "invalidCode").length;
    const refused = results.filter((r) => r.status === "tooManyAttempts").length;
    expect(evaluated).toBe(ATTENDANCE_CODE_MAX_ATTEMPTS);
    expect(refused).toBe(200 - ATTENDANCE_CODE_MAX_ATTEMPTS);
    // The correct code must NOT work after the limit is spent.
    const after = await useAttendanceCode(db, base.parent, { classId: base.classAId, date, code, studentId: kidId });
    expect(after.ok).toBe(false);
    expect(after.status).toBe("tooManyAttempts");
  });

  it("sequential: 4 wrong guesses still leave the right code working; the 6th guess is locked out", async () => {
    const date = "2026-12-22";
    const { code } = await createAttendanceCode(db, base.principal, base.classAId, date);
    for (let i = 0; i < 4; i++) {
      const r = await useAttendanceCode(db, base.parent, { classId: base.classAId, date, code: "000000", studentId: kidId });
      expect(r.status).toBe("invalidCode");
    }
    const ok = await useAttendanceCode(db, base.parent, { classId: base.classAId, date, code, studentId: kidId });
    expect(ok).toEqual({ ok: true, status: "marked" });
  });

  it("sequential: 5 wrong guesses lock the parent out — the right code fails until the window passes", async () => {
    const date = "2026-12-23";
    const { code } = await createAttendanceCode(db, base.principal, base.classAId, date);
    for (let i = 0; i < 5; i++) {
      const r = await useAttendanceCode(db, base.parent, { classId: base.classAId, date, code: "000000", studentId: kidId });
      expect(r.status).toBe("invalidCode");
    }
    const locked = await useAttendanceCode(db, base.parent, { classId: base.classAId, date, code, studentId: kidId });
    expect(locked.ok).toBe(false);
    expect(locked.status).toBe("tooManyAttempts");
  });
});

describe("M7: lock window expiry (pg-mem harness, fake timers)", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;
  let kidId: number;

  beforeEach(async () => {
    db = makeTestDb().db;
    base = await seedBase(db);
    const [kid] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Window Kid", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    kidId = kid.id;
    await linkParentStudents(db, TEST_SCHOOL_ID, base.parent.id, [kidId]);
    _resetAttendanceCodeAttemptsForTests();
  });

  it("after 5 wrong guesses the right code fails; after the 15-minute window it works again", async () => {
    vi.useFakeTimers();
    try {
      const date = "2026-12-24";
      const { code } = await createAttendanceCode(db, base.principal, base.classAId, date);
      for (let i = 0; i < 5; i++) {
        const r = await useAttendanceCode(db, base.parent, { classId: base.classAId, date, code: "000000", studentId: kidId });
        expect(r.status).toBe("invalidCode");
      }
      const locked = await useAttendanceCode(db, base.parent, { classId: base.classAId, date, code, studentId: kidId });
      expect(locked.status).toBe("tooManyAttempts");
      vi.advanceTimersByTime(15 * 60 * 1000 + 1000);
      const ok = await useAttendanceCode(db, base.parent, { classId: base.classAId, date, code, studentId: kidId });
      expect(ok).toEqual({ ok: true, status: "marked" });
    } finally {
      vi.useRealTimers();
    }
  });
});

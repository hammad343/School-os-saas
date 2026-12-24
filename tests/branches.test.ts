import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb, seedBase, TEST_SCHOOL_ID } from "@/lib/__tests__/test-db";
import { branches, classes, feeBills, students, users } from "@/db/schema";
import type { CurrentUser } from "@/lib/auth";
import { adminCreateSchoolUser, AdminUserError } from "@/lib/admin-users";
import {
  BranchError,
  createBranch,
  deleteBranch,
  generateBranchCode,
  listBranches,
  moveClass,
  moveStudent,
  setSchoolUserActive,
  updateBranch,
} from "@/lib/branches";
import { createClass, createStudent, listStudents } from "@/lib/students";
import { createFeeHead, generateBills, payBill } from "@/lib/fees";
import { buildSchoolDump } from "@/lib/backup";
import { restoreBackup } from "@/lib/restore";

/**
 * branches.test.ts — Branches module (spec §15, v8).
 *
 * - CRUD: principal / school-wide admin only; duplicate code 409;
 *   delete blocked while referenced (409); code is generated with
 *   crypto.randomInt, never reused on update.
 * - Takeover (Madrasa v13 Nazim lesson, mirrored): a branch-admin may
 *   NEVER create another branch-admin, escalate to principal, or
 *   deactivate the principal — enforced in the SERVICE layer; the DB
 *   is unchanged after each rejected attempt. The principal still can.
 * - Scoping: a branch-scoped user sees only their own branch's rows
 *   (students / bills / payBill), enforced in the query; the row-id
 *   trap applies with the branch predicate (other-branch id → 404).
 * - Fees: challan/receipt series stay PER SCHOOL; a bill records its
 *   student's branch at generation; a move changes FUTURE bills only.
 * - Backup/restore round-trip carries branches + branchIds.
 */

describe("Branches — CRUD", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;

  beforeEach(async () => {
    db = makeTestDb().db;
    base = await seedBase(db);
  });

  it("principal creates a branch; code auto-generated and unique per school", async () => {
    const b = await createBranch(db, base.principal, { name: "شاخ 2 — گلبرگ", city: "لاہور" });
    expect(b.branchId).toBeGreaterThan(0);
    expect(b.code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    const b2 = await createBranch(db, base.principal, { name: "شاخ 3" });
    expect(b2.code).not.toBe(b.code);
    const list = await listBranches(db, TEST_SCHOOL_ID);
    expect(list).toHaveLength(2);
    expect(list[0].studentCount).toBe(0);
  });

  it("school-wide admin can create; branch-admin / teacher / parent get 403", async () => {
    await createBranch(db, base.admin, { name: "Admin branch" });
    const ba = await adminCreateSchoolUser(db, TEST_SCHOOL_ID, { name: "Branch Admin", role: "admin", pin: "4444", branchId: 1 }, { kind: "user", user: base.principal });
    const branchAdmin: CurrentUser = { id: ba.userId, schoolId: TEST_SCHOOL_ID, name: "Branch Admin", role: "admin", branchId: 1 };
    await expect(createBranch(db, branchAdmin, { name: "Nope" })).rejects.toMatchObject({ status: 403 });
    await expect(createBranch(db, base.teacher, { name: "Nope" })).rejects.toMatchObject({ status: 403 });
    await expect(createBranch(db, base.parent, { name: "Nope" })).rejects.toMatchObject({ status: 403 });
    expect(await listBranches(db, TEST_SCHOOL_ID)).toHaveLength(1);
  });

  it("duplicate code is 409; code never changes on update", async () => {
    const b = await createBranch(db, base.principal, { name: "A", code: "MAIN01" });
    await expect(createBranch(db, base.principal, { name: "B", code: "main01" })).rejects.toMatchObject({ status: 409 });
    // updateBranch returns { id } only — re-read the row to verify.
    await updateBranch(db, base.principal, b.branchId, { name: "A renamed", city: "ملتان" });
    const [updated] = await listBranches(db, TEST_SCHOOL_ID);
    expect(updated.name).toBe("A renamed");
    expect(updated.code).toBe("MAIN01");
  });

  it("delete blocked while referenced; empty branch deletes", async () => {
    const b = await createBranch(db, base.principal, { name: "Used" });
    await createStudent(db, TEST_SCHOOL_ID, { classId: base.classAId, name: "Ali", admissionDate: "2026-01-05", branchId: b.branchId }, base.principal);
    await expect(deleteBranch(db, base.principal, b.branchId)).rejects.toMatchObject({ status: 409 });
    expect(await listBranches(db, TEST_SCHOOL_ID)).toHaveLength(1);
    const empty = await createBranch(db, base.principal, { name: "Empty" });
    await deleteBranch(db, base.principal, empty.branchId);
    expect(await listBranches(db, TEST_SCHOOL_ID)).toHaveLength(1);
  });

  it("branch-admin cannot update/delete a branch", async () => {
    const b = await createBranch(db, base.principal, { name: "X" });
    const ba = await adminCreateSchoolUser(db, TEST_SCHOOL_ID, { name: "BA", role: "admin", pin: "4444", branchId: b.branchId }, { kind: "user", user: base.principal });
    const branchAdmin: CurrentUser = { id: ba.userId, schoolId: TEST_SCHOOL_ID, name: "BA", role: "admin", branchId: b.branchId };
    await expect(updateBranch(db, branchAdmin, b.branchId, { name: "Hijack" })).rejects.toMatchObject({ status: 403 });
    await expect(deleteBranch(db, branchAdmin, b.branchId)).rejects.toMatchObject({ status: 403 });
  });

  it("generateBranchCode uses the unambiguous alphabet (no 0/O/1/I/L)", () => {
    for (let i = 0; i < 50; i++) {
      expect(generateBranchCode()).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    }
  });
});

describe("Branches — takeover guards (Madrasa v13 lesson)", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;
  let branch: Awaited<ReturnType<typeof createBranch>>;
  let branchAdmin: CurrentUser;

  beforeEach(async () => {
    db = makeTestDb().db;
    base = await seedBase(db);
    branch = await createBranch(db, base.principal, { name: "گلبرگ" });
    const ba = await adminCreateSchoolUser(
      db,
      TEST_SCHOOL_ID,
      { name: "Branch Admin", role: "admin", pin: "4444", branchId: branch.branchId },
      { kind: "user", user: base.principal },
    );
    branchAdmin = { id: ba.userId, schoolId: TEST_SCHOOL_ID, name: "Branch Admin", role: "admin", branchId: branch.branchId };
  });

  const countUsers = async () => (await db.select().from(users).where(eq(users.schoolId, TEST_SCHOOL_ID))).length;

  it("branch-admin CANNOT create another branch-admin — rejected, DB unchanged", async () => {
    const before = await countUsers();
    await expect(
      adminCreateSchoolUser(db, TEST_SCHOOL_ID, { name: "Sneaky", role: "admin", pin: "5555", branchId: branch.branchId }, { kind: "user", user: branchAdmin }),
    ).rejects.toThrow(AdminUserError);
    expect(await countUsers()).toBe(before);
  });

  it("branch-admin CANNOT create a principal — rejected, DB unchanged", async () => {
    const before = await countUsers();
    await expect(
      adminCreateSchoolUser(db, TEST_SCHOOL_ID, { name: "Fake Principal", role: "principal", pin: "5555" }, { kind: "user", user: branchAdmin }),
    ).rejects.toThrow(AdminUserError);
    expect(await countUsers()).toBe(before);
  });

  it("branch-admin CANNOT deactivate the principal — rejected, principal stays active", async () => {
    await expect(
      setSchoolUserActive(db, { kind: "user", user: branchAdmin }, base.principal.id, false),
    ).rejects.toMatchObject({ status: 403 });
    const [p] = await db.select().from(users).where(eq(users.id, base.principal.id));
    expect(p.isActive).toBe(true);
  });

  it("branch-admin CANNOT activate/deactivate another branch-admin — rejected, target unchanged", async () => {
    const other = await adminCreateSchoolUser(db, TEST_SCHOOL_ID, { name: "Other BA", role: "admin", pin: "6666", branchId: branch.branchId }, { kind: "user", user: base.principal });
    await setSchoolUserActive(db, { kind: "user", user: base.principal }, other.userId, false);
    await expect(
      setSchoolUserActive(db, { kind: "user", user: branchAdmin }, other.userId, true),
    ).rejects.toMatchObject({ status: 403 });
    const [row] = await db.select().from(users).where(eq(users.id, other.userId));
    expect(row.isActive).toBe(false);
  });

  it("principal CAN create / deactivate / activate a branch-admin", async () => {
    const created = await adminCreateSchoolUser(db, TEST_SCHOOL_ID, { name: "BA2", role: "admin", pin: "7777", branchId: branch.branchId }, { kind: "user", user: base.principal });
    await setSchoolUserActive(db, { kind: "user", user: base.principal }, created.userId, false);
    let [row] = await db.select().from(users).where(eq(users.id, created.userId));
    expect(row.isActive).toBe(false);
    await setSchoolUserActive(db, { kind: "user", user: base.principal }, created.userId, true);
    [row] = await db.select().from(users).where(eq(users.id, created.userId));
    expect(row.isActive).toBe(true);
  });

  it("branch-admin's own-branch staff actions preserved: create staff/student in own branch OK, other branch 403", async () => {
    // Student in own branch — allowed. (createStudent returns { id }
    // only — re-read the row to verify its branch.)
    const st = await createStudent(db, TEST_SCHOOL_ID, { classId: base.classAId, name: "Own Branch Student", admissionDate: "2026-01-05" }, branchAdmin);
    const [stRow] = await db.select().from(students).where(eq(students.id, st.id));
    expect(stRow.branchId).toBe(branch.branchId);
    // Student with branch null (the API's "main campus") — the lib
    // treats null as "default", so a branch-scoped actor's student is
    // FORCED into their own branch, never main campus. (The route also
    // converts null → undefined, so this cannot leak across branches.)
    const mainReq = await createStudent(db, TEST_SCHOOL_ID, { classId: base.classAId, name: "Main", admissionDate: "2026-01-05", branchId: null }, branchAdmin);
    const [mainRow] = await db.select().from(students).where(eq(students.id, mainReq.id));
    expect(mainRow.branchId).toBe(branch.branchId);
    // Student in another branch — forbidden.
    const otherBranch = await createBranch(db, base.principal, { name: "Other" });
    await expect(
      createStudent(db, TEST_SCHOOL_ID, { classId: base.classAId, name: "Other", admissionDate: "2026-01-05", branchId: otherBranch.branchId }, branchAdmin),
    ).rejects.toMatchObject({ status: 403 });
    // A branch-scoped teacher (created by the principal) can be deactivated by the branch-admin.
    const t = await adminCreateSchoolUser(db, TEST_SCHOOL_ID, { name: "Branch Teacher", role: "teacher", pin: "8888", branchId: branch.branchId }, { kind: "user", user: base.principal });
    await setSchoolUserActive(db, { kind: "user", user: branchAdmin }, t.userId, false);
    const [row] = await db.select().from(users).where(eq(users.id, t.userId));
    expect(row.isActive).toBe(false);
  });

  it("principal with a branchId is rejected (principal is never branch-scoped)", async () => {
    await expect(
      adminCreateSchoolUser(db, TEST_SCHOOL_ID, { name: "Scoped Principal", role: "principal", pin: "9999", branchId: branch.branchId }, { kind: "user", user: base.principal }),
    ).rejects.toThrow(AdminUserError);
  });

  it("creating a user for a non-existent branch is 404", async () => {
    await expect(
      adminCreateSchoolUser(db, TEST_SCHOOL_ID, { name: "Ghost", role: "teacher", pin: "1111", branchId: 99999 }, { kind: "user", user: base.principal }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("null actor cannot create a principal or branch-admin (service-layer deny)", async () => {
    await expect(
      adminCreateSchoolUser(db, TEST_SCHOOL_ID, { name: "No Actor BA", role: "admin", pin: "2222", branchId: branch.branchId }, null),
    ).rejects.toThrow(AdminUserError);
    await expect(
      adminCreateSchoolUser(db, TEST_SCHOOL_ID, { name: "No Actor P", role: "principal", pin: "2222" }, null),
    ).rejects.toThrow(AdminUserError);
  });
});

describe("Branches — scoping + fees + moves", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;
  let branch: Awaited<ReturnType<typeof createBranch>>;
  let branchAdmin: CurrentUser;

  beforeEach(async () => {
    db = makeTestDb().db;
    base = await seedBase(db);
    branch = await createBranch(db, base.principal, { name: "گلبرگ" });
    const ba = await adminCreateSchoolUser(db, TEST_SCHOOL_ID, { name: "BA", role: "admin", pin: "4444", branchId: branch.branchId }, { kind: "user", user: base.principal });
    branchAdmin = { id: ba.userId, schoolId: TEST_SCHOOL_ID, name: "BA", role: "admin", branchId: branch.branchId };
  });

  it("listStudents: branch-scoped user sees only their branch; asking another branch is 403, not an empty list", async () => {
    await createStudent(db, TEST_SCHOOL_ID, { classId: base.classAId, name: "Main Student", admissionDate: "2026-01-05" }, base.principal);
    await createStudent(db, TEST_SCHOOL_ID, { classId: base.classAId, name: "Branch Student", admissionDate: "2026-01-05", branchId: branch.branchId }, base.principal);
    const own = await listStudents(db, branchAdmin);
    expect(own).toHaveLength(1);
    expect(own[0].name).toBe("Branch Student");
    const all = await listStudents(db, base.principal);
    expect(all).toHaveLength(2);
    const mainOnly = await listStudents(db, base.principal, undefined, null);
    expect(mainOnly).toHaveLength(1);
    expect(mainOnly[0].name).toBe("Main Student");
    await expect(listStudents(db, branchAdmin, undefined, null)).rejects.toMatchObject({ status: 403 });
  });

  it("new student defaults to the class's branch; createClass honours branchId", async () => {
    const cls = await createClass(db, TEST_SCHOOL_ID, { name: "Class 7", section: "B", branchId: branch.branchId }, base.principal);
    const [clsRow] = await db.select().from(classes).where(eq(classes.id, cls.id));
    expect(clsRow.branchId).toBe(branch.branchId);
    const st = await createStudent(db, TEST_SCHOOL_ID, { classId: cls.id, name: "Class Branch Student", admissionDate: "2026-01-05" }, base.principal);
    const [stRow] = await db.select().from(students).where(eq(students.id, st.id));
    expect(stRow.branchId).toBe(branch.branchId);
  });

  it("bills record the student's branch; branch user cannot pay another branch's bill (404); series stays per-school", async () => {
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 1000 }, base.principal);
    const mainSt = await createStudent(db, TEST_SCHOOL_ID, { classId: base.classAId, name: "Main", admissionDate: "2026-01-05" }, base.principal);
    const brSt = await createStudent(db, TEST_SCHOOL_ID, { classId: base.classAId, name: "Branch", admissionDate: "2026-01-05", branchId: branch.branchId }, base.principal);
    const { created } = await generateBills(db, TEST_SCHOOL_ID, { month: "2026-12" }, base.principal);
    expect(created).toBe(2);
    const bills = await db.select().from(feeBills).where(eq(feeBills.schoolId, TEST_SCHOOL_ID));
    const mainBill = bills.find((b) => b.studentId === mainSt.id)!;
    const brBill = bills.find((b) => b.studentId === brSt.id)!;
    expect(mainBill.branchId).toBeNull();
    expect(brBill.branchId).toBe(branch.branchId);
    // Per-school series: challan numbers are consecutive across branches
    // (CH-000001 then CH-000002) — the series never restarts per branch.
    expect([mainBill.challanNo, brBill.challanNo].sort()).toEqual(["CH-000001", "CH-000002"]);
    // Pay BEFORE generating the next month: an unpaid Dec bill is
    // CARRIED into Jan and can no longer be paid directly (ledger
    // rule — the Dec bill becomes "carried").
    await expect(payBill(db, TEST_SCHOOL_ID, mainBill.id, { amount: 1000, method: "cash" }, branchAdmin)).rejects.toMatchObject({ status: 404 });
    const paid = await payBill(db, TEST_SCHOOL_ID, brBill.id, { amount: 1000, method: "cash" }, branchAdmin);
    expect(paid.receiptNo).toBe("RCP-000001");
    // Branch-scoped generate: only own branch.
    await expect(generateBills(db, TEST_SCHOOL_ID, { month: "2027-01" }, branchAdmin)).resolves.toMatchObject({ created: 1 });
  });

  it("moving a student changes future bills only; old bill keeps its branch", async () => {
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 1000 }, base.principal);
    const st = await createStudent(db, TEST_SCHOOL_ID, { classId: base.classAId, name: "Mover", admissionDate: "2026-01-05" }, base.principal);
    await generateBills(db, TEST_SCHOOL_ID, { month: "2026-12" }, base.principal);
    await moveStudent(db, base.principal, st.id, branch.branchId);
    await generateBills(db, TEST_SCHOOL_ID, { month: "2027-01" }, base.principal);
    const bills = await db.select().from(feeBills).where(eq(feeBills.studentId, st.id));
    const dec = bills.find((b) => b.month === "2026-12")!;
    const jan = bills.find((b) => b.month === "2027-01")!;
    expect(dec.branchId).toBeNull();
    expect(jan.branchId).toBe(branch.branchId);
    // Branch-admin cannot move a student out of their branch.
    await expect(moveStudent(db, branchAdmin, st.id, null)).rejects.toMatchObject({ status: 403 });
  });

  it("moveClass moves its students too", async () => {
    const cls = await createClass(db, TEST_SCHOOL_ID, { name: "Class 8", section: "" }, base.principal);
    const st = await createStudent(db, TEST_SCHOOL_ID, { classId: cls.id, name: "Class Mover", admissionDate: "2026-01-05" }, base.principal);
    await moveClass(db, base.principal, cls.id, branch.branchId);
    const [row] = await db.select().from(students).where(eq(students.id, st.id));
    expect(row.branchId).toBe(branch.branchId);
    await expect(moveClass(db, branchAdmin, cls.id, null)).rejects.toMatchObject({ status: 403 });
  });

  it("branch-scoped createFeeHead without an in-branch class is rejected", async () => {
    await expect(createFeeHead(db, TEST_SCHOOL_ID, { name: "School-wide", amount: 500 }, branchAdmin)).rejects.toMatchObject({ status: 403 });
  });
});

describe("Branches — backup / restore round-trip", () => {
  beforeAll(() => {
    process.env.SESSION_SECRET = "test-branches-secret-32-chars-long!!";
  });

  it("branches + branchIds survive a dump/restore into a fresh DB", async () => {
    const t1 = makeTestDb();
    const base = await seedBase(t1.db);
    const b = await createBranch(t1.db, base.principal, { name: "گلبرگ", city: "لاہور" });
    await createStudent(t1.db, TEST_SCHOOL_ID, { classId: base.classAId, name: "Branch Student", admissionDate: "2026-01-05", branchId: b.branchId }, base.principal);
    const dump = await buildSchoolDump(t1.db, TEST_SCHOOL_ID);
    const t2 = makeTestDb();
    const result = await restoreBackup(t2.db, TEST_SCHOOL_ID, dump.content);
    expect(result.rowsRestored.branches).toBe(1);
    const restored = await t2.db.select().from(branches).where(eq(branches.schoolId, TEST_SCHOOL_ID));
    expect(restored).toHaveLength(1);
    expect(restored[0].name).toBe("گلبرگ");
    expect(restored[0].code).toBe(b.code);
    const [st] = await t2.db.select().from(students).where(eq(students.schoolId, TEST_SCHOOL_ID));
    expect(st.branchId).toBe(b.branchId);
  });

  it("deleteBranch rejects a non-existent branch (404) and a cross-school branch (404)", async () => {
    const t = makeTestDb();
    const base = await seedBase(t.db);
    await expect(deleteBranch(t.db, base.principal, 99999)).rejects.toMatchObject({ status: 404 });
    const { seedSecondSchool } = await import("@/lib/__tests__/test-db");
    const second = await seedSecondSchool(t.db);
    const other = await createBranch(t.db, second.principal, { name: "Other School Branch" });
    await expect(deleteBranch(t.db, base.principal, other.branchId)).rejects.toMatchObject({ status: 404 });
    await expect(() => { throw new BranchError("x", 404); }).toThrow(BranchError);
  });
});

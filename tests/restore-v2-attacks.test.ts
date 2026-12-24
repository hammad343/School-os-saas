import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb, seedBase, seedSecondSchool, TEST_SCHOOL_ID } from "@/lib/__tests__/test-db";
import {
  auditLog,
  classes,
  examSubjects,
  exams,
  feeBills,
  feeCounters,
  marks,
  parentStudents,
  schools,
  students,
  users,
} from "@/db/schema";
import { BACKUP_TABLES, buildSchoolDump, signBackupPayload } from "@/lib/backup";
import { restoreBackup, RestoreError, tableForeignKeys } from "@/lib/restore";
import { createFeeHead, generateBills, payBill } from "@/lib/fees";
import { hashPin } from "@/lib/auth";
import { loginWithPin } from "@/lib/setup";

/**
 * restore-v2-attacks.test.ts — Claude URGENT restore note (23 Dec 2026).
 * One test per attack. Every refusal must leave NOTHING written (the
 * whole dump is pre-validated before the first write); every
 * preservation rule must hold on a restore OVER LIVE data (not just on
 * a fresh DB).
 *
 * NOTE on the harness: pg-mem does not enforce FKs and does not roll a
 * failed transaction back — so the FK / cross-school guards proven here
 * are the SERVICE-LAYER checks in restore.ts, not the database. The
 * same attacks run over HTTP against real Postgres in
 * scripts/smoke-saas.mjs (§9c).
 */
describe("v7 restore hardening: attack tests", () => {
  beforeAll(() => {
    process.env.SESSION_SECRET = "test-backup-signing-secret";
  });

  let db1: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;
  let second: Awaited<ReturnType<typeof seedSecondSchool>>;
  let principalId: number;
  let teacherId: number;
  let studentId: number;
  let student2Id: number;
  let parent2Id: number;
  let auditId: number;
  let dumpText: string;

  beforeEach(async () => {
    const t = makeTestDb();
    db1 = t.db;
    base = await seedBase(db1);
    second = await seedSecondSchool(db1);
    // School 2: a class + a student + a parent (the "other school" for
    // the cross-school attacks).
    const [class2] = await db1
      .insert(classes)
      .values({ schoolId: second.schoolId, name: "Class 1", section: "" })
      .returning({ id: classes.id });
    const [st2] = await db1
      .insert(students)
      .values({ schoolId: second.schoolId, classId: class2.id, name: "Second Kid", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    student2Id = st2.id;
    const [par2] = await db1
      .insert(users)
      .values({ schoolId: second.schoolId, name: "Second Parent", role: "parent", pinHash: await hashPin("2222") })
      .returning({ id: users.id });
    parent2Id = par2.id;
    // School 1: a principal + a teacher with REAL PINs (so a restore
    // that touches their hashes/roles is observable via login).
    const [pr] = await db1
      .insert(users)
      .values({ schoolId: TEST_SCHOOL_ID, name: "Live Principal", role: "principal", pinHash: await hashPin("4321") })
      .returning({ id: users.id });
    principalId = pr.id;
    const [te] = await db1
      .insert(users)
      .values({ schoolId: TEST_SCHOOL_ID, name: "Live Teacher", role: "teacher", pinHash: await hashPin("5555") })
      .returning({ id: users.id });
    teacherId = te.id;
    const [st] = await db1
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Live Kid", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    studentId = st.id;
    // A legit parent link (school 1 parent <-> school 1 student).
    await db1.insert(parentStudents).values({ parentId: base.parent.id, studentId });
    // Fees: October bill partially paid (receipt counter 1, challan
    // counter 1), November bill carries October's remainder (the
    // fee_bills self-reference).
    await createFeeHead(db1, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
    await generateBills(db1, TEST_SCHOOL_ID, { month: "2026-10" }, base.principal);
    const [oct] = await db1.select().from(feeBills).where(eq(feeBills.month, "2026-10"));
    await payBill(db1, TEST_SCHOOL_ID, oct.id, { amount: 1000, method: "cash" }, base.accountant);
    await generateBills(db1, TEST_SCHOOL_ID, { month: "2026-11" }, base.principal);
    // An exam + marks row (the FK attack target).
    const [exam] = await db1
      .insert(exams)
      .values({ schoolId: TEST_SCHOOL_ID, name: "Midterm", classId: base.classAId, date: "2026-11-05" })
      .returning({ id: exams.id });
    const [subject] = await db1
      .insert(examSubjects)
      .values({ schoolId: TEST_SCHOOL_ID, examId: exam.id, name: "Math", totalMarks: 100 })
      .returning({ id: examSubjects.id });
    await db1.insert(marks).values({ schoolId: TEST_SCHOOL_ID, examId: exam.id, subjectId: subject.id, studentId, obtained: 85 });
    // One live audit row (the insert-only target).
    const [ar] = await db1
      .insert(auditLog)
      .values({ schoolId: TEST_SCHOOL_ID, actorName: "Live Principal", actorRole: "principal", action: "fee_payment", detail: "ORIGINAL" })
      .returning({ id: auditLog.id });
    auditId = ar.id;
    const dump = await buildSchoolDump(db1, TEST_SCHOOL_ID);
    dumpText = dump.content;
  });

  async function tableCounts(db: ReturnType<typeof makeTestDb>["db"]): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const def of BACKUP_TABLES) {
      const rows = await db.select().from(def.table as never);
      out[def.name] = (rows as unknown[]).length;
    }
    return out;
  }

  function parsedDump(): Record<string, unknown> & { tables: Record<string, Record<string, unknown>[]> } {
    return JSON.parse(dumpText) as Record<string, unknown> & { tables: Record<string, Record<string, unknown>[]> };
  }

  /**
   * Re-sign a mutated dump: the mutation tests must exercise the
   * cross-school / FK / preservation checks, not the signature check —
   * so a mutated dump is re-signed (a v3 dump with a valid signature
   * for its new contents). The tampered/unsigned tests deliberately do
   * NOT re-sign.
   */
  function resign(d: Record<string, unknown>): string {
    delete d.signature;
    d.signature = signBackupPayload(d);
    return JSON.stringify(d);
  }

  it("item 2: a tampered v3 dump (one value changed, signature kept) is rejected, nothing written", async () => {
    const d = parsedDump();
    d.tables.students[0].name = "Tampered Kid";
    const t2 = makeTestDb();
    await expect(restoreBackup(t2.db, TEST_SCHOOL_ID, JSON.stringify(d))).rejects.toThrow(RestoreError);
    const after = await tableCounts(t2.db);
    expect(after.students).toBe(0);
    expect(after.users).toBe(0);
  });

  it("item 2: an unsigned v3 dump (signature stripped) is rejected", async () => {
    const d = parsedDump();
    delete d.signature;
    const t2 = makeTestDb();
    await expect(restoreBackup(t2.db, TEST_SCHOOL_ID, JSON.stringify(d))).rejects.toThrow(RestoreError);
    expect((await tableCounts(t2.db)).students).toBe(0);
  });

  it("item 2: a legacy v2 dump (version 2, no signature) restores ONLY with the explicit allow-legacy switch (M10)", async () => {
    const d = parsedDump();
    delete d.signature;
    d.version = 2;
    const t2 = makeTestDb();
    // Default: rejected — stripping the signature + version no longer bypasses the check.
    await expect(restoreBackup(t2.db, TEST_SCHOOL_ID, JSON.stringify(d))).rejects.toThrow(RestoreError);
    // Explicit admin switch: restores, flagged legacy.
    const result = await restoreBackup(t2.db, TEST_SCHOOL_ID, JSON.stringify(d), { allowLegacy: true });
    expect(result.legacy).toBe(true);
    const after = await tableCounts(t2.db);
    expect(after.students).toBeGreaterThan(0);
    expect(after.fee_bills).toBe(2);
  });

  it("item 2: a v3 dump with no version field is rejected (not from this app)", async () => {
    const d = parsedDump();
    delete d.version;
    delete d.signature;
    const t2 = makeTestDb();
    await expect(restoreBackup(t2.db, TEST_SCHOOL_ID, JSON.stringify(d))).rejects.toThrow(RestoreError);
  });

  it("item 3: a dumped student id already owned by school 2 rejects the whole dump", async () => {
    const d = parsedDump();
    // The dump's school-1 student takes school 2's student id.
    d.tables.students[0].id = student2Id;
    await expect(restoreBackup(db1, TEST_SCHOOL_ID, resign(d))).rejects.toThrow(RestoreError);
    // School 2's student is untouched.
    const [s2] = await db1.select().from(students).where(eq(students.id, student2Id));
    expect(s2.name).toBe("Second Kid");
    expect(s2.schoolId).toBe(second.schoolId);
  });

  it("item 4: a marks row pointing at school 2's student is rejected", async () => {
    const d = parsedDump();
    d.tables.marks[0].studentId = student2Id;
    await expect(restoreBackup(db1, TEST_SCHOOL_ID, resign(d))).rejects.toThrow(RestoreError);
  });

  it("item 4: a parent_students row linking school 2's parent is rejected", async () => {
    const d = parsedDump();
    d.tables.parent_students[0].parentId = parent2Id;
    await expect(restoreBackup(db1, TEST_SCHOOL_ID, resign(d))).rejects.toThrow(RestoreError);
  });

  it("item 4: a dangling FK (marks -> non-existent student) is rejected", async () => {
    const d = parsedDump();
    d.tables.marks[0].studentId = 99999;
    const t2 = makeTestDb();
    await expect(restoreBackup(t2.db, TEST_SCHOOL_ID, resign(d))).rejects.toThrow(RestoreError);
    expect((await tableCounts(t2.db)).marks).toBe(0);
  });

  it("item 4: a dangling self-reference (carried_into_bill_id -> no bill) is rejected", async () => {
    const d = parsedDump();
    const oct = d.tables.fee_bills.find((b) => b.month === "2026-10");
    oct!.carriedIntoBillId = 99999;
    const t2 = makeTestDb();
    await expect(restoreBackup(t2.db, TEST_SCHOOL_ID, resign(d))).rejects.toThrow(RestoreError);
  });

  it("item 5: schools status / trialEndsAt / code are never overwritten on a live row", async () => {
    // Live school: suspended, custom code, a trial end date.
    await db1
      .update(schools)
      .set({ status: "suspended", code: "LiveCode9999", trialEndsAt: new Date("2026-12-31T00:00:00Z") })
      .where(eq(schools.id, TEST_SCHOOL_ID));
    const d = parsedDump();
    d.tables.schools[0].status = "active";
    d.tables.schools[0].code = "TestCode1234";
    d.tables.schools[0].trialEndsAt = "2027-06-01T00:00:00.000Z";
    const result = await restoreBackup(db1, TEST_SCHOOL_ID, resign(d));
    expect(result.rowsRestored.schools).toBe(1);
    const [live] = await db1.select().from(schools).where(eq(schools.id, TEST_SCHOOL_ID));
    expect(live.status).toBe("suspended");
    expect(live.code).toBe("LiveCode9999");
    expect(live.trialEndsAt?.toISOString().slice(0, 10)).toBe("2026-12-31");
  });

  it("item 5: an existing user's PIN and role survive a restore over live data", async () => {
    const d = parsedDump();
    const teacherRow = d.tables.users.find((u) => u.id === teacherId);
    teacherRow!.role = "principal"; // the attack: promote via dump
    const principalRow = d.tables.users.find((u) => u.id === principalId);
    principalRow!.role = "teacher"; // the attack: demote via dump
    await restoreBackup(db1, TEST_SCHOOL_ID, resign(d));
    const [teacher] = await db1.select().from(users).where(eq(users.id, teacherId));
    expect(teacher.role).toBe("teacher");
    const [principal] = await db1.select().from(users).where(eq(users.id, principalId));
    expect(principal.role).toBe("principal");
    // Both PINs still work — the restore did not touch the hashes.
    expect((await loginWithPin(teacherId, "5555", TEST_SCHOOL_ID)).ok).toBe(true);
    expect((await loginWithPin(principalId, "4321", TEST_SCHOOL_ID)).ok).toBe(true);
  });

  it("item 6: fee_counters keep the higher number (live wins over a stale dump, dump wins over a lower live)", async () => {
    const [liveReceipt] = await db1.select().from(feeCounters).where(eq(feeCounters.kind, "receipt"));
    expect(liveReceipt.lastNumber).toBe(1);
    // Stale dump (receipt 0) must NOT rewind the live counter.
    const stale = parsedDump();
    stale.tables.fee_counters.find((c) => c.kind === "receipt")!.lastNumber = 0;
    await restoreBackup(db1, TEST_SCHOOL_ID, resign(stale));
    const [afterStale] = await db1.select().from(feeCounters).where(eq(feeCounters.kind, "receipt"));
    expect(afterStale.lastNumber).toBe(1);
    // Newer dump (receipt 5) DOES advance it.
    const newer = parsedDump();
    newer.tables.fee_counters.find((c) => c.kind === "receipt")!.lastNumber = 5;
    await restoreBackup(db1, TEST_SCHOOL_ID, resign(newer));
    const [afterNewer] = await db1.select().from(feeCounters).where(eq(feeCounters.kind, "receipt"));
    expect(afterNewer.lastNumber).toBe(5);
  });

  it("item 6: audit_log is insert-only — an existing row is never overwritten, a new row is added", async () => {
    const d = parsedDump();
    const liveRow = d.tables.audit_log.find((a) => a.id === auditId);
    liveRow!.detail = "TAMPERED";
    d.tables.audit_log.push({
      id: 9999,
      schoolId: TEST_SCHOOL_ID,
      actorUserId: null,
      actorName: "Dump",
      actorRole: "principal",
      action: "fee_payment",
      entityType: null,
      entityId: null,
      detail: "NEW ROW FROM DUMP",
      reason: null,
      createdAt: new Date().toISOString(),
    });
    const result = await restoreBackup(db1, TEST_SCHOOL_ID, resign(d));
    expect(result.auditRowsSkipped).toBeGreaterThanOrEqual(1);
    const [live] = await db1.select().from(auditLog).where(eq(auditLog.id, auditId));
    expect(live.detail).toBe("ORIGINAL");
    const [added] = await db1.select().from(auditLog).where(eq(auditLog.id, 9999));
    expect(added.detail).toBe("NEW ROW FROM DUMP");
  });

  it("item 3: a row missing schoolId gets the target school forced on write", async () => {
    const d = parsedDump();
    delete d.tables.students[0].schoolId;
    const t2 = makeTestDb();
    await restoreBackup(t2.db, TEST_SCHOOL_ID, resign(d));
    const rows = await t2.db.select().from(students);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.schoolId === TEST_SCHOOL_ID)).toBe(true);
  });

  it("item 4: the derived FK map covers every backup table (guards future tables)", async () => {
    const tableNames = new Set(BACKUP_TABLES.map((t) => t.name));
    for (const def of BACKUP_TABLES) {
      for (const fk of tableForeignKeys(def.table)) {
        expect(tableNames.has(fk.targetTableName)).toBe(true);
      }
    }
    // The manual self-reference is present (fee_bills has no declared
    // reference for carried_into_bill_id, so it is listed by hand).
    const billFks = tableForeignKeys(feeBills);
    expect(billFks.some((f) => f.columnKey === "studentId" && f.targetTableName === "students")).toBe(true);
  });
});

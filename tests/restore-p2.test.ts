import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb, seedBase, TEST_SCHOOL_ID } from "@/lib/__tests__/test-db";
import {
  attendanceCodes,
  examSubjects,
  exams,
  feeBills,
  feeCounters,
  marks,
  notices,
  staff,
  students,
  users,
} from "@/db/schema";
import { BACKUP_TABLES, buildSchoolDump } from "@/lib/backup";
import { restoreBackup, RestoreError } from "@/lib/restore";
import { createFeeHead, generateBills, payBill } from "@/lib/fees";
import { hashPin } from "@/lib/auth";
import { loginWithPin } from "@/lib/setup";
import { adminResetUserPin } from "@/lib/pins";

/**
 * restore-p2.test.ts — P2 tested restore (Claude fix note §P2).
 * A dump round-trips into a fresh empty DB: every table's count
 * matches, the login works again after a PIN reset (never before —
 * restored users carry an unusable placeholder hash), and the next
 * insert takes a fresh id (sequence reset). A dump from another school,
 * an unknown table, or a bad file is refused with NOTHING written
 * (the whole dump is pre-validated before the first write).
 *
 * NOTE on the harness: pg-mem does not roll a failed transaction back
 * (proven in P1), so the "nothing half-written" guarantee here rests
 * on pre-validation, not on the transaction — the transaction is the
 * same guard on real Postgres.
 */
describe("P2 restore: dump -> fresh DB -> login after PIN reset", () => {
  // Dumps are HMAC-signed (v3) — the signing key comes from
  // SESSION_SECRET, so the tests set a throwaway one.
  beforeAll(() => {
    process.env.SESSION_SECRET = "test-backup-signing-secret";
  });
  let db1: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;
  let principalId: number;
  let studentId: number;
  let dumpText: string;
  let dumpCounts: Record<string, number>;

  beforeEach(async () => {
    const t = makeTestDb();
    db1 = t.db;
    base = await seedBase(db1);
    // A principal with a REAL bcrypt PIN (seedBase users have the
    // dummy "test-hash" — loginWithPin cannot verify against it).
    const [principal] = await db1
      .insert(users)
      .values({ schoolId: TEST_SCHOOL_ID, name: "Restore Principal", role: "principal", pinHash: await hashPin("4321") })
      .returning({ id: users.id });
    principalId = principal.id;
    const [st] = await db1
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Restore Kid", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    studentId = st.id;
    await createFeeHead(db1, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
    await generateBills(db1, TEST_SCHOOL_ID, { month: "2026-10" }, base.principal);
    const [oct] = await db1.select().from(feeBills).where(eq(feeBills.month, "2026-10"));
    await payBill(db1, TEST_SCHOOL_ID, oct.id, { amount: 1000, method: "cash" }, base.accountant);
    // A November bill that carries October's remainder — exercises the
    // fee_bills self-reference (carried_into_bill_id) on restore.
    await generateBills(db1, TEST_SCHOOL_ID, { month: "2026-11" }, base.principal);
    // An attendance code whose used_by_student_ids array is non-empty
    // (array columns must round-trip through the JSON dump).
    await db1.insert(attendanceCodes).values({
      schoolId: TEST_SCHOOL_ID,
      classId: base.classAId,
      date: "2026-11-02",
      code: "123456",
      expiresAt: new Date("2026-11-02T23:59:59Z"),
      usedByStudentIds: [studentId],
    });
    const [exam] = await db1
      .insert(exams)
      .values({ schoolId: TEST_SCHOOL_ID, name: "Midterm", classId: base.classAId, date: "2026-11-05" })
      .returning({ id: exams.id });
    const [subject] = await db1
      .insert(examSubjects)
      .values({ schoolId: TEST_SCHOOL_ID, examId: exam.id, name: "Math", totalMarks: 100 })
      .returning({ id: examSubjects.id });
    await db1.insert(marks).values({ schoolId: TEST_SCHOOL_ID, examId: exam.id, subjectId: subject.id, studentId, obtained: 85 });
    await db1.insert(staff).values({ schoolId: TEST_SCHOOL_ID, name: "Restore Teacher", jobTitle: "Teacher", salary: 26000, phone: "03001112222" });
    await db1.insert(notices).values({ schoolId: TEST_SCHOOL_ID, title: "Restore Notice", text: "Hello", audience: "all", date: "2026-11-01" });
    const dump = await buildSchoolDump(db1, TEST_SCHOOL_ID);
    dumpText = dump.content;
    dumpCounts = dump.tableCounts;
  });

  async function tableCounts(db: ReturnType<typeof makeTestDb>["db"]): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const def of BACKUP_TABLES) {
      const rows = await db.select().from(def.table as never);
      out[def.name] = (rows as unknown[]).length;
    }
    return out;
  }

  it("round trip: every table count matches the dump", async () => {
    const t2 = makeTestDb();
    const db2 = t2.db;
    const result = await restoreBackup(db2, TEST_SCHOOL_ID, dumpText);
    expect(result.rowsRestored).toEqual(dumpCounts);
    const after = await tableCounts(db2);
    expect(after).toEqual(dumpCounts);
    // The carried bill still points at its successor (self-FK order):
    // October was partially paid, so November absorbed its remainder.
    const oct = (await db2.select().from(feeBills).where(eq(feeBills.month, "2026-10")))[0];
    const nov = (await db2.select().from(feeBills).where(eq(feeBills.month, "2026-11")))[0];
    expect(oct.status).toBe("carried");
    expect(oct.carriedIntoBillId).toBe(nov.id);
    expect(nov.totalAmount).toBe(5000); // 3000 + 2000 arrears
    expect(nov.status).toBe("unpaid");
    // The array column round-trips.
    const [code] = await db2.select().from(attendanceCodes);
    expect(code.usedByStudentIds).toEqual([studentId]);
    // The counters come back too — the next receipt continues the series.
    const counters = await db2.select().from(feeCounters);
    expect(counters.some((c) => c.kind === "receipt" && c.lastNumber === 1)).toBe(true);
    expect(counters.some((c) => c.kind === "challan" && c.lastNumber === 2)).toBe(true);
  });

  it("login fails with the old PIN, works after a PIN reset", async () => {
    const t2 = makeTestDb();
    const db2 = t2.db;
    await restoreBackup(db2, TEST_SCHOOL_ID, dumpText);
    // The dump carries no pin_hash: the restored user cannot log in.
    const before = await loginWithPin(principalId, "4321", TEST_SCHOOL_ID);
    expect(before.ok).toBe(false);
    // PIN reset (super-admin path) makes the login work again.
    await adminResetUserPin(db2, TEST_SCHOOL_ID, principalId, "9876");
    const after = await loginWithPin(principalId, "9876", TEST_SCHOOL_ID);
    expect(after.ok).toBe(true);
    expect(after.userId).toBe(principalId);
  });

  it("sequences: pg-mem has none, so resets are reported skipped (fresh-id proof is the real-Postgres smoke)", async () => {
    const t2 = makeTestDb();
    const db2 = t2.db;
    const result = await restoreBackup(db2, TEST_SCHOOL_ID, dumpText);
    // pg-mem holds no sequence relations at all (proven by a standalone
    // probe), so every reset is skipped — and the restore still
    // succeeds. On real Postgres / PGlite the same code resets every
    // sequence; the fresh-id check lives in scripts/smoke-saas.mjs.
    expect(result.sequencesReset).toEqual([]);
    expect(result.sequencesSkipped.length).toBeGreaterThan(0);
    expect(result.sequencesSkipped).toContain("students");
  });

  it("a version-1 dump (no fee_counters / audit_log, no signature) restores fine with the explicit allow-legacy switch (M10)", async () => {
    const v1 = JSON.parse(dumpText) as Record<string, unknown>;
    const tables = v1.tables as Record<string, unknown>;
    delete tables.fee_counters;
    delete tables.audit_log;
    v1.version = 1;
    delete v1.signature; // a genuine v1 dump never had one
    const t2 = makeTestDb();
    const db2 = t2.db;
    // Default: unsigned legacy is rejected.
    await expect(restoreBackup(db2, TEST_SCHOOL_ID, JSON.stringify(v1))).rejects.toThrow(RestoreError);
    const result = await restoreBackup(db2, TEST_SCHOOL_ID, JSON.stringify(v1), { allowLegacy: true });
    expect(result.legacy).toBe(true);
    expect(result.rowsRestored.fee_bills).toBe(dumpCounts.fee_bills);
    expect(result.rowsRestored.fee_counters).toBeUndefined();
    const after = await tableCounts(db2);
    expect(after.students).toBe(dumpCounts.students);
    expect(after.fee_bills).toBe(dumpCounts.fee_bills);
  });

  it("a dump from another school is refused and nothing is written", async () => {
    const other = JSON.parse(dumpText) as Record<string, unknown>;
    other.schoolId = 999;
    const t2 = makeTestDb();
    const db2 = t2.db;
    await expect(restoreBackup(db2, TEST_SCHOOL_ID, JSON.stringify(other))).rejects.toThrow(RestoreError);
    const after = await tableCounts(db2);
    expect(after.users).toBe(0);
    expect(after.students).toBe(0);
  });

  it("unknown table / bad file / wrong app are refused with nothing written", async () => {
    const t2 = makeTestDb();
    const db2 = t2.db;
    const unknown = JSON.parse(dumpText) as Record<string, unknown>;
    (unknown.tables as Record<string, unknown>).bogus_table = [];
    await expect(restoreBackup(db2, TEST_SCHOOL_ID, JSON.stringify(unknown))).rejects.toThrow(RestoreError);
    await expect(restoreBackup(db2, TEST_SCHOOL_ID, "not json at all")).rejects.toThrow(RestoreError);
    const wrongApp = JSON.parse(dumpText) as Record<string, unknown>;
    wrongApp.app = "something-else";
    await expect(restoreBackup(db2, TEST_SCHOOL_ID, JSON.stringify(wrongApp))).rejects.toThrow(RestoreError);
    const after = await tableCounts(db2);
    expect(after.users).toBe(0);
    expect(after.students).toBe(0);
    expect(after.fee_bills).toBe(0);
  });

  it("restoring the same dump twice is an upsert, not a duplicate", async () => {
    const t2 = makeTestDb();
    const db2 = t2.db;
    await restoreBackup(db2, TEST_SCHOOL_ID, dumpText);
    const first = await tableCounts(db2);
    await restoreBackup(db2, TEST_SCHOOL_ID, dumpText);
    const second = await tableCounts(db2);
    expect(second).toEqual(first);
  });
});

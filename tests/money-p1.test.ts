import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb, seedBase, TEST_SCHOOL_ID } from "@/lib/__tests__/test-db";
import { auditLog, feeBills, feePayments, students } from "@/db/schema";
import { createFeeHead, generateBills, listDefaulters, payBill, allocateChallanNo, FeeError } from "@/lib/fees";
import { managementReport } from "@/lib/reports";

/**
 * money-p1.test.ts — P1 money correctness (Claude fix note §P1).
 * Ledger rule: an unpaid remainder rolls into the next bill generated
 * for the student; the old bill becomes `carried` and can no longer be
 * paid. Counters are atomic per school; payBill is one transaction
 * with a conditional atomic update, so concurrent payments cannot
 * overpay. pg-mem does NOT enforce FOR UPDATE (proven by a standalone
 * experiment: two concurrent SELECT ... FOR UPDATE reads both saw 0) —
 * the atomic UPDATE ... WHERE paid + X <= total is what makes the
 * concurrency tests pass here, and the row lock is the same guard on
 * real Postgres (verified by the HTTP smoke against real Postgres).
 */
describe("P1 money: ledger, atomic pay, atomic counters", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;

  beforeEach(async () => {
    const t = makeTestDb();
    db = t.db;
    base = await seedBase(db);
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
  });

  async function mkStudent(name: string) {
    const [st] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name, admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    return st.id;
  }

  async function billFor(studentId: number, month: string) {
    const rows = await db.select().from(feeBills).where(eq(feeBills.month, month));
    return rows.find((r) => r.studentId === studentId) ?? null;
  }

  it("arrears roll across several months and a skipped month", async () => {
    const s1 = await mkStudent("Multi Month Kid");
    const s2 = await mkStudent("Paid Up Kid");
    // October: both billed 3000. s2 pays in full; s1 pays nothing.
    await generateBills(db, TEST_SCHOOL_ID, { month: "2026-10" });
    const oct1 = await billFor(s1, "2026-10");
    const oct2 = await billFor(s2, "2026-10");
    expect(oct1?.totalAmount).toBe(3000);
    await payBill(db, TEST_SCHOOL_ID, oct2!.id, { amount: 3000, method: "cash" });
    // November is SKIPPED entirely (no generation). December carries
    // October's remainder for s1 only.
    const gen = await generateBills(db, TEST_SCHOOL_ID, { month: "2026-12" });
    expect(gen.created).toBe(2);
    expect(gen.carriedBills).toBe(1);
    expect(gen.carriedTotal).toBe(3000);
    const dec1 = await billFor(s1, "2026-12");
    const dec2 = await billFor(s2, "2026-12");
    expect(dec1?.totalAmount).toBe(6000); // 3000 new + 3000 arrears
    expect(dec1?.arrearsCarried).toBe(3000);
    expect(dec2?.totalAmount).toBe(3000); // nothing carried
    expect(dec2?.arrearsCarried).toBe(0);
    // October's bill for s1 is carried; s2's stays paid.
    const [oct1After] = await db.select().from(feeBills).where(eq(feeBills.id, oct1!.id));
    expect(oct1After.status).toBe("carried");
    expect(oct1After.carriedIntoBillId).toBe(dec1!.id);
    const [oct2After] = await db.select().from(feeBills).where(eq(feeBills.id, oct2!.id));
    expect(oct2After.status).toBe("paid");
    expect(oct2After.carriedIntoBillId).toBeNull();
  });

  it("partial payments carry only the remainder, never the full bill", async () => {
    const s1 = await mkStudent("Partial Kid");
    await generateBills(db, TEST_SCHOOL_ID, { month: "2026-10" });
    const oct = await billFor(s1, "2026-10");
    await payBill(db, TEST_SCHOOL_ID, oct!.id, { amount: 1200, method: "cash" });
    await payBill(db, TEST_SCHOOL_ID, oct!.id, { amount: 800, method: "cash" });
    // 2000 paid of 3000 — the carry is the 1000 still due, not 3000.
    const gen = await generateBills(db, TEST_SCHOOL_ID, { month: "2026-11" });
    expect(gen.carriedTotal).toBe(1000);
    const nov = await billFor(s1, "2026-11");
    expect(nov?.totalAmount).toBe(4000);
    expect(nov?.arrearsCarried).toBe(1000);
    // Paying November in full settles everything, including October.
    const full = await payBill(db, TEST_SCHOOL_ID, nov!.id, { amount: 4000, method: "cash" });
    expect(full.status).toBe("paid");
    await expect(
      payBill(db, TEST_SCHOOL_ID, oct!.id, { amount: 1, method: "cash" }),
    ).rejects.toThrow(FeeError);
  });

  it("generateBills is idempotent for the same month", async () => {
    await mkStudent("Idempotent Kid");
    const first = await generateBills(db, TEST_SCHOOL_ID, { month: "2026-12" });
    expect(first.created).toBe(1);
    const second = await generateBills(db, TEST_SCHOOL_ID, { month: "2026-12" });
    expect(second.created).toBe(0);
    expect(second.skipped).toBe(1);
    expect(second.carriedBills).toBe(0);
  });

  it("two concurrent full payments: exactly one succeeds, no overpay", async () => {
    const s1 = await mkStudent("Race Kid");
    await generateBills(db, TEST_SCHOOL_ID, { month: "2026-12" });
    const bill = await billFor(s1, "2026-12");
    const results = await Promise.allSettled([
      payBill(db, TEST_SCHOOL_ID, bill!.id, { amount: 3000, method: "cash" }),
      payBill(db, TEST_SCHOOL_ID, bill!.id, { amount: 3000, method: "cash" }),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter((r) => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect((failed[0] as PromiseRejectedResult).reason).toBeInstanceOf(FeeError);
    const [after] = await db.select().from(feeBills).where(eq(feeBills.id, bill!.id));
    expect(after.amountPaid).toBe(3000); // not 6000
    expect(after.status).toBe("paid");
    // NOTE: pg-mem does NOT roll a failed transaction back through this
    // harness (proven by a standalone probe: even a single throwing
    // transaction leaves its insert behind), so the loser's payment row
    // persists HERE even though its transaction threw. On real Postgres
    // the rollback undoes it — the strict check (exactly 1 payment row)
    // lives in the real-Postgres smoke (scripts/smoke-saas.mjs).
    const payments = await db.select().from(feePayments).where(eq(feePayments.billId, bill!.id));
    expect(payments.length).toBeGreaterThanOrEqual(1);
    // Both rows (if the loser left one behind — see the note above)
    // carry distinct receipt numbers: the counter never hands out a
    // duplicate, even to a transaction that later fails.
    expect(new Set(payments.map((p) => p.receiptNo)).size).toBe(payments.length);
    for (const p of payments) expect(p.receiptNo).toMatch(/^RCP-\d{6}$/);
  });

  it("concurrent payments on different bills get distinct receipts", async () => {
    const s1 = await mkStudent("Race A");
    const s2 = await mkStudent("Race B");
    await generateBills(db, TEST_SCHOOL_ID, { month: "2026-12" });
    const b1 = await billFor(s1, "2026-12");
    const b2 = await billFor(s2, "2026-12");
    const [p1, p2] = await Promise.all([
      payBill(db, TEST_SCHOOL_ID, b1!.id, { amount: 1000, method: "cash" }),
      payBill(db, TEST_SCHOOL_ID, b2!.id, { amount: 1000, method: "cash" }),
    ]);
    expect(new Set([p1.receiptNo, p2.receiptNo]).size).toBe(2);
    expect([p1.receiptNo, p2.receiptNo].sort()).toEqual(["RCP-000001", "RCP-000002"]);
    expect(b1!.challanNo).not.toBe(b2!.challanNo);
  });

  it("counter seeds from the highest legacy number, never reuses one", async () => {
    // A bill issued by the old code with a high number.
    const s1 = await mkStudent("Legacy Kid");
    await db.insert(feeBills).values({
      schoolId: TEST_SCHOOL_ID,
      studentId: s1,
      month: "2026-10",
      totalAmount: 3000,
      status: "paid",
      amountPaid: 3000,
      challanNo: "CH-000005",
    });
    const next = await db.transaction(async (tx) => allocateChallanNo(tx, TEST_SCHOOL_ID));
    expect(next).toBe("CH-000006");
    const again = await db.transaction(async (tx) => allocateChallanNo(tx, TEST_SCHOOL_ID));
    expect(again).toBe("CH-000007");
  });

  it("defaulters + report exclude carried bills (no double count)", async () => {
    const s1 = await mkStudent("Defaulter Kid");
    await generateBills(db, TEST_SCHOOL_ID, { month: "2026-11" });
    const nov = await billFor(s1, "2026-11");
    await payBill(db, TEST_SCHOOL_ID, nov!.id, { amount: 1000, method: "cash" });
    await generateBills(db, TEST_SCHOOL_ID, { month: "2026-12" });
    // November's bill is carried — it is no longer a defaulter.
    expect(await listDefaulters(db, TEST_SCHOOL_ID, "2026-11")).toHaveLength(0);
    const decDefaulters = await listDefaulters(db, TEST_SCHOOL_ID, "2026-12");
    expect(decDefaulters).toHaveLength(1);
    expect(decDefaulters[0].remaining).toBe(5000); // 3000 + 2000 arrears
    // November's report: collected 1000 (cash did arrive), outstanding 0
    // (the 2000 remainder now lives in December's bill).
    const novReport = await managementReport(db, TEST_SCHOOL_ID, "2026-11");
    expect(novReport.fees.collected).toBe(1000);
    expect(novReport.fees.outstanding).toBe(0);
    expect(novReport.fees.billed).toBe(0);
    const decReport = await managementReport(db, TEST_SCHOOL_ID, "2026-12");
    expect(decReport.fees.billed).toBe(5000);
    expect(decReport.fees.outstanding).toBe(5000);
  });

  it("payBill writes an audit row in the same transaction", async () => {
    const s1 = await mkStudent("Audit Kid");
    await generateBills(db, TEST_SCHOOL_ID, { month: "2026-12" });
    const bill = await billFor(s1, "2026-12");
    const res = await payBill(db, TEST_SCHOOL_ID, bill!.id, { amount: 1500, method: "jazzcash" }, base.accountant);
    const rows = await db.select().from(auditLog).where(eq(auditLog.schoolId, TEST_SCHOOL_ID));
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe("fee_payment");
    expect(rows[0].actorName).toBe("Accountant Test");
    expect(rows[0].actorRole).toBe("accountant");
    expect(rows[0].entityId).toBe(res.paymentId);
    expect(rows[0].detail).toContain(res.receiptNo);
  });

  it("a failed payment leaves no payment row and no audit row", async () => {
    const s1 = await mkStudent("Failed Kid");
    await generateBills(db, TEST_SCHOOL_ID, { month: "2026-12" });
    const bill = await billFor(s1, "2026-12");
    await expect(
      payBill(db, TEST_SCHOOL_ID, bill!.id, { amount: 99999, method: "cash" }, base.accountant),
    ).rejects.toThrow(FeeError);
    const payments = await db.select().from(feePayments).where(eq(feePayments.billId, bill!.id));
    expect(payments).toHaveLength(0);
    const audits = await db.select().from(auditLog).where(eq(auditLog.schoolId, TEST_SCHOOL_ID));
    expect(audits).toHaveLength(0);
    const [after] = await db.select().from(feeBills).where(eq(feeBills.id, bill!.id));
    expect(after.amountPaid).toBe(0);
    expect(after.status).toBe("unpaid");
  });
});

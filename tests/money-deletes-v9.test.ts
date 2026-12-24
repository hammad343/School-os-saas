import { beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { makeTestDb, seedBase, TEST_SCHOOL_ID } from "@/lib/__tests__/test-db";
import { attendance, auditLog, advances, classes, exams, feeBills, feeHeads, feePayments, hostelBeds, hostelAllotments, payroll, students } from "@/db/schema";
import { parseRsAmount, parseRsAmountOrZero } from "@/lib/money";
import {
  createFeeHead,
  generateBills,
  listDefaulters,
  payBill,
  reversePayment,
  setFeeHeadActive,
  updateFeeHead,
  voidBill,
  voidBillRun,
  FeeError,
} from "@/lib/fees";
import { createStaff, deleteStaff, giveAdvance, requestLeave, runPayroll, PayrollError } from "@/lib/payroll";
import { archiveClass, createStudent, deleteClass, deleteStudent, validatePhotoData, StudentError } from "@/lib/students";
import { allotStudent, createBed, createRoom } from "@/lib/hostel";
import { currentMonthInTimezone } from "@/lib/dates";

/**
 * money-deletes-v9.test.ts — School v8 review fixes, Worker B
 * (money + deletes): C2 is a page/PayForm change (verified by reading
 * the page, no HTTP harness here); everything below is lib-level.
 *
 * NOTE on pg-mem: it does NOT enforce foreign keys or FOR UPDATE, so
 * the RESTRICT FKs and the row locks are proved by the real-Postgres
 * smoke, not here. What IS proved here: the service layer refuses the
 * bad operation, the money moves exactly once, and the audit row lands
 * in the same transaction.
 */

function shiftMonth(base: string, n: number): string {
  const [y, m] = base.split("-").map(Number);
  const idx = y * 12 + (m - 1) + n;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

describe("v9 money + deletes", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;
  let cur: string;

  beforeEach(async () => {
    const t = makeTestDb();
    db = t.db;
    base = await seedBase(db);
    cur = currentMonthInTimezone("Asia/Karachi");
  });

  async function mkStudent(name: string, classId = base.classAId) {
    const [st] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId, name, admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    return st.id;
  }

  async function billFor(studentId: number, month: string) {
    const rows = await db.select().from(feeBills).where(eq(feeBills.month, month));
    // Prefer the live bill — after a void + regenerate, a voided row
    // shares the same (student, month).
    return rows.find((r) => r.studentId === studentId && !r.voidedAt) ?? rows.find((r) => r.studentId === studentId) ?? null;
  }

  async function recoveredOf(staffId: number) {
    const rows = await db.select().from(advances).where(eq(advances.staffId, staffId));
    return rows.reduce((s, a) => s + a.recovered, 0);
  }

  // LOW: money.ts — 0.5 floors to a Rs 0 receipt.
  it("parseRsAmount rejects fractional rupees", () => {
    expect(parseRsAmount(0.5)).toBeNull();
    expect(parseRsAmount(100.5)).toBeNull();
    expect(parseRsAmount(-5)).toBeNull();
    expect(parseRsAmount(0)).toBeNull();
    expect(parseRsAmount(1)).toBe(1);
    expect(parseRsAmount(5000)).toBe(5000);
    expect(parseRsAmount("5,000")).toBe(5000);
    expect(parseRsAmount("0.5")).toBeNull();
    expect(parseRsAmountOrZero(0)).toBe(0);
    expect(parseRsAmountOrZero(0.5)).toBeNull();
  });

  // H5: mistyped bill month.
  it("generateBills rejects month 13 and months far from the current month", async () => {
    await expect(generateBills(db, TEST_SCHOOL_ID, { month: "2026-13" })).rejects.toThrow(FeeError);
    await expect(generateBills(db, TEST_SCHOOL_ID, { month: shiftMonth(cur, 7) })).rejects.toThrow(FeeError);
    await expect(generateBills(db, TEST_SCHOOL_ID, { month: shiftMonth(cur, -4) })).rejects.toThrow(FeeError);
    await expect(generateBills(db, TEST_SCHOOL_ID, { month: "not-a-month" })).rejects.toThrow(FeeError);
  });

  it("generateBills accepts the current month, six ahead and three back", async () => {
    for (const m of [shiftMonth(cur, -3), shiftMonth(cur, 0), shiftMonth(cur, 1), shiftMonth(cur, 2), shiftMonth(cur, 3), shiftMonth(cur, 6)]) {
      const res = await generateBills(db, TEST_SCHOOL_ID, { month: m });
      expect(res.created).toBe(0); // no students yet — the month itself is accepted
    }
  });

  // H5 + H6: void a whole bill run, restore the carried bills, regenerate.
  it("voidBillRun voids the run, restores carried bills, and the month regenerates", async () => {
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
    const s1 = await mkStudent("Void Run Kid");
    await generateBills(db, TEST_SCHOOL_ID, { month: cur });
    const first = await billFor(s1, cur);
    expect(first?.totalAmount).toBe(3000);
    await generateBills(db, TEST_SCHOOL_ID, { month: shiftMonth(cur, 1) });
    const next = await billFor(s1, shiftMonth(cur, 1));
    expect(next?.totalAmount).toBe(6000); // 3000 new + 3000 arrears
    expect(next?.arrearsCarried).toBe(3000);
    const [carried] = await db.select().from(feeBills).where(eq(feeBills.id, first!.id));
    expect(carried.status).toBe("carried");

    const res = await voidBillRun(db, TEST_SCHOOL_ID, shiftMonth(cur, 1), "galat mahina likha gaya", base.principal);
    expect(res).toEqual({ month: shiftMonth(cur, 1), voided: 1, restoredBills: 1 });
    const [voided] = await db.select().from(feeBills).where(eq(feeBills.id, next!.id));
    expect(voided.voidedAt).not.toBeNull();
    const [restored] = await db.select().from(feeBills).where(eq(feeBills.id, first!.id));
    expect(restored.status).toBe("unpaid");
    expect(restored.carriedIntoBillId).toBeNull();
    expect(await listDefaulters(db, TEST_SCHOOL_ID, shiftMonth(cur, 1))).toHaveLength(0);

    const regen = await generateBills(db, TEST_SCHOOL_ID, { month: shiftMonth(cur, 1) });
    expect(regen.created).toBe(1);
    const again = await billFor(s1, shiftMonth(cur, 1));
    expect(again?.id).not.toBe(next!.id);
    expect(again?.totalAmount).toBe(6000);
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, "bill_run_voided"));
    expect(audits).toHaveLength(1);
    expect(audits[0].reason).toBe("galat mahina likha gaya");
  });

  it("voidBillRun refuses a run already carried into a later month, or already paid", async () => {
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
    const s1 = await mkStudent("Carried Kid");
    // Chain inside the allowed month window: cur-2 -> cur-1 -> cur.
    await generateBills(db, TEST_SCHOOL_ID, { month: shiftMonth(cur, -2) });
    await generateBills(db, TEST_SCHOOL_ID, { month: shiftMonth(cur, -1) });
    await generateBills(db, TEST_SCHOOL_ID, { month: cur });
    await expect(
      voidBillRun(db, TEST_SCHOOL_ID, shiftMonth(cur, -1), "try", base.principal),
    ).rejects.toThrow(FeeError);
    // A paid bill blocks its own month's run void.
    const s2 = await mkStudent("Paid Kid");
    await generateBills(db, TEST_SCHOOL_ID, { month: shiftMonth(cur, 1) });
    const bill = await billFor(s2, shiftMonth(cur, 1));
    await payBill(db, TEST_SCHOOL_ID, bill!.id, { amount: 3000, method: "cash" });
    await expect(
      voidBillRun(db, TEST_SCHOOL_ID, shiftMonth(cur, 1), "try", base.principal),
    ).rejects.toThrow(FeeError);
  });

  // H6: void a single bill.
  it("voidBill marks the bill voided; it can no longer be paid or voided again", async () => {
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
    const s1 = await mkStudent("Void Kid");
    await generateBills(db, TEST_SCHOOL_ID, { month: cur });
    const bill = await billFor(s1, cur);
    const res = await voidBill(db, TEST_SCHOOL_ID, bill!.id, "ghalat bill", base.principal);
    expect(res).toEqual({ billId: bill!.id, restoredBills: 0 });
    const [after] = await db.select().from(feeBills).where(eq(feeBills.id, bill!.id));
    expect(after.voidedAt).not.toBeNull();
    expect(after.voidReason).toBe("ghalat bill");
    await expect(payBill(db, TEST_SCHOOL_ID, bill!.id, { amount: 100, method: "cash" })).rejects.toThrow(FeeError);
    await expect(voidBill(db, TEST_SCHOOL_ID, bill!.id, "again", base.principal)).rejects.toThrow(FeeError);
    await expect(voidBill(db, TEST_SCHOOL_ID, bill!.id, "", base.principal)).rejects.toThrow(FeeError);
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, "bill_voided"));
    expect(audits).toHaveLength(1);
  });

  it("voidBill refuses a carried bill and a paid bill", async () => {
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
    const s1 = await mkStudent("Carried Bill Kid");
    const s2 = await mkStudent("Paid Bill Kid");
    await generateBills(db, TEST_SCHOOL_ID, { month: cur });
    await generateBills(db, TEST_SCHOOL_ID, { month: shiftMonth(cur, 1) });
    const oldBill = await billFor(s1, cur);
    await expect(voidBill(db, TEST_SCHOOL_ID, oldBill!.id, "try", base.principal)).rejects.toThrow(FeeError);
    const paidBill = await billFor(s2, shiftMonth(cur, 1));
    await payBill(db, TEST_SCHOOL_ID, paidBill!.id, { amount: paidBill!.totalAmount, method: "cash" });
    await expect(voidBill(db, TEST_SCHOOL_ID, paidBill!.id, "try", base.principal)).rejects.toThrow(FeeError);
  });

  // H6: payment reversal.
  it("reversePayment drops amountPaid, restores status, and cannot run twice", async () => {
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
    const s1 = await mkStudent("Reverse Kid");
    await generateBills(db, TEST_SCHOOL_ID, { month: cur });
    const bill = await billFor(s1, cur);
    const paid = await payBill(db, TEST_SCHOOL_ID, bill!.id, { amount: 1000, method: "jazzcash" }, base.accountant);
    const res = await reversePayment(db, TEST_SCHOOL_ID, paid.paymentId, "ghalat entry", base.accountant);
    expect(res.amountPaid).toBe(0);
    expect(res.status).toBe("unpaid");
    const [afterBill] = await db.select().from(feeBills).where(eq(feeBills.id, bill!.id));
    expect(afterBill.amountPaid).toBe(0);
    expect(afterBill.status).toBe("unpaid");
    const [payment] = await db.select().from(feePayments).where(eq(feePayments.id, paid.paymentId));
    expect(payment.reversedAt).not.toBeNull();
    expect(payment.reversalReason).toBe("ghalat entry");
    await expect(
      reversePayment(db, TEST_SCHOOL_ID, paid.paymentId, "again", base.accountant),
    ).rejects.toThrow(FeeError);
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, "payment_reversed"));
    expect(audits).toHaveLength(1);
  });

  it("reversePayment refuses a payment on a bill already carried into a later bill", async () => {
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
    const s1 = await mkStudent("Carried Pay Kid");
    await generateBills(db, TEST_SCHOOL_ID, { month: cur });
    const bill = await billFor(s1, cur);
    const paid = await payBill(db, TEST_SCHOOL_ID, bill!.id, { amount: 1000, method: "cash" });
    await generateBills(db, TEST_SCHOOL_ID, { month: shiftMonth(cur, 1) });
    await expect(
      reversePayment(db, TEST_SCHOOL_ID, paid.paymentId, "try", base.accountant),
    ).rejects.toThrow(FeeError);
  });

  // LOW: idempotent pay + duplicate txnId.
  it("payBill with the same idempotency key charges once and returns the original receipt", async () => {
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
    const s1 = await mkStudent("Idempotent Kid");
    await generateBills(db, TEST_SCHOOL_ID, { month: cur });
    const bill = await billFor(s1, cur);
    const first = await payBill(db, TEST_SCHOOL_ID, bill!.id, { amount: 1000, method: "cash", idempotencyKey: "key-1" });
    const second = await payBill(db, TEST_SCHOOL_ID, bill!.id, { amount: 1000, method: "cash", idempotencyKey: "key-1" });
    expect(second.paymentId).toBe(first.paymentId);
    expect(second.receiptNo).toBe(first.receiptNo);
    expect((second as { duplicate?: boolean }).duplicate).toBe(true);
    const rows = await db.select().from(feePayments).where(eq(feePayments.billId, bill!.id));
    expect(rows).toHaveLength(1);
    const [after] = await db.select().from(feeBills).where(eq(feeBills.id, bill!.id));
    expect(after.amountPaid).toBe(1000); // not 2000
  });

  it("payBill rejects a duplicate txnId for the same method, allows it for another method", async () => {
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
    const s1 = await mkStudent("Txn Kid A");
    const s2 = await mkStudent("Txn Kid B");
    await generateBills(db, TEST_SCHOOL_ID, { month: cur });
    const b1 = await billFor(s1, cur);
    const b2 = await billFor(s2, cur);
    await payBill(db, TEST_SCHOOL_ID, b1!.id, { amount: 1000, method: "jazzcash", txnId: "TX-99" });
    await expect(
      payBill(db, TEST_SCHOOL_ID, b2!.id, { amount: 1000, method: "jazzcash", txnId: "TX-99" }),
    ).rejects.toThrow(FeeError);
    // Same txn id on another method is a different gateway reference.
    const ok = await payBill(db, TEST_SCHOOL_ID, b2!.id, { amount: 1000, method: "easypaisa", txnId: "TX-99" });
    expect(ok.receiptNo).toMatch(/^RCP-\d{6}$/);
  });

  // H6: fee head edit / deactivate.
  it("a deactivated head is skipped at generation; an edited head bills the new amount", async () => {
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
    const extra = await createFeeHead(db, TEST_SCHOOL_ID, { name: "Extra", amount: 500 });
    const s1 = await mkStudent("Head Kid");
    const off = await setFeeHeadActive(db, TEST_SCHOOL_ID, extra.id, false, base.principal);
    expect(off.updated).toBe(true);
    await generateBills(db, TEST_SCHOOL_ID, { month: cur });
    const bill = await billFor(s1, cur);
    expect(bill?.totalAmount).toBe(3000); // not 3500
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, "fee_head_deactivated"));
    expect(audits).toHaveLength(1);
    // Edit the live head; the NEXT month uses the new amount, the old bill keeps 3000.
    await updateFeeHead(db, TEST_SCHOOL_ID, extra.id, { amount: 700 });
    await setFeeHeadActive(db, TEST_SCHOOL_ID, extra.id, true, base.principal);
    await generateBills(db, TEST_SCHOOL_ID, { month: shiftMonth(cur, 1) });
    const next = await billFor(s1, shiftMonth(cur, 1));
    expect(next?.totalAmount).toBe(6700); // 3700 new heads + 3000 unpaid arrears carried
    expect(next?.arrearsCarried).toBe(3000);
    const [old] = await db.select().from(feeBills).where(eq(feeBills.id, bill!.id));
    expect(old.totalAmount).toBe(3000);
  });

  // C6: payroll re-runs.
  it("payroll re-run reverses the earlier advance recovery, then applies the new one", async () => {
    const member = await createStaff(db, TEST_SCHOOL_ID, { name: "Teacher A", salary: 30000 }, base.principal);
    await giveAdvance(db, TEST_SCHOOL_ID, { staffId: member.id, amount: 5000, date: "2026-12-01" }, base.principal);
    const first = await runPayroll(db, TEST_SCHOOL_ID, { staffId: member.id, month: cur, advanceDeduction: 5000 }, base.principal);
    expect(first.netPay).toBe(25000);
    expect(first.updated).toBe(false);
    expect(await recoveredOf(member.id)).toBe(5000);
    // Re-run with 0: full salary AND the advance is un-marked.
    const second = await runPayroll(db, TEST_SCHOOL_ID, { staffId: member.id, month: cur, advanceDeduction: 0 }, base.principal);
    expect(second.netPay).toBe(30000);
    expect(second.updated).toBe(true);
    expect(await recoveredOf(member.id)).toBe(0);
    // Re-run with a smaller deduction: only that much is recovered.
    const third = await runPayroll(db, TEST_SCHOOL_ID, { staffId: member.id, month: cur, advanceDeduction: 3000 }, base.principal);
    expect(third.netPay).toBe(27000);
    expect(await recoveredOf(member.id)).toBe(3000);
    // Same deduction again: reversal + re-apply, still 3000 recovered.
    const fourth = await runPayroll(db, TEST_SCHOOL_ID, { staffId: member.id, month: cur, advanceDeduction: 3000 }, base.principal);
    expect(fourth.netPay).toBe(27000);
    expect(await recoveredOf(member.id)).toBe(3000);
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, "payroll_run"));
    expect(audits).toHaveLength(4);
  });

  it("payroll rejects a deduction larger than owed, larger than salary, or negative", async () => {
    const member = await createStaff(db, TEST_SCHOOL_ID, { name: "Teacher B", salary: 30000 }, base.principal);
    await giveAdvance(db, TEST_SCHOOL_ID, { staffId: member.id, amount: 5000, date: "2026-12-01" }, base.principal);
    // C6 reproduced case: deducting 20,000 when only 5,000 is owed.
    await expect(
      runPayroll(db, TEST_SCHOOL_ID, { staffId: member.id, month: cur, advanceDeduction: 20000 }, base.principal),
    ).rejects.toThrow(PayrollError);
    await expect(
      runPayroll(db, TEST_SCHOOL_ID, { staffId: member.id, month: cur, advanceDeduction: 5001 }, base.principal),
    ).rejects.toThrow(PayrollError);
    await expect(
      runPayroll(db, TEST_SCHOOL_ID, { staffId: member.id, month: cur, absentDeduction: 26000, advanceDeduction: 5000 }, base.principal),
    ).rejects.toThrow(PayrollError);
    await expect(
      runPayroll(db, TEST_SCHOOL_ID, { staffId: member.id, month: cur, advanceDeduction: -100 }, base.principal),
    ).rejects.toThrow(PayrollError);
    await expect(
      runPayroll(db, TEST_SCHOOL_ID, { staffId: member.id, month: cur, advanceDeduction: 100.5 }, base.principal),
    ).rejects.toThrow(PayrollError);
    // Nothing was written by the rejected runs.
    expect(await db.select().from(payroll).where(eq(payroll.staffId, member.id))).toHaveLength(0);
    expect(await recoveredOf(member.id)).toBe(0);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, "payroll_run"))).toHaveLength(0);
  });

  it("payroll re-run self-heals a legacy v8 row that deducted salary without marking recovery", async () => {
    const member = await createStaff(db, TEST_SCHOOL_ID, { name: "Teacher C", salary: 30000 }, base.principal);
    await giveAdvance(db, TEST_SCHOOL_ID, { staffId: member.id, amount: 5000, date: "2026-12-01" }, base.principal);
    // The v8 bug, written by hand: payroll says 5,000 deducted, the advance says 0 recovered.
    await db.insert(payroll).values({
      schoolId: TEST_SCHOOL_ID,
      staffId: member.id,
      month: cur,
      baseSalary: 30000,
      absentDeduction: 0,
      advanceDeduction: 5000,
      netPay: 25000,
    });
    const res = await runPayroll(db, TEST_SCHOOL_ID, { staffId: member.id, month: cur, advanceDeduction: 0 }, base.principal);
    expect(res.netPay).toBe(30000);
    expect(await recoveredOf(member.id)).toBe(0);
    // And the advance is deductible again afterwards.
    const again = await runPayroll(db, TEST_SCHOOL_ID, { staffId: member.id, month: cur, advanceDeduction: 5000 }, base.principal);
    expect(again.netPay).toBe(25000);
    expect(await recoveredOf(member.id)).toBe(5000);
  });

  // C4 + M5: student delete.
  it("deleteStudent refuses a student with fee history; the bills survive", async () => {
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
    const s1 = await mkStudent("History Kid");
    await generateBills(db, TEST_SCHOOL_ID, { month: cur });
    const bill = await billFor(s1, cur);
    await payBill(db, TEST_SCHOOL_ID, bill!.id, { amount: 1000, method: "cash" });
    await expect(deleteStudent(db, TEST_SCHOOL_ID, s1, base.principal)).rejects.toThrow(StudentError);
    expect(await db.select().from(feeBills).where(eq(feeBills.studentId, s1))).toHaveLength(1);
    expect(await db.select().from(feePayments).where(eq(feePayments.billId, bill!.id))).toHaveLength(1);
  });

  it("deleteStudent removes a student with no history, audited", async () => {
    const s1 = await mkStudent("Clean Kid");
    const res = await deleteStudent(db, TEST_SCHOOL_ID, s1, base.principal);
    expect(res).toEqual({ studentId: s1, bedsVacated: 0 });
    expect(await db.select().from(students).where(eq(students.id, s1))).toHaveLength(0);
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, "student_deleted"));
    expect(audits).toHaveLength(1);
  });

  it("deleteStudent vacates the bed in the same transaction (M5)", async () => {
    const s1 = await mkStudent("Boarder Kid");
    const room = await createRoom(db, TEST_SCHOOL_ID, { name: "Room A", monthlyFee: 2000 }, base.principal);
    const bed = await createBed(db, TEST_SCHOOL_ID, room.id, "B1");
    await allotStudent(db, TEST_SCHOOL_ID, { studentId: s1, bedId: bed.id }, base.principal);
    const [bedBefore] = await db.select().from(hostelBeds).where(eq(hostelBeds.id, bed.id));
    expect(bedBefore.status).toBe("occupied");
    const res = await deleteStudent(db, TEST_SCHOOL_ID, s1, base.principal);
    expect(res.bedsVacated).toBe(1);
    const [bedAfter] = await db.select().from(hostelBeds).where(eq(hostelBeds.id, bed.id));
    expect(bedAfter.status).toBe("free");
    const [allot] = await db.select().from(hostelAllotments).where(eq(hostelAllotments.studentId, s1));
    expect(allot.status).toBe("vacated");
    expect(allot.toDate).not.toBeNull();
  });

  // C4: staff delete.
  it("deleteStaff refuses staff with advances, payroll or leave; deletes a clean record", async () => {
    const withAdvance = await createStaff(db, TEST_SCHOOL_ID, { name: "Adv Staff", salary: 20000 }, base.principal);
    await giveAdvance(db, TEST_SCHOOL_ID, { staffId: withAdvance.id, amount: 1000, date: "2026-12-01" }, base.principal);
    await expect(deleteStaff(db, TEST_SCHOOL_ID, withAdvance.id, base.principal)).rejects.toThrow(PayrollError);

    const withPayroll = await createStaff(db, TEST_SCHOOL_ID, { name: "Pay Staff", salary: 20000 }, base.principal);
    await runPayroll(db, TEST_SCHOOL_ID, { staffId: withPayroll.id, month: cur }, base.principal);
    await expect(deleteStaff(db, TEST_SCHOOL_ID, withPayroll.id, base.principal)).rejects.toThrow(PayrollError);

    const withLeave = await createStaff(db, TEST_SCHOOL_ID, { name: "Leave Staff", salary: 20000 }, base.principal);
    await requestLeave(db, TEST_SCHOOL_ID, { staffId: withLeave.id, type: "sick", fromDate: "2026-12-10", toDate: "2026-12-11" }, base.principal);
    await expect(deleteStaff(db, TEST_SCHOOL_ID, withLeave.id, base.principal)).rejects.toThrow(PayrollError);

    const clean = await createStaff(db, TEST_SCHOOL_ID, { name: "Clean Staff", salary: 20000 }, base.principal);
    const res = await deleteStaff(db, TEST_SCHOOL_ID, clean.id, base.principal);
    expect(res).toEqual({ staffId: clean.id });
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, "staff_deleted"));
    expect(audits).toHaveLength(1);
  });

  // C5: class delete.
  it("deleteClass is blocked by fee heads, attendance and exams; an empty class deletes", async () => {
    const s1 = await mkStudent("Class Kid");
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Class Fee", amount: 9000, classId: base.classAId });
    await expect(deleteClass(db, TEST_SCHOOL_ID, base.classAId, base.principal)).rejects.toThrow(StudentError);
    // Remove the head's class link by deactivating is not enough — the
    // head still refers to the class. Delete the head row directly here
    // (test-only) to reach the next guard.
    await db.delete(feeHeads).where(eq(feeHeads.classId, base.classAId));
    await db.insert(attendance).values({
      schoolId: TEST_SCHOOL_ID,
      studentId: s1,
      classId: base.classAId,
      date: "2026-12-01",
      status: "present",
    });
    await expect(deleteClass(db, TEST_SCHOOL_ID, base.classAId, base.principal)).rejects.toThrow(StudentError);
    await db.delete(attendance).where(eq(attendance.classId, base.classAId));
    await db.insert(exams).values({ schoolId: TEST_SCHOOL_ID, name: "Midterm", classId: base.classAId, date: "2026-12-05" });
    await expect(deleteClass(db, TEST_SCHOOL_ID, base.classAId, base.principal)).rejects.toThrow(StudentError);
    await db.delete(exams).where(eq(exams.classId, base.classAId));
    // The class still has a student — move them out first.
    await expect(deleteClass(db, TEST_SCHOOL_ID, base.classAId, base.principal)).rejects.toThrow(StudentError);
    // A genuinely empty class with no references deletes.
    await deleteClass(db, TEST_SCHOOL_ID, base.classBId, base.principal);
    expect(await db.select().from(classes).where(eq(classes.id, base.classBId))).toHaveLength(0);
  });

  it("archiveClass sets the archived flag; the class is still protected while referenced", async () => {
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Class Fee", amount: 9000, classId: base.classAId });
    const res = await archiveClass(db, TEST_SCHOOL_ID, base.classAId, base.principal);
    expect(res).toEqual({ classId: base.classAId, archived: true });
    const rows = (await db.execute(
      sql`SELECT "archived" FROM "classes" WHERE "id" = ${base.classAId}`,
    )) as unknown as { rows: { archived: boolean }[] };
    expect(rows.rows[0].archived).toBe(true);
    await expect(deleteClass(db, TEST_SCHOOL_ID, base.classAId, base.principal)).rejects.toThrow(StudentError);
  });

  // LOW: PATCH photo validation.
  it("validatePhotoData enforces the 200 KB limit and the image type", () => {
    expect(validatePhotoData("data:image/png;base64,iVBORw0KGgo=")).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(validatePhotoData("")).toBeNull();
    expect(validatePhotoData(null)).toBeNull();
    expect(() => validatePhotoData("data:text/plain;base64,abcd")).toThrow(StudentError);
    expect(() => validatePhotoData("not-a-data-url")).toThrow(StudentError);
    expect(() => validatePhotoData("data:image/png;base64," + "a".repeat(200 * 1024))).toThrow(StudentError);
  });

  // LOW: earlier bills are locked during generation — behaviour check:
  // a payment made against an earlier bill is carried exactly once.
  it("generateBills carries an earlier bill exactly once after a partial payment", async () => {
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
    const s1 = await mkStudent("Lock Kid");
    await generateBills(db, TEST_SCHOOL_ID, { month: cur });
    const first = await billFor(s1, cur);
    await payBill(db, TEST_SCHOOL_ID, first!.id, { amount: 1000, method: "cash" });
    await generateBills(db, TEST_SCHOOL_ID, { month: shiftMonth(cur, 1) });
    const next = await billFor(s1, shiftMonth(cur, 1));
    expect(next?.arrearsCarried).toBe(2000);
    expect(next?.totalAmount).toBe(5000);
    const [old] = await db.select().from(feeBills).where(eq(feeBills.id, first!.id));
    expect(old.status).toBe("carried");
  });
});

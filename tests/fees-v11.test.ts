import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { MIGRATION_STATEMENTS } from "@/db/migration-sql";
import * as schema from "@/db/schema";
import type { Db } from "@/db";
import { classes, feeBills, feeHeads, feePayments, schools, students, users } from "@/db/schema";
import {
  BILL_MONTH_AHEAD,
  BILL_MONTH_BACK,
  createFeeHead,
  generateBills,
  payBill,
  reversePayment,
  updateFeeHead,
  voidBill,
  voidBillRun,
  FeeError,
} from "@/lib/fees";
import { currentMonthInTimezone } from "@/lib/dates";
import type { CurrentUser } from "@/lib/auth";

/**
 * fees-v11.test.ts — School v9 re-review, money cluster (Worker: N2, L3, H6, H5).
 *
 * Runs on REAL PGlite (in-memory), not the pg-mem harness: the N2 bug
 * was reproduced by Claude on real Postgres, and pg-mem does not
 * enforce the unique (schoolId, idempotencyKey) index or FOR UPDATE.
 * The schema is the app's own inlined migration statements, applied in
 * order — the same statements the PGlite migrator runs on first boot.
 *
 * H5 note: the 3-back/6-ahead month window is NOT changed here — the
 * owner has not confirmed new bounds, so the window logic stays
 * exactly as v9 shipped it. What v11 adds for H5 is the VOID-REPAIR
 * screen (the void-run form on /fees calls voidBillRun), proved below
 * at the lib level + by asserting the screen file calls the endpoint.
 */

function shiftMonth(base: string, n: number): string {
  const [y, m] = base.split("-").map(Number);
  const idx = y * 12 + (m - 1) + n;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

const ROOT = join(__dirname, "..");

describe("v11 money cluster (real PGlite)", () => {
  let lite: PGlite;
  let db: Db;
  let schoolId: number;
  let classAId: number;
  let accountant: CurrentUser;
  let cur: string;

  beforeEach(async () => {
    lite = new PGlite();
    await lite.waitReady;
    for (const stmt of MIGRATION_STATEMENTS) {
      await lite.query(stmt);
    }
    db = drizzle(lite, { schema }) as unknown as Db;
    cur = currentMonthInTimezone("Asia/Karachi");
    const [school] = await db
      .insert(schools)
      .values({ name: "Test School", city: "Multan", principalName: "Test Principal", code: "TestCode1234", status: "trial" })
      .returning({ id: schools.id });
    schoolId = school.id;
    const [u] = await db
      .insert(users)
      .values({ schoolId, name: "Accountant Test", role: "accountant", pinHash: "test-hash" })
      .returning({ id: users.id });
    accountant = { id: u.id, schoolId, name: "Accountant Test", role: "accountant", branchId: null };
    const [cls] = await db
      .insert(classes)
      .values({ schoolId, name: "Class 5", section: "A" })
      .returning({ id: classes.id });
    classAId = cls.id;
    await createFeeHead(db, schoolId, { name: "Tuition", amount: 3000 });
  });

  afterEach(async () => {
    await lite.close();
  });

  async function mkStudent(name: string) {
    const [st] = await db
      .insert(students)
      .values({ schoolId, classId: classAId, name, admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    return st.id;
  }

  async function billFor(studentId: number, month: string) {
    const rows = await db.select().from(feeBills).where(eq(feeBills.month, month));
    return rows.find((r) => r.studentId === studentId && !r.voidedAt) ?? rows.find((r) => r.studentId === studentId) ?? null;
  }

  async function readBill(id: number) {
    const [row] = await db.select().from(feeBills).where(eq(feeBills.id, id));
    return row;
  }

  // N2 (CRITICAL): two part-payments on the same bill, each with its
  // own fresh key — the bill total must move BOTH times (300 then 800)
  // before the screen confirms the second payment.
  it("N2: pay 300 then 500 on the same bill — amountPaid moves both times", async () => {
    const s1 = await mkStudent("Two Part Kid");
    await generateBills(db, schoolId, { month: cur });
    const bill = await billFor(s1, cur);
    expect(bill?.totalAmount).toBe(3000);
    const first = await payBill(db, schoolId, bill!.id, { amount: 300, method: "cash", idempotencyKey: "key-first" }, accountant);
    expect((await readBill(bill!.id)).amountPaid).toBe(300);
    expect(first.status).toBe("partial");
    // The second payment carries a FRESH key (what PayForm mints after
    // every success) — it must be a new payment, not a replay.
    const second = await payBill(db, schoolId, bill!.id, { amount: 500, method: "cash", idempotencyKey: "key-second" }, accountant);
    expect(second.receiptNo).not.toBe(first.receiptNo);
    expect((await readBill(bill!.id)).amountPaid).toBe(800);
    expect(second.status).toBe("partial");
    const payments = await db.select().from(feePayments).where(eq(feePayments.billId, bill!.id));
    expect(payments).toHaveLength(2);
  });

  // L3/N2: true idempotency — same key + same bill + same amount
  // returns the ORIGINAL receipt (no double charge); same key with a
  // different amount or a different bill is refused with 409.
  it("L3: same key replays the original receipt; same key + different amount/bill is 409", async () => {
    const s1 = await mkStudent("Idempotent Kid");
    const s2 = await mkStudent("Other Kid");
    await generateBills(db, schoolId, { month: cur });
    const b1 = await billFor(s1, cur);
    const b2 = await billFor(s2, cur);
    const first = await payBill(db, schoolId, b1!.id, { amount: 300, method: "cash", idempotencyKey: "key-replay" }, accountant);
    // Exact retry: same key, same bill, same amount.
    const replay = await payBill(db, schoolId, b1!.id, { amount: 300, method: "cash", idempotencyKey: "key-replay" }, accountant);
    expect(replay.receiptNo).toBe(first.receiptNo);
    expect(replay.paymentId).toBe(first.paymentId);
    expect((replay as { duplicate?: boolean }).duplicate).toBe(true);
    expect((await readBill(b1!.id)).amountPaid).toBe(300);
    expect((await db.select().from(feePayments).where(eq(feePayments.billId, b1!.id)))).toHaveLength(1);
    // Same key, different amount: not a retry — 409.
    await expect(
      payBill(db, schoolId, b1!.id, { amount: 500, method: "cash", idempotencyKey: "key-replay" }, accountant),
    ).rejects.toMatchObject({ status: 409 });
    expect((await readBill(b1!.id)).amountPaid).toBe(300);
    // Same key, different bill: not a retry — 409.
    await expect(
      payBill(db, schoolId, b2!.id, { amount: 300, method: "cash", idempotencyKey: "key-replay" }, accountant),
    ).rejects.toMatchObject({ status: 409 });
    expect((await readBill(b2!.id)).amountPaid).toBe(0);
    // The refused attempts left no extra payment rows behind.
    expect((await db.select().from(feePayments).where(eq(feePayments.billId, b1!.id)))).toHaveLength(1);
    expect((await db.select().from(feePayments).where(eq(feePayments.billId, b2!.id)))).toHaveLength(0);
  });

  // H6: the correction APIs behave, AND the screens that must use them
  // actually call them (a fix is only done when the screen calls it).
  it("H6: void + reversal + head-edit APIs work, and the screens call them", async () => {
    const s1 = await mkStudent("Correct Me Kid");
    await generateBills(db, schoolId, { month: cur });
    const bill = await billFor(s1, cur);
    const paid = await payBill(db, schoolId, bill!.id, { amount: 1000, method: "cash" }, accountant);
    expect((await readBill(bill!.id)).amountPaid).toBe(1000);
    // Reversal drops amountPaid in the same transaction.
    const reversed = await reversePayment(db, schoolId, paid.paymentId, "wrong amount entered", accountant);
    expect(reversed.amountPaid).toBe(0);
    expect(reversed.status).toBe("unpaid");
    const [paymentRow] = await db.select().from(feePayments).where(eq(feePayments.id, paid.paymentId));
    expect(paymentRow.reversedAt).not.toBeNull();
    // Now the unpaid bill can be voided.
    const voided = await voidBill(db, schoolId, bill!.id, "wrong bill", accountant);
    expect(voided.billId).toBe(bill!.id);
    expect((await readBill(bill!.id)).voidedAt).not.toBeNull();
    // Head edit: future bills use the new amount.
    const [head] = await db.select().from(feeHeads).where(eq(feeHeads.schoolId, schoolId));
    const edited = await updateFeeHead(db, schoolId, head.id, { amount: 3500 }, accountant);
    expect(edited.updated).toBe(true);
    const [headAfter] = await db.select().from(feeHeads).where(eq(feeHeads.id, head.id));
    expect(headAfter.amount).toBe(3500);

    // The screens call the endpoints (not just the lib existing).
    const feesPage = readFileSync(join(ROOT, "src/app/(app)/fees/page.tsx"), "utf8");
    const voidForm = readFileSync(join(ROOT, "src/app/(app)/fees/VoidBillForm.tsx"), "utf8");
    const reverseForm = readFileSync(join(ROOT, "src/app/(app)/fees/ReversePaymentForm.tsx"), "utf8");
    const headsPage = readFileSync(join(ROOT, "src/app/(app)/fees/heads/page.tsx"), "utf8");
    const headForm = readFileSync(join(ROOT, "src/app/(app)/fees/heads/HeadEditForm.tsx"), "utf8");
    expect(voidForm).toContain("/api/fees/bills/${bill.id}/void");
    expect(feesPage).toContain("VoidBillForm");
    expect(feesPage).toContain("ReversePaymentForm");
    expect(reverseForm).toContain("/api/fees/payments/${payment.id}/reverse");
    expect(headForm).toContain("/api/fees/heads/${head.id}");
    expect(headForm).toContain('method: "PATCH"');
    expect(headsPage).toContain("HeadEditForm");
    // The correction screens are shown only to the roles the APIs
    // gate (principal / admin / accountant) — the page gates the
    // whole correction block on those roles.
    expect(feesPage).toContain('user.role === "principal" || user.role === "admin" || user.role === "accountant"');
  });

  // H5: the void-repair for a mistyped month — void the whole run,
  // then re-generate the correct month cleanly. The month-window
  // bounds are UNCHANGED (owner confirmation still pending).
  it("H5: voidBillRun repairs a wrong-month run; month window bounds unchanged", async () => {
    expect(BILL_MONTH_BACK).toBe(3);
    expect(BILL_MONTH_AHEAD).toBe(6);
    const s1 = await mkStudent("Wrong Month Kid");
    const wrongMonth = shiftMonth(cur, 2); // inside the window: accepted
    await generateBills(db, schoolId, { month: wrongMonth });
    const wrong = await billFor(s1, wrongMonth);
    expect(wrong?.totalAmount).toBe(3000);
    const run = await voidBillRun(db, schoolId, wrongMonth, "month typed wrong", accountant);
    expect(run.voided).toBe(1);
    expect((await readBill(wrong!.id)).voidedAt).not.toBeNull();
    // The correct month generates cleanly afterwards.
    const gen = await generateBills(db, schoolId, { month: cur });
    expect(gen.created).toBe(1);
    const right = await billFor(s1, cur);
    expect(right?.totalAmount).toBe(3000);
    // A month beyond the window is still refused (bounds untouched).
    await expect(generateBills(db, schoolId, { month: shiftMonth(cur, 7) })).rejects.toThrow(FeeError);
    // The void-repair screen exists: the fees page posts the run to
    // the void-run endpoint.
    const feesPage = readFileSync(join(ROOT, "src/app/(app)/fees/page.tsx"), "utf8");
    expect(feesPage).toContain("/api/fees/bills/void-run");
    expect(feesPage).toContain("fees.voidRunTitle");
  });

  // N2 (client half): PayForm mints a fresh key after every success —
  // the second payment on the same bill can never reuse the first key.
  it("N2: PayForm regenerates the idempotency key after a success", () => {
    const payForm = readFileSync(join(ROOT, "src/app/(app)/fees/PayForm.tsx"), "utf8");
    expect(payForm).toContain("setIdempotencyKey(crypto.randomUUID())");
    // And the key is state (not a fixed per-instance constant): the
    // success path replaces it.
    expect(payForm).toMatch(/const \[idempotencyKey, setIdempotencyKey\] = useState/);
  });
});

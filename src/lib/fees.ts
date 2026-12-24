import { and, asc, desc, eq, lt, ne, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { classes, feeBills, feeCounters, feeHeads, feePayments, hostelAllotments, hostelRooms, students } from "@/db/schema";
import { applyConcession, billStatus, billTotal, discountOf, nextSeries, seriesNumber } from "./math";
import { parseRsAmount } from "./money";
import { logAudit, type DbTx } from "./audit";
import type { CurrentUser } from "./auth";

/**
 * fees.ts — fee heads, bills, payments (school domain, integer PKR).
 * All math goes through src/lib/math.ts (CONTRACT rule 1).
 * Series restart per school: CH-000001 / RCP-000001 per school (spec §1).
 *
 * LEDGER RULE (P1 — the one rule for arrears):
 * A bill's unpaid remainder rolls forward into the NEXT bill generated
 * for that student. The old bill is then marked `carried` (status
 * "carried", carried_into_bill_id = the new bill) and can no longer be
 * paid on its own — paying the newest bill settles the whole debt.
 * The carry sums the remainder of EVERY earlier open bill (any month
 * before the new one), so skipped months self-heal at the next
 * generation: a student with no November bill still has October's
 * remainder carried into December. A bill is carried at most once
 * (status != "carried" is the guard), so no rupee is ever counted twice.
 * Reports and the defaulter list count only live bills (status !=
 * "carried") — a carried bill's debt lives in its successor.
 *
 * Money operations are atomic: payBill runs in ONE transaction (bill
 * row locked FOR UPDATE, receipt number allocated inside the same
 * transaction, payment insert + bill update together). The bill update
 * is a conditional atomic statement (amountPaid + X <= totalAmount) —
 * the WHERE re-checks the remaining inside the statement, so two
 * concurrent payments cannot overpay even where the row lock is not
 * enforced (pg-mem in tests). Counters are bumped by a single atomic
 * UPDATE ... SET last_number = last_number + 1 RETURNING — the row
 * lock is held by the UPDATE itself, so concurrent allocations never
 * share a number; the unique (schoolId, kind) / (schoolId, number)
 * indexes are the backstop.
 */

export class FeeError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "FeeError";
    this.status = status;
  }
}

export async function createFeeHead(db: Db, schoolId: number, input: { name: string; amount: number; classId?: number | null }, actor?: CurrentUser | null) {
  const name = input.name.trim();
  if (!name) throw new FeeError("فیس کا نام ضروری ہے۔", 400);
  const amount = parseRsAmount(input.amount);
  if (amount === null) throw new FeeError("رقم درست نہیں ہے۔", 400);
  if (input.classId != null) {
    const [cls] = await db
      .select()
      .from(classes)
      .where(and(eq(classes.id, input.classId), eq(classes.schoolId, schoolId)))
      .limit(1);
    if (!cls) throw new FeeError("کلاس نہیں ملی۔", 404);
    // Branch (spec §15): a branch-scoped actor may only create heads
    // for a class IN their branch — a school-wide head (classId null)
    // created by a branch user would leak into every other branch's
    // bills at generation time.
    if (actor && actor.branchId !== null && actor.branchId !== undefined && cls.branchId !== actor.branchId) {
      throw new FeeError("یہ کلاس آپ کی شاخ کی نہیں ہے۔", 403);
    }
  } else if (actor && actor.branchId !== null && actor.branchId !== undefined) {
    throw new FeeError("برانچ صارف صرف اپنی شاخ کی کلاس کے لیے فیس بنا سکتا ہے۔", 403);
  }
  const [row] = await db
    .insert(feeHeads)
    .values({ schoolId, name, amount, classId: input.classId ?? null })
    .returning({ id: feeHeads.id });
  return row;
}

type CounterKind = "challan" | "receipt";

/**
 * Allocate the next number in a per-school series, inside the caller's
 * transaction. First use seeds the counter from the highest number
 * already issued (so bills/receipts issued by the old load-all-max code
 * are never re-numbered); afterwards the counter is the truth. The bump
 * is one atomic UPDATE ... RETURNING statement — two concurrent
 * allocations serialize on the row and every number is distinct.
 */
async function allocateSeriesNumber(tx: DbTx, schoolId: number, kind: CounterKind): Promise<number> {
  const [existing] = await tx
    .select()
    .from(feeCounters)
    .where(and(eq(feeCounters.schoolId, schoolId), eq(feeCounters.kind, kind)))
    .limit(1);
  if (!existing) {
    // Seed from the existing max, so live numbers are never reused.
    const table = kind === "challan" ? feeBills : feePayments;
    const col = kind === "challan" ? feeBills.challanNo : feePayments.receiptNo;
    const rows = await tx.select({ no: col }).from(table).where(eq(table.schoolId, schoolId));
    const maxExisting = rows.reduce((m, r) => Math.max(m, seriesNumber(r.no)), 0);
    await tx
      .insert(feeCounters)
      .values({ schoolId, kind, lastNumber: maxExisting })
      .onConflictDoNothing({ target: [feeCounters.schoolId, feeCounters.kind] });
  }
  const [row] = await tx
    .update(feeCounters)
    .set({ lastNumber: sql`${feeCounters.lastNumber} + 1` })
    .where(and(eq(feeCounters.schoolId, schoolId), eq(feeCounters.kind, kind)))
    .returning({ lastNumber: feeCounters.lastNumber });
  if (!row) throw new FeeError("فیس کا کاؤنٹر نہیں ملا۔", 500);
  return row.lastNumber;
}

/** Next challan number for this school (CH-000001 series, per school). Call inside a transaction. */
export async function allocateChallanNo(tx: DbTx, schoolId: number): Promise<string> {
  return nextSeries("CH", (await allocateSeriesNumber(tx, schoolId, "challan")) - 1);
}

/** Next receipt number for this school (RCP-000001 series, per school). Call inside a transaction. */
export async function allocateReceiptNo(tx: DbTx, schoolId: number): Promise<string> {
  return nextSeries("RCP", (await allocateSeriesNumber(tx, schoolId, "receipt")) - 1);
}

export interface GenerateBillsInput {
  month: string; // YYYY-MM
  fineAmount?: number;
}

/**
 * Generate one bill per active student for a month. Heads sum = all
 * class-matching heads (classId NULL = all classes) + the student's
 * concession (percent first, then fixed, floor 0). HOSTEL FEE (spec
 * §14, v6): a student with an ACTIVE hostel allotment gets the room's
 * monthlyFee added AFTER the concession (the concession discounts
 * tuition heads only — the hostel fee is not discounted) and recorded
 * on the bill as hostelFeeAmount. The existing payBill collects it
 * (one transaction, row locks) and the existing challan/receipt series
 * number it — no parallel billing path exists. Arrears = the unpaid
 * remainder of EVERY earlier open bill for the student (see the ledger
 * rule above) — those bills are marked `carried` into the new bill in
 * the same transaction. Skips students who already have a bill for the
 * month (idempotent re-run). The whole run is ONE transaction: a
 * concurrent run for the same month fails on the unique
 * (studentId, month) index and leaves nothing half-written.
 */
export async function generateBills(
  db: Db,
  schoolId: number,
  input: GenerateBillsInput,
  actor?: CurrentUser | null,
) {
  if (!/^\d{4}-\d{2}$/.test(input.month)) throw new FeeError("مہینہ YYYY-MM کی شکل میں لکھیں۔", 400);
  const fine = Math.max(0, Math.floor(input.fineAmount ?? 0));
  return db.transaction(async (tx) => {
    const heads = await tx.select().from(feeHeads).where(eq(feeHeads.schoolId, schoolId));
    const studentConditions = [eq(students.schoolId, schoolId), eq(students.status, "active")];
    // Branch (spec §15): a branch-scoped actor generates bills ONLY
    // for their own branch's students — never for the whole school.
    if (actor && actor.branchId !== null && actor.branchId !== undefined) {
      studentConditions.push(eq(students.branchId, actor.branchId));
    }
    const schoolStudents = await tx
      .select()
      .from(students)
      .where(and(...studentConditions));
    const existing = await tx
      .select()
      .from(feeBills)
      .where(and(eq(feeBills.schoolId, schoolId), eq(feeBills.month, input.month)));
    const existingStudentIds = new Set(existing.map((b) => b.studentId));
    // Every earlier OPEN bill (any month before this one, not yet
    // carried) — the carry sums all of them, so skipped months heal.
    const earlier = await tx
      .select()
      .from(feeBills)
      .where(
        and(
          eq(feeBills.schoolId, schoolId),
          lt(feeBills.month, input.month),
          ne(feeBills.status, "carried"),
        ),
      );
    const earlierByStudent = new Map<number, typeof earlier>();
    for (const b of earlier) {
      const list = earlierByStudent.get(b.studentId) ?? [];
      list.push(b);
      earlierByStudent.set(b.studentId, list);
    }

    let created = 0;
    let skipped = 0;
    let carriedBills = 0;
    let carriedTotal = 0;
    let hostelStudents = 0;
    let hostelTotal = 0;
    for (const st of schoolStudents) {
      if (existingStudentIds.has(st.id)) {
        skipped += 1;
        continue;
      }
      const applicable = heads.filter((h) => h.classId === null || h.classId === st.classId);
      const headsSum = applicable.reduce((s, h) => s + h.amount, 0);
      const afterConcession = applyConcession(headsSum, {
        percent: st.concessionPercent,
        fixed: st.concessionFixed,
      });
      const discount = discountOf(headsSum, afterConcession);
      // Hostel fee (spec §14): the room's monthlyFee of the student's
      // ACTIVE allotment at generation time, added after the concession.
      let hostelFee = 0;
      const [allot] = await tx
        .select({ roomId: hostelAllotments.roomId })
        .from(hostelAllotments)
        .where(
          and(
            eq(hostelAllotments.studentId, st.id),
            eq(hostelAllotments.schoolId, schoolId),
            eq(hostelAllotments.status, "active"),
          ),
        )
        .limit(1);
      if (allot) {
        const [room] = await tx
          .select({ monthlyFee: hostelRooms.monthlyFee })
          .from(hostelRooms)
          .where(and(eq(hostelRooms.id, allot.roomId), eq(hostelRooms.schoolId, schoolId)))
          .limit(1);
        hostelFee = room?.monthlyFee ?? 0;
        if (hostelFee > 0) {
          hostelStudents += 1;
          hostelTotal += hostelFee;
        }
      }
      const open = (earlierByStudent.get(st.id) ?? []).filter((b) => b.totalAmount - b.amountPaid > 0);
      const arrears = open.reduce((s, b) => s + (b.totalAmount - b.amountPaid), 0);
      const total = billTotal(afterConcession + hostelFee, fine, arrears, 0);
      const challanNo = await allocateChallanNo(tx, schoolId);
      const [bill] = await tx
        .insert(feeBills)
        .values({
          schoolId,
          studentId: st.id,
          // Branch (spec §15): the student's branch AT GENERATION
          // time. Moving the student later moves FUTURE bills only —
          // this row keeps its branch forever (history is never
          // rewritten). The challan/receipt series stay PER SCHOOL.
          branchId: st.branchId ?? null,
          month: input.month,
          totalAmount: total,
          concessionPercent: st.concessionPercent,
          concessionFixed: st.concessionFixed,
          discountAmount: discount,
          fineAmount: fine,
          arrearsCarried: arrears,
          hostelFeeAmount: hostelFee,
          amountPaid: 0,
          status: "unpaid",
          challanNo,
        })
        .returning({ id: feeBills.id });
      if (arrears > 0) {
        for (const b of open) {
          await tx
            .update(feeBills)
            .set({ status: "carried", carriedIntoBillId: bill.id })
            .where(eq(feeBills.id, b.id));
        }
        carriedBills += open.length;
        carriedTotal += arrears;
      }
      created += 1;
    }
    if (actor) {
      await logAudit(tx, {
        schoolId,
        actor: { kind: "user", user: actor },
        action: "bills_generated",
        entityType: "fee_bills",
        detail: `${input.month} — ${created} بل بنے، ${skipped} پہلے سے موجود، Rs ${carriedTotal.toLocaleString("en-PK")} بقایا ${carriedBills} بلوں سے اگلے بل میں شامل${hostelStudents > 0 ? `، ہاسٹل فیس Rs ${hostelTotal.toLocaleString("en-PK")} (${hostelStudents} طلبہ)` : ""}`,
      });
    }
    return { created, skipped, carriedBills, carriedTotal, hostelStudents, hostelTotal };
  });
}

export interface PayBillInput {
  amount: number;
  method: "jazzcash" | "easypaisa" | "onebill" | "raast" | "bank" | "cash";
  txnId?: string | null;
}

/**
 * Record a payment against a bill. Overpayment is REJECTED (payment ≤
 * remaining, CONTRACT). One transaction: bill row locked FOR UPDATE,
 * receipt number allocated inside the transaction, payment insert +
 * bill update together — a failure anywhere rolls everything back
 * (no orphan payment, no skipped receipt number kept). A `carried`
 * bill cannot be paid: its debt lives in the successor bill.
 * Returns the receipt number (RCP-000001 series, per school) and the
 * updated bill status.
 */
export async function payBill(
  db: Db,
  schoolId: number,
  billId: number,
  input: PayBillInput,
  actor?: CurrentUser | null,
) {
  const amount = parseRsAmount(input.amount);
  if (amount === null) throw new FeeError("رقم درست نہیں ہے۔", 400);
  return db.transaction(async (tx) => {
    const [bill] = await tx
      .select()
      .from(feeBills)
      .where(and(eq(feeBills.id, billId), eq(feeBills.schoolId, schoolId)))
      .for("update")
      .limit(1);
    if (!bill) throw new FeeError("بل نہیں ملا۔", 404);
    // Branch (spec §15): a branch-scoped actor may only pay bills of
    // their own branch (the bill's branch is the student's branch at
    // generation time). Another branch's bill resolves to 404 here.
    if (actor && actor.branchId !== null && actor.branchId !== undefined && bill.branchId !== actor.branchId) {
      throw new FeeError("بل نہیں ملا۔", 404);
    }
    if (bill.status === "carried") {
      throw new FeeError("یہ بل اگلے بل میں شامل ہو چکا ہے — نیا بل ادا کریں۔", 400);
    }
    const remaining = bill.totalAmount - bill.amountPaid;
    if (amount > remaining) {
      throw new FeeError(`زیادہ رقم نہیں لی جا سکتی — بقایا Rs ${remaining.toLocaleString("en-PK")} ہے۔`, 400);
    }
    const receiptNo = await allocateReceiptNo(tx, schoolId);
    const [payment] = await tx
      .insert(feePayments)
      .values({
        schoolId,
        billId: bill.id,
        amount,
        method: input.method,
        txnId: input.txnId?.trim() || null,
        receiptNo,
      })
      .returning({ id: feePayments.id });
    // Atomic conditional update: the WHERE re-checks the remaining
    // inside the statement, so a concurrent payment cannot overpay.
    // 0 rows = the remaining moved under us — the transaction rolls
    // back (payment + receipt allocation undone with it).
    const [updated] = await tx
      .update(feeBills)
      .set({ amountPaid: sql`${feeBills.amountPaid} + ${amount}` })
      .where(
        and(
          eq(feeBills.id, bill.id),
          sql`${feeBills.amountPaid} + ${amount} <= ${feeBills.totalAmount}`,
        ),
      )
      .returning({ amountPaid: feeBills.amountPaid, totalAmount: feeBills.totalAmount });
    if (!updated) {
      throw new FeeError("بقایا بدل گیا ہے — دوبارہ کوشش کریں۔", 409);
    }
    const status = billStatus(updated.totalAmount, updated.amountPaid);
    await tx.update(feeBills).set({ status }).where(eq(feeBills.id, bill.id));
    if (actor) {
      await logAudit(tx, {
        schoolId,
        actor: { kind: "user", user: actor },
        action: "fee_payment",
        entityType: "fee_payments",
        entityId: payment.id,
        detail: `فیس Rs ${amount.toLocaleString("en-PK")} — چالان ${bill.challanNo} — رسید ${receiptNo} — ${input.method}`,
      });
    }
    return { paymentId: payment.id, receiptNo, amountPaid: updated.amountPaid, status };
  });
}

/**
 * Defaulters for a month: LIVE bills with amountPaid < totalAmount, with
 * student + class. Carried bills are excluded — their debt lives in the
 * successor bill, and listing them would count the same rupees twice.
 * `branchId` (spec §15): a branch-scoped caller sees only their
 * branch's defaulters (the bill's branch is the student's branch at
 * generation time); a principal may filter by branch (null = main
 * campus, undefined = all branches).
 */
export async function listDefaulters(db: Db, schoolId: number, month: string, branchId?: number | null) {
  const bills = await db
    .select()
    .from(feeBills)
    .where(and(eq(feeBills.schoolId, schoolId), eq(feeBills.month, month)))
    .orderBy(asc(feeBills.challanNo));
  const unpaid = bills.filter(
    (b) =>
      b.status !== "carried" &&
      b.amountPaid < b.totalAmount &&
      (branchId === undefined || b.branchId === branchId),
  );
  const out: Array<Record<string, unknown>> = [];
  for (const b of unpaid) {
    const [st] = await db.select().from(students).where(eq(students.id, b.studentId)).limit(1);
    if (!st) continue;
    const [cls] = await db.select().from(classes).where(eq(classes.id, st.classId)).limit(1);
    out.push({
      billId: b.id,
      studentId: st.id,
      studentName: st.name,
      className: cls ? `${cls.name} ${cls.section}`.trim() : "",
      guardianPhone: st.guardianPhone,
      totalAmount: b.totalAmount,
      amountPaid: b.amountPaid,
      remaining: b.totalAmount - b.amountPaid,
      challanNo: b.challanNo,
      status: b.status,
    });
  }
  return out;
}

export async function listBills(db: Db, schoolId: number, month?: string) {
  const conditions = [eq(feeBills.schoolId, schoolId)];
  if (month) conditions.push(eq(feeBills.month, month));
  return db
    .select()
    .from(feeBills)
    .where(and(...conditions))
    .orderBy(desc(feeBills.createdAt));
}

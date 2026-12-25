import { and, asc, desc, eq, isNull, lt, ne, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { classes, feeBills, feeCounters, feeHeads, feePayments, hostelAllotments, hostelRooms, students } from "@/db/schema";
import { applyConcession, billStatus, billTotal, discountOf, nextSeries, seriesNumber } from "./math";
import { parseRsAmount } from "./money";
import { logAudit, type DbTx } from "./audit";
import type { CurrentUser } from "./auth";
import { currentMonthForSchool } from "./dates";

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

/**
 * H5 (v9): a bill month must be a real month near the school's current
 * month. The old regex accepted month 13, and generating a mistyped
 * far-future month (e.g. 2027-11) swallowed all arrears into it — the
 * real month's bill then carried 0. Window: 3 months back, 6 ahead
 * (a school may bill a little late, or a term early — never a year).
 * The ahead bound was 1 in the first v9 draft, then 3; the
 * real-Postgres smoke proved both too tight — the arrears flow needs
 * +2/+3 and the branch-billing flow needs +5/+6 (May/June bills).
 * 6-ahead is the tightest bound that fits the app's own existing
 * flows; the reproduced typo (+12 months) is still refused, as is
 * month 13. Owner to confirm the window or name another.
 */
export const BILL_MONTH_BACK = 3;
export const BILL_MONTH_AHEAD = 6;

export function validateBillMonth(month: string, currentMonth: string): void {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) throw new FeeError("مہینہ YYYY-MM کی شکل میں لکھیں۔", 400);
  const mm = Number(m[2]);
  if (mm < 1 || mm > 12) throw new FeeError("مہینہ 01 سے 12 کے درمیان ہونا چاہیے۔", 400);
  const toIndex = (s: string) => {
    const [y, mo] = s.split("-").map(Number);
    return y * 12 + (mo - 1);
  };
  const diff = toIndex(month) - toIndex(currentMonth);
  if (diff < -BILL_MONTH_BACK || diff > BILL_MONTH_AHEAD) {
    throw new FeeError(
      `مہینہ موجودہ مہینے (${currentMonth}) سے بہت دور ہے — کیا مہینہ غلط لکھا گیا ہے؟`,
      400,
    );
  }
}

/** A valid YYYY-MM month (format + 01–12), with no nearness window — voiding a mistyped far month is the H5 repair, so any real month may be voided. */
export function validateMonthFormat(month: string): void {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) throw new FeeError("مہینہ YYYY-MM کی شکل میں لکھیں۔", 400);
  const mm = Number(m[2]);
  if (mm < 1 || mm > 12) throw new FeeError("مہینہ 01 سے 12 کے درمیان ہونا چاہیے۔", 400);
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

/** H6 (v9): edit a fee head — never hard-delete one. A wrong head is corrected here (future bills use the new values; bills already generated keep theirs). classId undefined = unchanged, null = all classes. */
export async function updateFeeHead(
  db: Db,
  schoolId: number,
  headId: number,
  input: { name?: string; amount?: number; classId?: number | null },
  actor?: CurrentUser | null,
) {
  const [head] = await db
    .select()
    .from(feeHeads)
    .where(and(eq(feeHeads.id, headId), eq(feeHeads.schoolId, schoolId)))
    .limit(1);
  if (!head) throw new FeeError("فیس ہیڈ نہیں ملا۔", 404);
  // Branch (spec §15): same rule as create — a branch-scoped actor may
  // only touch heads of their own branch's classes; a school-wide head
  // (classId null) is out of their reach.
  const branchOfClass = async (classId: number) => {
    const [cls] = await db
      .select()
      .from(classes)
      .where(and(eq(classes.id, classId), eq(classes.schoolId, schoolId)))
      .limit(1);
    if (!cls) throw new FeeError("کلاس نہیں ملی۔", 404);
    return cls;
  };
  if (actor && actor.branchId !== null && actor.branchId !== undefined) {
    if (head.classId === null) throw new FeeError("یہ فیس ہیڈ آپ کی شاخ کا نہیں ہے۔", 403);
    const cls = await branchOfClass(head.classId);
    if (cls.branchId !== actor.branchId) throw new FeeError("یہ فیس ہیڈ آپ کی شاخ کا نہیں ہے۔", 403);
  }
  const patch: { name?: string; amount?: number; classId?: number | null } = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) throw new FeeError("فیس کا نام ضروری ہے۔", 400);
    patch.name = name;
  }
  if (input.amount !== undefined) {
    const amount = parseRsAmount(input.amount);
    if (amount === null) throw new FeeError("رقم درست نہیں ہے۔", 400);
    patch.amount = amount;
  }
  if (input.classId !== undefined) {
    if (input.classId === null) {
      if (actor && actor.branchId !== null && actor.branchId !== undefined) {
        throw new FeeError("برانچ صارف صرف اپنی شاخ کی کلاس کے لیے فیس بنا سکتا ہے۔", 403);
      }
      patch.classId = null;
    } else {
      const cls = await branchOfClass(input.classId);
      if (actor && actor.branchId !== null && actor.branchId !== undefined && cls.branchId !== actor.branchId) {
        throw new FeeError("یہ کلاس آپ کی شاخ کی نہیں ہے۔", 403);
      }
      patch.classId = input.classId;
    }
  }
  if (Object.keys(patch).length === 0) return { headId, updated: false };
  await db.transaction(async (tx) => {
    await tx.update(feeHeads).set(patch).where(eq(feeHeads.id, headId));
    if (actor) {
      await logAudit(tx, {
        schoolId,
        actor: { kind: "user", user: actor },
        action: "fee_head_updated",
        entityType: "fee_heads",
        entityId: headId,
        detail: `فیس ہیڈ "${head.name}" اپڈیٹ — ${Object.keys(patch).join("، ")}`,
      });
    }
  });
  return { headId, updated: true };
}

/** H6 (v9): deactivate (or re-activate) a fee head. A deactivated head is skipped at bill generation, so a wrong head stops charging every future run. Never hard-deleted — history keeps its name. */
export async function setFeeHeadActive(
  db: Db,
  schoolId: number,
  headId: number,
  active: boolean,
  actor?: CurrentUser | null,
) {
  const [head] = await db
    .select()
    .from(feeHeads)
    .where(and(eq(feeHeads.id, headId), eq(feeHeads.schoolId, schoolId)))
    .limit(1);
  if (!head) throw new FeeError("فیس ہیڈ نہیں ملا۔", 404);
  if (actor && actor.branchId !== null && actor.branchId !== undefined) {
    if (head.classId === null) throw new FeeError("یہ فیس ہیڈ آپ کی شاخ کا نہیں ہے۔", 403);
    const [cls] = await db
      .select()
      .from(classes)
      .where(and(eq(classes.id, head.classId), eq(classes.schoolId, schoolId)))
      .limit(1);
    if (!cls || cls.branchId !== actor.branchId) throw new FeeError("یہ فیس ہیڈ آپ کی شاخ کا نہیں ہے۔", 403);
  }
  if (head.active === active) return { headId, active, updated: false };
  await db.transaction(async (tx) => {
    await tx.update(feeHeads).set({ active }).where(eq(feeHeads.id, headId));
    if (actor) {
      await logAudit(tx, {
        schoolId,
        actor: { kind: "user", user: actor },
        action: active ? "fee_head_updated" : "fee_head_deactivated",
        entityType: "fee_heads",
        entityId: headId,
        detail: active ? `فیس ہیڈ "${head.name}" دوبارہ فعال کر دیا گیا` : `فیس ہیڈ "${head.name}" بند کر دیا گیا`,
      });
    }
  });
  return { headId, active, updated: true };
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
  // H5 (v9): the month must be real (01–12) and near the school's
  // current month — a mistyped far month used to swallow all arrears.
  validateBillMonth(input.month, await currentMonthForSchool(db, schoolId));
  const fine = Math.max(0, Math.floor(input.fineAmount ?? 0));
  return db.transaction(async (tx) => {
    // H6 (v9): only ACTIVE heads are billed — a deactivated head stops
    // charging from the next run (bills already made keep theirs).
    const heads = await tx
      .select()
      .from(feeHeads)
      .where(and(eq(feeHeads.schoolId, schoolId), eq(feeHeads.active, true)));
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
    // A bill voided earlier (H5/H6) does not block re-generation for
    // the same month — the voided run is dead, the new run replaces it.
    const existing = await tx
      .select()
      .from(feeBills)
      .where(
        and(
          eq(feeBills.schoolId, schoolId),
          eq(feeBills.month, input.month),
          isNull(feeBills.voidedAt),
        ),
      );
    const existingStudentIds = new Set(existing.map((b) => b.studentId));
    // Every earlier OPEN bill (any month before this one, not yet
    // carried, not voided) — the carry sums all of them, so skipped
    // months heal. LOW (v9): locked FOR UPDATE — on real Postgres a
    // concurrent payment could otherwise be carried twice (pg-mem
    // serialises transactions, so the lock is a no-op in tests).
    const earlier = await tx
      .select()
      .from(feeBills)
      .where(
        and(
          eq(feeBills.schoolId, schoolId),
          lt(feeBills.month, input.month),
          ne(feeBills.status, "carried"),
          isNull(feeBills.voidedAt),
        ),
      )
      .for("update");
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
  /**
   * LOW (v9): client-supplied idempotency key (one per payment form
   * submission). A retried POST with the same key returns the original
   * payment instead of charging twice.
   */
  idempotencyKey?: string | null;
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
    if (bill.voidedAt) {
      throw new FeeError("یہ بل منسوخ کر دیا گیا ہے — نیا بل بنائیں۔", 400);
    }
    // LOW (v9) + N2 (v11): idempotent retry — the same key returns the
    // original payment, never a second charge. A key is bound to ONE
    // bill + ONE amount: reusing it with a different bill or amount is
    // not a retry, it is a second payment wearing the first key, so it
    // is refused with 409 (the form mints a fresh key after every
    // success — see PayForm). A key whose payment was later reversed
    // is spent: the caller must use a fresh key.
    const idempotencyKey = input.idempotencyKey?.trim() || null;
    if (idempotencyKey) {
      const [prior] = await tx
        .select()
        .from(feePayments)
        .where(
          and(
            eq(feePayments.schoolId, schoolId),
            eq(feePayments.idempotencyKey, idempotencyKey),
          ),
        )
        .limit(1);
      if (prior) {
        if (prior.reversedAt) {
          throw new FeeError("یہ ادائیگی واپس ہو چکی ہے — نیا ادائیگی درج کریں۔", 409);
        }
        if (prior.billId !== bill.id || prior.amount !== amount) {
          throw new FeeError("یہ ادائیگی کی کلید کسی اور بل یا رقم کے لیے استعمال ہو چکی ہے — نئی ادائیگی کے لیے نیا فارم استعمال کریں۔", 409);
        }
        return {
          paymentId: prior.id,
          receiptNo: prior.receiptNo,
          amountPaid: bill.amountPaid,
          status: billStatus(bill.totalAmount, bill.amountPaid),
          duplicate: true,
        };
      }
    }
    // LOW (v9): the same gateway transaction number must not be
    // recorded twice (same method + txnId, still live). A retried POST
    // without an idempotency key is caught here instead.
    const txnId = input.txnId?.trim() || null;
    if (txnId) {
      const [dup] = await tx
        .select({ id: feePayments.id })
        .from(feePayments)
        .where(
          and(
            eq(feePayments.schoolId, schoolId),
            eq(feePayments.method, input.method),
            eq(feePayments.txnId, txnId),
            isNull(feePayments.reversedAt),
          ),
        )
        .limit(1);
      if (dup) {
        throw new FeeError("یہ ٹرانزیکشن نمبر پہلے سے درج ہے — دوہری ادائیگی روک دی گئی۔", 409);
      }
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
        txnId,
        idempotencyKey,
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
 * H5/H6 (v9): void ONE bill, audited, never hard-deleted. The bills
 * this one carried are restored to their open status (their debt is
 * live again — otherwise voiding would silently erase it). Refuses:
 * already voided, already carried into a later bill (void the newest
 * first), or already paid (reverse the payment first).
 */
export async function voidBill(
  db: Db,
  schoolId: number,
  billId: number,
  reason: string,
  actor?: CurrentUser | null,
) {
  const cleanReason = reason.trim();
  if (!cleanReason) throw new FeeError("منسوخی کی وجہ ضروری ہے۔", 400);
  return db.transaction(async (tx) => {
    const [bill] = await tx
      .select()
      .from(feeBills)
      .where(and(eq(feeBills.id, billId), eq(feeBills.schoolId, schoolId)))
      .for("update")
      .limit(1);
    if (!bill) throw new FeeError("بل نہیں ملا۔", 404);
    if (actor && actor.branchId !== null && actor.branchId !== undefined && bill.branchId !== actor.branchId) {
      throw new FeeError("بل نہیں ملا۔", 404);
    }
    if (bill.voidedAt) throw new FeeError("یہ بل پہلے سے منسوخ ہے۔", 409);
    if (bill.status === "carried") {
      throw new FeeError("یہ بل اگلے بل میں شامل ہو چکا ہے — پہلے نیا بل منسوخ کریں۔", 400);
    }
    if (bill.amountPaid > 0) {
      throw new FeeError("اس بل کی ادائیگی ہو چکی ہے — پہلے ادائیگی واپس کریں۔", 400);
    }
    const restored = await voidBillInTx(tx, bill, cleanReason);
    if (actor) {
      await logAudit(tx, {
        schoolId,
        actor: { kind: "user", user: actor },
        action: "bill_voided",
        entityType: "fee_bills",
        entityId: bill.id,
        detail: `بل ${bill.challanNo} (${bill.month}) منسوخ — Rs ${bill.totalAmount.toLocaleString("en-PK")}${restored > 0 ? `، ${restored} پرانے بل دوبارہ کھل گئے` : ""}`,
        reason: cleanReason,
      });
    }
    return { billId: bill.id, restoredBills: restored };
  });
}

/**
 * Mark one bill voided and restore every bill it carried, inside the
 * caller's transaction. The bill must already be locked FOR UPDATE and
 * checked by the caller.
 */
async function voidBillInTx(tx: DbTx, bill: typeof feeBills.$inferSelect, reason: string): Promise<number> {
  await tx
    .update(feeBills)
    .set({ voidedAt: new Date(), voidReason: reason })
    .where(eq(feeBills.id, bill.id));
  const carried = await tx
    .select()
    .from(feeBills)
    .where(eq(feeBills.carriedIntoBillId, bill.id));
  for (const old of carried) {
    // They were open before the carry (amountPaid < total by
    // construction), so their status recomputes exactly.
    await tx
      .update(feeBills)
      .set({ status: billStatus(old.totalAmount, old.amountPaid), carriedIntoBillId: null })
      .where(eq(feeBills.id, old.id));
  }
  return carried.length;
}

/**
 * H5 (v9): void a WHOLE bill run (one month), audited — the repair for
 * a mistyped month. One transaction: every live bill of the month is
 * voided and the bills they carried are restored, so the month can be
 * re-generated cleanly. Refuses when any bill of the month was already
 * carried into a later month (void the newest run first) or already
 * paid (reverse those payments first). No nearness window here:
 * voiding a far month IS the fix for generating one by mistake.
 */
export async function voidBillRun(
  db: Db,
  schoolId: number,
  month: string,
  reason: string,
  actor?: CurrentUser | null,
) {
  validateMonthFormat(month);
  const cleanReason = reason.trim();
  if (!cleanReason) throw new FeeError("منسوخی کی وجہ ضروری ہے۔", 400);
  return db.transaction(async (tx) => {
    const all = await tx
      .select()
      .from(feeBills)
      .where(and(eq(feeBills.schoolId, schoolId), eq(feeBills.month, month)))
      .for("update");
    // Branch (spec §15): a branch-scoped actor voids only their own
    // branch's run — never the whole school's.
    const bills =
      actor && actor.branchId !== null && actor.branchId !== undefined
        ? all.filter((b) => b.branchId === actor.branchId)
        : all;
    const live = bills.filter((b) => !b.voidedAt);
    if (live.length === 0) throw new FeeError("اس مہینے کا کوئی بل نہیں ملا۔", 404);
    if (live.some((b) => b.status === "carried")) {
      throw new FeeError("اس مہینے کے کچھ بل اگلے مہینے میں شامل ہو چکے ہیں — پہلے نیا مہینہ منسوخ کریں۔", 400);
    }
    if (live.some((b) => b.amountPaid > 0)) {
      throw new FeeError("اس مہینے کے کچھ بلوں کی ادائیگی ہو چکی ہے — پہلے وہ ادائیگیاں واپس کریں۔", 400);
    }
    let restored = 0;
    for (const b of live) restored += await voidBillInTx(tx, b, cleanReason);
    if (actor) {
      await logAudit(tx, {
        schoolId,
        actor: { kind: "user", user: actor },
        action: "bill_run_voided",
        entityType: "fee_bills",
        detail: `${month} کے ${live.length} بل منسوخ${restored > 0 ? `، ${restored} پرانے بل دوبارہ کھل گئے` : ""}`,
        reason: cleanReason,
      });
    }
    return { month, voided: live.length, restoredBills: restored };
  });
}

/**
 * H6 (v9): reverse ONE payment, audited, never hard-deleted. The
 * bill's amountPaid drops by the payment in the same transaction and
 * its status recomputes. Refuses an already-reversed payment, a voided
 * bill, or a bill already carried into a later bill (reverse on the
 * new bill instead — the old bill's debt lives there now).
 */
export async function reversePayment(
  db: Db,
  schoolId: number,
  paymentId: number,
  reason: string,
  actor?: CurrentUser | null,
) {
  const cleanReason = reason.trim();
  if (!cleanReason) throw new FeeError("واپسی کی وجہ ضروری ہے۔", 400);
  return db.transaction(async (tx) => {
    const [payment] = await tx
      .select()
      .from(feePayments)
      .where(and(eq(feePayments.id, paymentId), eq(feePayments.schoolId, schoolId)))
      .for("update")
      .limit(1);
    if (!payment) throw new FeeError("ادائیگی نہیں ملی۔", 404);
    if (payment.reversedAt) throw new FeeError("یہ ادائیگی پہلے سے واپس ہو چکی ہے۔", 409);
    const [bill] = await tx
      .select()
      .from(feeBills)
      .where(eq(feeBills.id, payment.billId))
      .for("update")
      .limit(1);
    if (!bill) throw new FeeError("بل نہیں ملا۔", 404);
    if (actor && actor.branchId !== null && actor.branchId !== undefined && bill.branchId !== actor.branchId) {
      throw new FeeError("ادائیگی نہیں ملی۔", 404);
    }
    if (bill.voidedAt) throw new FeeError("یہ بل منسوخ ہے — ادائیگی واپس نہیں ہو سکتی۔", 400);
    if (bill.status === "carried") {
      throw new FeeError("یہ بل اگلے بل میں شامل ہو چکا ہے — نئے بل کی ادائیگی واپس کریں۔", 400);
    }
    const newPaid = bill.amountPaid - payment.amount;
    if (newPaid < 0) throw new FeeError("ادائیگی بل کی ادا شدہ رقم سے زیادہ ہے۔", 409);
    await tx
      .update(feePayments)
      .set({ reversedAt: new Date(), reversalReason: cleanReason })
      .where(eq(feePayments.id, payment.id));
    const status = billStatus(bill.totalAmount, newPaid);
    await tx
      .update(feeBills)
      .set({ amountPaid: newPaid, status })
      .where(eq(feeBills.id, bill.id));
    if (actor) {
      await logAudit(tx, {
        schoolId,
        actor: { kind: "user", user: actor },
        action: "payment_reversed",
        entityType: "fee_payments",
        entityId: payment.id,
        detail: `ادائیگی Rs ${payment.amount.toLocaleString("en-PK")} واپس — چالان ${bill.challanNo} — رسید ${payment.receiptNo}`,
        reason: cleanReason,
      });
    }
    return { paymentId: payment.id, billId: bill.id, amountPaid: newPaid, status };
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
      !b.voidedAt &&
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

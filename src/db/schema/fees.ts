import { index, integer, pgTable, serial, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { billStatusEnum, paymentMethodEnum } from "./enums";
import { branches } from "./branches";
import { schools } from "./schools";
import { classes, students } from "./students";

/** Fee heads — e.g. monthly tuition, admission. Amount in integer PKR. classId NULL = all classes. */
export const feeHeads = pgTable(
  "fee_heads",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 150 }).notNull(),
    amount: integer("amount").notNull(),
    classId: integer("class_id").references(() => classes.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("fee_heads_school_idx").on(t.schoolId)],
);

/**
 * Fee bills — one per (student, month YYYY-MM). Challan series restarts
 * per school: unique (schoolId, challanNo) — CH-000001 exists in every
 * school (spec §1).
 */
export const feeBills = pgTable(
  "fee_bills",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "cascade" }),
    /**
     * Branch scope (spec §15): the STUDENT's branch at generation
     * time. Moving a student moves their FUTURE bills' branch;
     * historical bills keep the branch they were generated under —
     * this column is written once at generation and never rewritten.
     * NULL = main/default campus.
     */
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    month: varchar("month", { length: 7 }).notNull(), // YYYY-MM
    totalAmount: integer("total_amount").notNull(),
    concessionPercent: integer("concession_percent").notNull().default(0),
    concessionFixed: integer("concession_fixed").notNull().default(0),
    discountAmount: integer("discount_amount").notNull().default(0),
    fineAmount: integer("fine_amount").notNull().default(0),
    arrearsCarried: integer("arrears_carried").notNull().default(0),
    /**
     * Hostel fee (spec §14, migration 0003): the room's monthlyFee of
     * the student's ACTIVE allotment at generation time, added to the
     * bill AFTER the concession (the concession discounts tuition
     * heads only — the hostel fee is not discounted). 0 = no active
     * allotment. Bills already generated keep their recorded amount;
     * a room-fee change affects future bills only.
     */
    hostelFeeAmount: integer("hostel_fee_amount").notNull().default(0),
    amountPaid: integer("amount_paid").notNull().default(0),
    status: billStatusEnum("status").notNull().default("unpaid"),
    challanNo: varchar("challan_no", { length: 20 }).notNull(),
    /**
     * Roll-forward (P1, migration 0001): when a later bill is generated
     * for this student, this bill's unpaid remainder is carried into it
     * and this column points at that bill. A carried bill can no longer
     * be paid on its own — paying the newest bill settles the debt.
     * NULL = this bill is still open (or paid). The FK to fee_bills(id)
     * lives in the SQL migration only — a self-reference inside the
     * Drizzle table definition trips TS7022, so it is deliberately not
     * declared here.
     */
    carriedIntoBillId: integer("carried_into_bill_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("fee_bills_school_idx").on(t.schoolId),
    index("fee_bills_student_idx").on(t.studentId),
    uniqueIndex("fee_bills_student_month").on(t.studentId, t.month),
    uniqueIndex("fee_bills_school_challan_unique").on(t.schoolId, t.challanNo),
  ],
);

/**
 * Fee payments — each payment against a bill. schoolId is denormalised
 * (resolved from the bill at insert time) so the row-id trap predicate
 * can sit on the row itself (spec §1). Receipt series restarts per
 * school: unique (schoolId, receiptNo) — RCP-000001 per school.
 */
export const feePayments = pgTable(
  "fee_payments",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    billId: integer("bill_id")
      .notNull()
      .references(() => feeBills.id, { onDelete: "cascade" }),
    amount: integer("amount").notNull(),
    method: paymentMethodEnum("method").notNull(),
    txnId: varchar("txn_id", { length: 100 }),
    receiptNo: varchar("receipt_no", { length: 20 }).notNull(),
    paidAt: timestamp("paid_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("fee_payments_bill_idx").on(t.billId),
    uniqueIndex("fee_payments_school_receipt_unique").on(t.schoolId, t.receiptNo),
  ],
);

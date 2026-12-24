import { boolean, date, index, integer, pgTable, serial, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { leaveStatusEnum, leaveTypeEnum } from "./enums";
import { branches } from "./branches";
import { schools } from "./schools";
import { users } from "./users";

/** Staff — name, job title, salary (integer PKR), phone, joining date. */
export const staff = pgTable(
  "staff",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 200 }).notNull(),
    jobTitle: varchar("job_title", { length: 100 }).notNull().default(""),
    salary: integer("salary").notNull(),
    phone: varchar("phone", { length: 30 }).notNull().default(""),
    joiningDate: date("joining_date", { mode: "string" }),
    /** Branch scope (spec §15): NULL = main/default campus. */
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
  },
  (t) => [index("staff_school_idx").on(t.schoolId)],
);

/** Salary advances — deducted from later payroll. schoolId denormalised from the staff row. */
export const advances = pgTable(
  "advances",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    staffId: integer("staff_id")
      .notNull()
      // C4 (v9): was ON DELETE cascade — deleting a staff member erased
      // their advances. Now RESTRICT (migration 0005); the service layer
      // refuses the delete first, this is the backstop.
      .references(() => staff.id, { onDelete: "restrict" }),
    amount: integer("amount").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    recovered: integer("recovered").notNull().default(0),
  },
  (t) => [index("advances_staff_idx").on(t.staffId)],
);

/**
 * Payroll — one row per (staff, month YYYY-MM). Net pay is computed with
 * payrollNet() in src/lib/math.ts: base − absent deduction − advance
 * deduction. schoolId denormalised from the staff row.
 */
export const payroll = pgTable(
  "payroll",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    staffId: integer("staff_id")
      .notNull()
      // C4 (v9): was ON DELETE cascade — deleting a staff member erased
      // their payroll rows. Now RESTRICT (migration 0005).
      .references(() => staff.id, { onDelete: "restrict" }),
    month: varchar("month", { length: 7 }).notNull(), // YYYY-MM
    baseSalary: integer("base_salary").notNull(),
    absentDeduction: integer("absent_deduction").notNull().default(0),
    advanceDeduction: integer("advance_deduction").notNull().default(0),
    netPay: integer("net_pay").notNull(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("payroll_staff_month").on(t.staffId, t.month)],
);

/** Leave requests — sick/casual/annual, pending/approved/rejected. schoolId denormalised from the staff row. */
export const leaveRequests = pgTable(
  "leave_requests",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    staffId: integer("staff_id")
      .notNull()
      // C4 (v9): was ON DELETE cascade — deleting a staff member erased
      // their leave requests. Now RESTRICT (migration 0005).
      .references(() => staff.id, { onDelete: "restrict" }),
    type: leaveTypeEnum("type").notNull(),
    fromDate: date("from_date", { mode: "string" }).notNull(),
    toDate: date("to_date", { mode: "string" }).notNull(),
    status: leaveStatusEnum("status").notNull().default("pending"),
    decidedBy: integer("decided_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [index("leave_staff_idx").on(t.staffId)],
);

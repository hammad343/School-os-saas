import { and, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { attendance, expenses, feeBills, feePayments, payroll, staff, students } from "@/db/schema";
import { attendanceStats } from "./math";
import type { CurrentUser } from "./auth";
import { visibleClassIds, visibleStudentIds } from "./scope";

/**
 * reports.ts — management report (school domain): students, fees
 * collected/outstanding, attendance %, payroll totals. Counts only —
 * the super-admin's backup route uses the same shape (never school data).
 *
 * P0: the dashboard and /api/reports used to call managementReport for
 * EVERY role — a parent saw whole-school fees, payroll totals and
 * expenses. scopedReport is the only entry point for role-facing
 * surfaces now: teacher and parent numbers are computed over their own
 * classes / children only, and payroll / expenses / staff counts are
 * null for them (the dashboard hides those cards).
 */

export interface ReportScope {
  /** Restrict students/bills/attendance to these student ids (parent). */
  studentIds?: number[];
  /** Restrict students/bills/attendance to these class ids (teacher). */
  classIds?: number[];
  /** Restrict students/bills/attendance/payroll to one branch (spec §15). null = main campus only. */
  branchId?: number | null;
  /** Include payroll totals + staff count (principal/admin/accountant). */
  includePayroll: boolean;
  /** Include expense totals (principal/admin/accountant). */
  includeExpenses: boolean;
}

export async function managementReport(db: Db, schoolId: number, month: string, scope?: ReportScope) {
  const allStudents = await db.select().from(students).where(eq(students.schoolId, schoolId));
  let schoolStudents = scope?.studentIds
    ? allStudents.filter((s) => scope.studentIds!.includes(s.id))
    : scope?.classIds
      ? allStudents.filter((s) => scope.classIds!.includes(s.classId))
      : allStudents;
  // Branch (spec §15): a branch-scoped report counts only that
  // branch's students (and, via them, its bills/attendance).
  if (scope?.branchId !== undefined) {
    schoolStudents = schoolStudents.filter((s) => s.branchId === scope.branchId);
  }
  const activeStudents = schoolStudents.filter((s) => s.status === "active").length;
  const visibleIds = new Set(schoolStudents.map((s) => s.id));
  const bills = (
    await db
      .select()
      .from(feeBills)
      .where(and(eq(feeBills.schoolId, schoolId), eq(feeBills.month, month)))
  ).filter((b) => visibleIds.has(b.studentId));
  // P1 ledger rule: a `carried` bill's debt lives in its successor bill,
  // so it must not be counted here — counting it would double-count the
  // same rupees (once in its own month, once in the successor's month).
  // `billed`/`outstanding` count live bills only; `collected` counts
  // money actually received against this month's bills (carried or not),
  // because that cash did arrive in this month. Voided bills count in
  // none of the three (v9, H6): a voided bill was never really charged,
  // and a reversed payment was never really kept.
  const liveBills = bills.filter((b) => b.status !== "carried" && !b.voidedAt);
  const billed = liveBills.reduce((s, b) => s + b.totalAmount, 0);
  const collected = bills.filter((b) => !b.voidedAt).reduce((s, b) => s + b.amountPaid, 0);
  const outstanding = liveBills.reduce((s, b) => s + (b.totalAmount - b.amountPaid), 0);
  const payments = await db.select().from(feePayments).where(eq(feePayments.schoolId, schoolId));
  // All-time collected, restricted to visible students: a payment counts
  // when its bill belongs to a visible student (any month, not just this
  // month's bills).
  const allBills =
    scope?.studentIds || scope?.classIds
      ? await db.select().from(feeBills).where(eq(feeBills.schoolId, schoolId))
      : bills;
  const visibleBillIds = new Set(allBills.filter((b) => visibleIds.has(b.studentId)).map((b) => b.id));
  const collectedAllTime = payments
    .filter((p) => visibleBillIds.has(p.billId) && !p.reversedAt)
    .reduce((s, p) => s + p.amount, 0);
  const attRows = (
    await db.select().from(attendance).where(eq(attendance.schoolId, schoolId))
  ).filter((a) => visibleIds.has(a.studentId));
  const att = attendanceStats(attRows.map((r) => ({ status: r.status })));
  const includePayroll = scope?.includePayroll ?? true;
  const includeExpenses = scope?.includeExpenses ?? true;
  // Branch (spec §15): payroll counts only the branch's staff, and
  // expenses are school-wide (no branch column) so a branch report
  // EXCLUDES them — attributing school-wide kharcha to one campus
  // would be invented data.
  const branchStaffIds =
    scope?.branchId !== undefined
      ? new Set(
          (await db.select().from(staff).where(eq(staff.schoolId, schoolId)))
            .filter((s) => s.branchId === scope.branchId)
            .map((s) => s.id),
        )
      : null;
  const payrollRows = includePayroll
    ? (
        await db
          .select()
          .from(payroll)
          .where(and(eq(payroll.schoolId, schoolId), eq(payroll.month, month)))
      ).filter((p) => branchStaffIds === null || branchStaffIds.has(p.staffId))
    : [];
  const payrollTotal = payrollRows.reduce((s, p) => s + p.netPay, 0);
  const staffCount = includePayroll
    ? (await db.select().from(staff).where(eq(staff.schoolId, schoolId))).filter(
        (s) => branchStaffIds === null || branchStaffIds.has(s.id),
      ).length
    : 0;
  const expenseRows =
    includeExpenses && scope?.branchId === undefined
      ? await db.select().from(expenses).where(eq(expenses.schoolId, schoolId))
      : [];
  const expensesTotal = expenseRows.reduce((s, e) => s + e.amount, 0);
  return {
    month,
    students: { total: schoolStudents.length, active: activeStudents },
    staff: includePayroll ? staffCount : null,
    fees: { billed, collected, outstanding, collectedAllTime },
    attendance: { percent: att.percent, counted: att.counted, flagged: att.flagged },
    payroll: includePayroll ? { monthTotal: payrollTotal, rows: payrollRows.length } : null,
    // A branch report never shows expenses (school-wide, unattributable) — null, not 0.
    expenses:
      includeExpenses && scope?.branchId === undefined
        ? { total: expensesTotal, rows: expenseRows.length }
        : null,
  };
}

/**
 * Role-scoped report for the dashboard and /api/reports. Principal /
 * admin: everything. Accountant: everything except payroll totals.
 * Teacher: only assigned classes (no payroll, no expenses, no staff
 * count). Parent: only linked children (same exclusions as teacher).
 * Branch-scoped users (spec §15): only their branch — students, bills,
 * attendance and payroll are branch-filtered, expenses are excluded
 * (school-wide, unattributable).
 */
export async function scopedReport(db: Db, user: CurrentUser, month: string) {
  const branchId = user.branchId !== null && user.branchId !== undefined ? user.branchId : undefined;
  if (user.role === "principal" || user.role === "admin") {
    return managementReport(db, user.schoolId, month, { branchId, includePayroll: true, includeExpenses: true });
  }
  if (user.role === "accountant") {
    return managementReport(db, user.schoolId, month, { branchId, includePayroll: false, includeExpenses: true });
  }
  if (user.role === "teacher") {
    const classIds = await visibleClassIds(db, user);
    return managementReport(db, user.schoolId, month, {
      classIds: classIds ?? undefined,
      branchId,
      includePayroll: false,
      includeExpenses: false,
    });
  }
  // parent
  const studentIds = await visibleStudentIds(db, user);
  return managementReport(db, user.schoolId, month, {
    studentIds: studentIds ?? undefined,
    branchId,
    includePayroll: false,
    includeExpenses: false,
  });
}

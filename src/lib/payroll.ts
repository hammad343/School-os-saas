import { and, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { advances, branches, leaveRequests, payroll, staff, staffAttendance } from "@/db/schema";
import { payrollNet } from "./math";
import { parseRsAmount } from "./money";
import { type CurrentUser } from "./auth";
import { isBranchScoped } from "./scope";

/**
 * payroll.ts — staff, advances, leave, payroll (school domain, integer
 * PKR). Net = base − absent deduction − advance deduction (CONTRACT).
 * Accountants never see payroll — enforced at the route layer with
 * requireRole (accountant is rejected outright on payroll routes).
 */

export class PayrollError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "PayrollError";
    this.status = status;
  }
}

async function loadSchoolStaff(db: Db, staffId: number, schoolId: number, actor?: CurrentUser | null) {
  const [row] = await db
    .select()
    .from(staff)
    .where(and(eq(staff.id, staffId), eq(staff.schoolId, schoolId)))
    .limit(1);
  if (!row) return null;
  // Branch (spec §15): a branch-scoped actor may only act on staff of
  // their own branch — another branch's staff id resolves to nothing.
  if (actor && isBranchScoped(actor) && row.branchId !== actor.branchId) return null;
  return row;
}

export async function createStaff(db: Db, schoolId: number, input: { name: string; jobTitle?: string; salary: number; phone?: string; joiningDate?: string | null; branchId?: number | null }, actor?: CurrentUser | null) {
  const name = input.name.trim();
  if (!name) throw new PayrollError("عملے کا نام ضروری ہے۔", 400);
  const salary = parseRsAmount(input.salary);
  if (salary === null) throw new PayrollError("تنخواہ درست نہیں ہے۔", 400);
  // Branch (spec §15): a branch-scoped actor creates staff only in
  // their own branch (an explicit other-branch request is 403).
  let branchId: number | null = input.branchId ?? null;
  if (actor && isBranchScoped(actor)) {
    if (input.branchId != null && input.branchId !== actor.branchId) {
      throw new PayrollError("آپ صرف اپنی شاخ میں عملہ شامل کر سکتے ہیں۔", 403);
    }
    branchId = actor.branchId;
  } else if (branchId !== null) {
    const [br] = await db
      .select({ id: branches.id })
      .from(branches)
      .where(and(eq(branches.id, branchId), eq(branches.schoolId, schoolId)))
      .limit(1);
    if (!br) throw new PayrollError("شاخ نہیں ملی۔", 404);
  }
  const [row] = await db
    .insert(staff)
    .values({
      schoolId,
      name,
      jobTitle: (input.jobTitle ?? "").trim(),
      salary,
      phone: (input.phone ?? "").trim(),
      joiningDate: input.joiningDate || null,
      branchId,
    })
    .returning({ id: staff.id });
  return row;
}

export async function markStaffAttendance(db: Db, schoolId: number, input: { staffId: number; date: string; status: "present" | "absent" | "leave" | "half" }, actor?: CurrentUser | null) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new PayrollError("تاریخ YYYY-MM-DD کی شکل میں لکھیں۔", 400);
  const member = await loadSchoolStaff(db, input.staffId, schoolId, actor);
  if (!member) throw new PayrollError("عملہ نہیں ملا۔", 404);
  const [existing] = await db
    .select()
    .from(staffAttendance)
    .where(and(eq(staffAttendance.staffId, input.staffId), eq(staffAttendance.date, input.date)))
    .limit(1);
  if (existing) {
    await db.update(staffAttendance).set({ status: input.status }).where(eq(staffAttendance.id, existing.id));
    return { updated: true };
  }
  await db.insert(staffAttendance).values({ schoolId, staffId: input.staffId, date: input.date, status: input.status });
  return { updated: false };
}

export async function giveAdvance(db: Db, schoolId: number, input: { staffId: number; amount: number; date: string }, actor?: CurrentUser | null) {
  const amount = parseRsAmount(input.amount);
  if (amount === null) throw new PayrollError("رقم درست نہیں ہے۔", 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new PayrollError("تاریخ YYYY-MM-DD کی شکل میں لکھیں۔", 400);
  const member = await loadSchoolStaff(db, input.staffId, schoolId, actor);
  if (!member) throw new PayrollError("عملہ نہیں ملا۔", 404);
  const [row] = await db
    .insert(advances)
    .values({ schoolId, staffId: input.staffId, amount, date: input.date, recovered: 0 })
    .returning({ id: advances.id });
  return row;
}

export interface RunPayrollInput {
  staffId: number;
  month: string; // YYYY-MM
  absentDeduction?: number;
  advanceDeduction?: number;
}

/**
 * Run payroll for one staff member + month. Net = base − absent − advance.
 * Advance deduction also marks that much of the open advances recovered
 * (oldest first). Re-running the same staff+month updates the row.
 */
export async function runPayroll(db: Db, schoolId: number, input: RunPayrollInput, actor?: CurrentUser | null) {
  if (!/^\d{4}-\d{2}$/.test(input.month)) throw new PayrollError("مہینہ YYYY-MM کی شکل میں لکھیں۔", 400);
  const member = await loadSchoolStaff(db, input.staffId, schoolId, actor);
  if (!member) throw new PayrollError("عملہ نہیں ملا۔", 404);
  const absentDeduction = Math.max(0, Math.floor(input.absentDeduction ?? 0));
  const advanceDeduction = Math.max(0, Math.floor(input.advanceDeduction ?? 0));
  const net = payrollNet(member.salary, absentDeduction, advanceDeduction);
  const [existing] = await db
    .select()
    .from(payroll)
    .where(and(eq(payroll.staffId, input.staffId), eq(payroll.month, input.month)))
    .limit(1);
  if (existing) {
    await db
      .update(payroll)
      .set({ baseSalary: member.salary, absentDeduction, advanceDeduction, netPay: net })
      .where(eq(payroll.id, existing.id));
    return { payrollId: existing.id, netPay: net, updated: true };
  }
  const [row] = await db
    .insert(payroll)
    .values({
      schoolId,
      staffId: input.staffId,
      month: input.month,
      baseSalary: member.salary,
      absentDeduction,
      advanceDeduction,
      netPay: net,
    })
    .returning({ id: payroll.id });
  // Mark advances recovered (oldest first) up to the deducted amount.
  let remaining = advanceDeduction;
  if (remaining > 0) {
    const open = await db
      .select()
      .from(advances)
      .where(and(eq(advances.staffId, input.staffId), eq(advances.schoolId, schoolId)));
    for (const adv of open.sort((a, b) => a.id - b.id)) {
      if (remaining <= 0) break;
      const owed = adv.amount - adv.recovered;
      if (owed <= 0) continue;
      const take = Math.min(owed, remaining);
      await db.update(advances).set({ recovered: adv.recovered + take }).where(eq(advances.id, adv.id));
      remaining -= take;
    }
  }
  return { payrollId: row.id, netPay: net, updated: false };
}

export async function decideLeave(db: Db, schoolId: number, leaveId: number, approve: boolean, decidedBy: number, actor?: CurrentUser | null) {
  const [row] = await db
    .select()
    .from(leaveRequests)
    .where(and(eq(leaveRequests.id, leaveId), eq(leaveRequests.schoolId, schoolId)))
    .limit(1);
  if (!row) throw new PayrollError("چھٹی کی درخواست نہیں ملی۔", 404);
  // Branch (spec §15): a branch-scoped actor may only decide leave of
  // their own branch's staff.
  if (actor && isBranchScoped(actor)) {
    const member = await loadSchoolStaff(db, row.staffId, schoolId, actor);
    if (!member) throw new PayrollError("چھٹی کی درخواست نہیں ملی۔", 404);
  }
  await db
    .update(leaveRequests)
    .set({ status: approve ? "approved" : "rejected", decidedBy })
    .where(eq(leaveRequests.id, leaveId));
  return { leaveId, status: approve ? "approved" : "rejected" };
}

export async function requestLeave(db: Db, schoolId: number, input: { staffId: number; type: "sick" | "casual" | "annual"; fromDate: string; toDate: string }, actor?: CurrentUser | null) {
  const member = await loadSchoolStaff(db, input.staffId, schoolId, actor);
  if (!member) throw new PayrollError("عملہ نہیں ملا۔", 404);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(input.toDate)) {
    throw new PayrollError("تاریخ YYYY-MM-DD کی شکل میں لکھیں۔", 400);
  }
  const [row] = await db
    .insert(leaveRequests)
    .values({ schoolId, staffId: input.staffId, type: input.type, fromDate: input.fromDate, toDate: input.toDate, status: "pending" })
    .returning({ id: leaveRequests.id });
  return row;
}

import { and, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { advances, branches, leaveRequests, payroll, staff, staffAttendance } from "@/db/schema";
import { payrollNet } from "./math";
import { parseRsAmount } from "./money";
import { type CurrentUser } from "./auth";
import { isBranchScoped } from "./scope";
import { logAudit } from "./audit";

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
 * (oldest first).
 *
 * C6 (v9) — the old code had no transaction, never touched advances on
 * a re-run, and accepted any deduction:
 *  - ONE transaction: payroll row + advances + audit commit together.
 *  - N8 (v11): recovery is DERIVED from ALL payroll rows — after
 *    every run, advances.recovered is reset and re-applied from the
 *    sum of every month's advanceDeduction (oldest first). A re-run
 *    with 0 therefore pays full salary AND leaves other months'
 *    recovery intact; a legacy v8 row that deducted without marking
 *    recovery now counts toward recovery like any other row.
 *  - REJECTED, never clamped: a deduction larger than the outstanding
 *    advance, or deductions that would push net below zero. (The old
 *    code accepted deducting Rs 20,000 when only Rs 5,000 was owed,
 *    and payrollNet's floor(0) silently hid a negative net.)
 *  - Negative / fractional deductions are rejected, not floored away.
 */
export async function runPayroll(db: Db, schoolId: number, input: RunPayrollInput, actor?: CurrentUser | null) {
  const m = /^(\d{4})-(\d{2})$/.exec(input.month);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) {
    throw new PayrollError("مہینہ YYYY-MM کی شکل میں لکھیں (مہینہ 01–12)۔", 400);
  }
  const member = await loadSchoolStaff(db, input.staffId, schoolId, actor);
  if (!member) throw new PayrollError("عملہ نہیں ملا۔", 404);
  const parseDeduction = (value: number | undefined, label: string) => {
    const n = value ?? 0;
    if (!Number.isInteger(n) || n < 0) {
      throw new PayrollError(`${label} درست نہیں ہے — صفر یا مثبت پورا عدد لکھیں۔`, 400);
    }
    return n;
  };
  const absentDeduction = parseDeduction(input.absentDeduction, "غیر حاضری کی کٹوتی");
  const advanceDeduction = parseDeduction(input.advanceDeduction, "ایڈوانس کی کٹوتی");
  if (absentDeduction + advanceDeduction > member.salary) {
    throw new PayrollError(
      `کٹوتی تنخواہ (Rs ${member.salary.toLocaleString("en-PK")}) سے زیادہ نہیں ہو سکتی۔`,
      400,
    );
  }
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(payroll)
      .where(and(eq(payroll.staffId, input.staffId), eq(payroll.month, input.month)))
      .for("update")
      .limit(1);
    // Lock the advances before reading what is still owed — the
    // outstanding total is re-read inside this transaction, so two
    // concurrent runs cannot deduct the same advance twice.
    const open = await tx
      .select()
      .from(advances)
      .where(and(eq(advances.staffId, input.staffId), eq(advances.schoolId, schoolId)))
      .for("update");
    // N8 (v11): recovery is DERIVED from ALL payroll rows, never
    // toggled from one month's run. The old code reversed THIS month's
    // stored advanceDeduction from advances.recovered — but a v8 row
    // could have deducted salary WITHOUT marking recovery, so the
    // reversal ate ANOTHER month's recovery (re-running a legacy
    // month un-marked what a later month had recovered). Now the
    // payroll rows are the source of truth: total recovered across
    // all months = sum of every payroll row's advanceDeduction,
    // re-applied oldest-first after every run.
    const allRows = await tx
      .select()
      .from(payroll)
      .where(and(eq(payroll.staffId, input.staffId), eq(payroll.schoolId, schoolId)));
    const otherMonthsDeducted = allRows
      .filter((r) => r.month !== input.month)
      .reduce((s, r) => s + r.advanceDeduction, 0);
    const totalAdvanceAmounts = open.reduce((s, a) => s + a.amount, 0);
    const available = totalAdvanceAmounts - otherMonthsDeducted;
    if (advanceDeduction > available) {
      throw new PayrollError(
        `ایڈوانس کی کٹوتی بقایا ایڈوانس (Rs ${available.toLocaleString("en-PK")}) سے زیادہ نہیں ہو سکتی۔`,
        400,
      );
    }
    const net = payrollNet(member.salary, absentDeduction, advanceDeduction);
    let payrollId: number;
    if (existing) {
      await tx
        .update(payroll)
        .set({ baseSalary: member.salary, absentDeduction, advanceDeduction, netPay: net })
        .where(eq(payroll.id, existing.id));
      payrollId = existing.id;
    } else {
      const [row] = await tx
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
      payrollId = row.id;
    }
    // Recalculate recovery from ALL payroll rows for this staff
    // member (this month's new value included): reset every advance
    // to unrecovered, then re-apply the total oldest-first. A legacy
    // v8 row that deducted without marking now counts toward recovery
    // exactly like a v9 row — the state self-heals instead of
    // un-marking another month.
    const totalDeducted = otherMonthsDeducted + advanceDeduction;
    for (const adv of open) {
      if (adv.recovered !== 0) {
        await tx.update(advances).set({ recovered: 0 }).where(eq(advances.id, adv.id));
        adv.recovered = 0;
      }
    }
    let remaining = totalDeducted;
    if (remaining > 0) {
      for (const adv of [...open].sort((a, b) => a.id - b.id)) {
        if (remaining <= 0) break;
        const owed = adv.amount - adv.recovered;
        if (owed <= 0) continue;
        const take = Math.min(owed, remaining);
        await tx
          .update(advances)
          .set({ recovered: adv.recovered + take })
          .where(eq(advances.id, adv.id));
        adv.recovered += take;
        remaining -= take;
      }
      // Normally unreachable (the check above already proved the
      // total is available). It fires only on a legacy inconsistent
      // state where other months' rows already deduct more than the
      // advances total. Fail loudly instead of recording a deduction
      // the advances do not show.
      if (remaining > 0) {
        throw new PayrollError("ایڈوانس کی کٹوتی پوری نہیں ہو سکی — بقایا ایڈوانس کم ہے۔", 409);
      }
    }
    if (actor) {
      await logAudit(tx, {
        schoolId,
        actor: { kind: "user", user: actor },
        action: "payroll_run",
        entityType: "payroll",
        entityId: payrollId,
        detail:
          `تنخواہ ${member.name} — ${input.month} — بنیادی Rs ${member.salary.toLocaleString("en-PK")}` +
          `${absentDeduction > 0 ? `، غیر حاضری کٹوتی Rs ${absentDeduction.toLocaleString("en-PK")}` : ""}` +
          `${advanceDeduction > 0 ? `، ایڈوانس کٹوتی Rs ${advanceDeduction.toLocaleString("en-PK")}` : ""}` +
          ` — خالص Rs ${net.toLocaleString("en-PK")}${existing ? " (دوبارہ چلائی گئی)" : ""}`,
      });
    }
    return { payrollId, netPay: net, updated: !!existing };
  });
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

/**
 * C4 (v9): delete a staff member. Refused while they have ANY
 * financial history — advances, payroll rows or leave requests —
 * because deleting them used to cascade-erase it all (the FKs are now
 * RESTRICT in migration 0005 as the backstop). There is no staff
 * status/archived column yet, so a staff member with history stays in
 * the list; the follow-up is an `active` flag + UI (see v9 report).
 * A staff member with no history is deleted, audited, in one
 * transaction. (Staff attendance rows still cascade from
 * staff_attendance — that FK lives in another worker's schema file;
 * see v9 report.)
 */
export async function deleteStaff(
  db: Db,
  schoolId: number,
  staffId: number,
  actor?: CurrentUser | null,
) {
  const member = await loadSchoolStaff(db, staffId, schoolId, actor);
  if (!member) throw new PayrollError("عملہ نہیں ملا۔", 404);
  const [adv] = await db
    .select({ id: advances.id })
    .from(advances)
    .where(and(eq(advances.staffId, staffId), eq(advances.schoolId, schoolId)))
    .limit(1);
  if (adv) {
    throw new PayrollError("اس عملے کے ایڈوانس کا ریکارڈ موجود ہے — حذف نہیں ہو سکتا۔", 409);
  }
  const [pay] = await db
    .select({ id: payroll.id })
    .from(payroll)
    .where(and(eq(payroll.staffId, staffId), eq(payroll.schoolId, schoolId)))
    .limit(1);
  if (pay) {
    throw new PayrollError("اس عملے کی تنخواہ کا ریکارڈ موجود ہے — حذف نہیں ہو سکتا۔", 409);
  }
  const [leave] = await db
    .select({ id: leaveRequests.id })
    .from(leaveRequests)
    .where(and(eq(leaveRequests.staffId, staffId), eq(leaveRequests.schoolId, schoolId)))
    .limit(1);
  if (leave) {
    throw new PayrollError("اس عملے کی چھٹی کا ریکارڈ موجود ہے — حذف نہیں ہو سکتا۔", 409);
  }
  // 0006 (v9, coordinator merge): staff attendance drives payroll
  // deductions — it is history too, and its FK is RESTRICT now.
  const [att] = await db
    .select({ id: staffAttendance.id })
    .from(staffAttendance)
    .where(and(eq(staffAttendance.staffId, staffId), eq(staffAttendance.schoolId, schoolId)))
    .limit(1);
  if (att) {
    throw new PayrollError("اس عملے کی حاضری کا ریکارڈ موجود ہے — حذف نہیں ہو سکتا۔", 409);
  }
  await db.transaction(async (tx) => {
    await tx.delete(staff).where(eq(staff.id, staffId));
    if (actor) {
      await logAudit(tx, {
        schoolId,
        actor: { kind: "user", user: actor },
        action: "staff_deleted",
        entityType: "staff",
        entityId: staffId,
        detail: `عملہ "${member.name}" حذف کر دیا گیا`,
      });
    }
  });
  return { staffId };
}

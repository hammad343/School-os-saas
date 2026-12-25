import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../../forbidden";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";

export const dynamic = "force-dynamic";
import { and, desc, eq } from "drizzle-orm";
import { advances, leaveRequests, payroll, staff, staffAttendance } from "@/db/schema";
import { attendanceUr, formatRs } from "@/lib/format";
import { notFound } from "next/navigation";

const LEAVE_TYPE_KEYS: Record<string, string> = {
  casual: "payroll.leaveCasual",
  sick: "payroll.leaveSick",
  annual: "payroll.leaveAnnual",
};

const LEAVE_STATUS_KEYS: Record<string, string> = {
  pending: "payroll.leavePending",
  approved: "payroll.leaveApproved",
  rejected: "payroll.leaveRejected",
};

export default async function PayrollStaffPage({ params }: { params: Promise<{ staffId: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // P0: payroll detail is principal / admin ONLY.
  if (!["principal", "admin"].includes(user.role)) return <Forbidden />;
  const lang = await getLang();
  const t = getT(lang);
  const id = Number((await params).staffId);
  const db = getDb();
  const [member] = await db.select().from(staff).where(and(eq(staff.id, id), eq(staff.schoolId, user.schoolId))).limit(1);
  if (!member) notFound();
  const [rows, advs, leaves, att] = await Promise.all([
    db.select().from(payroll).where(and(eq(payroll.schoolId, user.schoolId), eq(payroll.staffId, id))).orderBy(desc(payroll.month)),
    db.select().from(advances).where(and(eq(advances.schoolId, user.schoolId), eq(advances.staffId, id))),
    db.select().from(leaveRequests).where(and(eq(leaveRequests.schoolId, user.schoolId), eq(leaveRequests.staffId, id))),
    db.select().from(staffAttendance).where(and(eq(staffAttendance.schoolId, user.schoolId), eq(staffAttendance.staffId, id))).orderBy(desc(staffAttendance.date)),
  ]);
  return (
    <div className="space-y-4">
      <h1 className="page-title">{member.name}</h1>
      <p className="text-slate-600">{member.jobTitle} — {formatRs(member.salary)} {t("payroll.perMonth")}</p>
      <div className="card">
        <h2 className="mb-2 text-lg font-bold">{t("payroll.payrollHistory")}</h2>
        {rows.length === 0 ? <p className="text-slate-500">{t("payroll.noPayrollHistory")}</p> : (
          <ul className="space-y-1 text-sm">
            {rows.map((r) => (
              <li key={r.id}>{r.month} — {t("payroll.baseLabel")} {formatRs(r.baseSalary)}{t("payroll.listSep")}{t("payroll.deductionLabel")} {formatRs(r.absentDeduction + r.advanceDeduction)}{t("payroll.listSep")}{t("payroll.netLabel")} {formatRs(r.netPay)} — {r.paidAt ? t("payroll.statusPaid") : t("payroll.statusDue")}</li>
            ))}
          </ul>
        )}
      </div>
      <div className="card">
        <h2 className="mb-2 text-lg font-bold">{t("payroll.advances")}</h2>
        {advs.length === 0 ? <p className="text-slate-500">{t("payroll.noAdvancesShort")}</p> : (
          <ul className="space-y-1 text-sm">
            {advs.map((a) => (<li key={a.id}>{formatRs(a.amount)} — {a.date} — {a.recovered ? t("payroll.advanceRecovered") : t("payroll.statusDue")}</li>))}
          </ul>
        )}
      </div>
      <div className="card">
        <h2 className="mb-2 text-lg font-bold">{t("payroll.attendance")}</h2>
        {att.length === 0 ? <p className="text-slate-500">{t("payroll.noAttendance")}</p> : (
          <ul className="space-y-1 text-sm">
            {att.slice(0, 30).map((a) => (<li key={a.id}>{a.date} — {attendanceUr(a.status, lang)}</li>))}
          </ul>
        )}
      </div>
      <div className="card">
        <h2 className="mb-2 text-lg font-bold">{t("payroll.leaves")}</h2>
        {leaves.length === 0 ? <p className="text-slate-500">{t("payroll.noLeaves")}</p> : (
          <ul className="space-y-1 text-sm">
            {leaves.map((l) => (<li key={l.id}>{t(LEAVE_TYPE_KEYS[l.type] ?? "payroll.leaveCasual")} — {t("payroll.leaveDates", { from: l.fromDate, to: l.toDate })} — {t(LEAVE_STATUS_KEYS[l.status] ?? "payroll.leavePending")}</li>))}
          </ul>
        )}
      </div>
    </div>
  );
}

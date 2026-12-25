import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../forbidden";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";

export const dynamic = "force-dynamic";
import { desc, eq } from "drizzle-orm";
import { advances, leaveRequests, payroll, staff } from "@/db/schema";
import { formatRs } from "@/lib/format";
import { currentMonthForSchool } from "@/lib/dates";
import { ApiForm } from "../forms";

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

export default async function PayrollPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // P0: payroll is principal / admin ONLY.
  if (!["principal", "admin"].includes(user.role)) return <Forbidden />;
  const lang = await getLang();
  const t = getT(lang);
  const db = getDb();
  const month = (await searchParams).month ?? (await currentMonthForSchool(db, user.schoolId));
  const [rows, allStaff, advs, leaves] = await Promise.all([
    db.select().from(payroll).where(eq(payroll.schoolId, user.schoolId)).orderBy(desc(payroll.month)),
    db.select().from(staff).where(eq(staff.schoolId, user.schoolId)),
    db.select().from(advances).where(eq(advances.schoolId, user.schoolId)),
    db.select().from(leaveRequests).where(eq(leaveRequests.schoolId, user.schoolId)),
  ]);
  const monthRows = rows.filter((r) => r.month === month);
  const staffById = new Map(allStaff.map((s) => [s.id, s]));
  const staffOptions = allStaff.map((s) => ({ value: String(s.id), label: s.name }));

  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("payroll.title")}</h1>
      <form method="get" className="card flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">{t("payroll.month")}</span>
          <input type="month" name="month" defaultValue={month} className="field" />
        </label>
        <button type="submit" className="btn btn-secondary">{t("payroll.show")}</button>
      </form>
      <div className="card overflow-x-auto">
        {monthRows.length === 0 ? (
          <p className="text-slate-500">{t("payroll.noPayroll", { month })}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-start">
                <th className="py-2">{t("payroll.colStaff")}</th>
                <th className="py-2">{t("payroll.colBase")}</th>
                <th className="py-2">{t("payroll.colAbsentDeduction")}</th>
                <th className="py-2">{t("payroll.colAdvanceDeduction")}</th>
                <th className="py-2">{t("payroll.colNet")}</th>
                <th className="py-2">{t("payroll.colStatus")}</th>
              </tr>
            </thead>
            <tbody>
              {monthRows.map((r) => (
                <tr key={r.id} className="border-b last:border-0">
                  <td className="py-2 font-semibold">{staffById.get(r.staffId)?.name ?? r.staffId}</td>
                  <td className="py-2">{formatRs(r.baseSalary)}</td>
                  <td className="py-2">{formatRs(r.absentDeduction)}</td>
                  <td className="py-2">{formatRs(r.advanceDeduction)}</td>
                  <td className="py-2 font-bold">{formatRs(r.netPay)}</td>
                  <td className="py-2">{r.paidAt ? t("payroll.statusPaid") : t("payroll.statusDue")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {(user.role === "principal" || user.role === "admin") && (
        <>
          <ApiForm
            title={t("payroll.runTitle", { month })}
            action="/api/payroll"
            submitLabel={t("payroll.run")}
            fields={[
              { name: "staffId", label: t("payroll.colStaff"), type: "select", required: true, options: staffOptions },
              { name: "month", label: t("payroll.month"), type: "month", required: true, defaultValue: month },
              { name: "absentDeduction", label: t("payroll.absentDeductionRs"), type: "number" },
              { name: "advanceDeduction", label: t("payroll.advanceDeductionRs"), type: "number" },
            ]}
          />
          <ApiForm
            title={t("payroll.giveAdvance")}
            action="/api/payroll/advances"
            submitLabel={t("payroll.giveAdvance")}
            fields={[
              { name: "staffId", label: t("payroll.colStaff"), type: "select", required: true, options: staffOptions },
              { name: "amount", label: t("payroll.amountRs"), type: "number", required: true },
              { name: "date", label: t("payroll.date"), type: "date", required: true },
            ]}
          />
          <ApiForm
            title={t("payroll.leaveRequest")}
            action="/api/payroll/leave"
            submitLabel={t("payroll.submitLeave")}
            fields={[
              { name: "staffId", label: t("payroll.colStaff"), type: "select", required: true, options: staffOptions },
              { name: "type", label: t("payroll.leaveType"), type: "select", required: true, options: [
                { value: "casual", label: t("payroll.leaveCasual") },
                { value: "sick", label: t("payroll.leaveSick") },
                { value: "annual", label: t("payroll.leaveAnnual") },
              ] },
              { name: "fromDate", label: t("payroll.from"), type: "date", required: true },
              { name: "toDate", label: t("payroll.to"), type: "date", required: true },
              { name: "reason", label: t("payroll.reason") },
            ]}
          />
        </>
      )}
      <div className="card">
        <h2 className="mb-2 text-lg font-bold">{t("payroll.advances")}</h2>
        {advs.length === 0 ? <p className="text-slate-500">{t("payroll.noAdvances")}</p> : (
          <ul className="space-y-1 text-sm">
            {advs.map((a) => (
              <li key={a.id}>{staffById.get(a.staffId)?.name ?? a.staffId} — {formatRs(a.amount)} — {a.date} — {a.recovered ? t("payroll.advanceRecovered") : t("payroll.statusDue")}</li>
            ))}
          </ul>
        )}
      </div>
      <div className="card">
        <h2 className="mb-2 text-lg font-bold">{t("payroll.leaveRequests")}</h2>
        {leaves.length === 0 ? <p className="text-slate-500">{t("payroll.noLeaveRequests")}</p> : (
          <ul className="space-y-1 text-sm">
            {leaves.map((l) => (
              <li key={l.id}>{staffById.get(l.staffId)?.name ?? l.staffId} — {t(LEAVE_TYPE_KEYS[l.type] ?? "payroll.leaveCasual")} — {t("payroll.leaveDates", { from: l.fromDate, to: l.toDate })} — {t(LEAVE_STATUS_KEYS[l.status] ?? "payroll.leavePending")}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

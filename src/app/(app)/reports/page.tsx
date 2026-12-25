import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";

export const dynamic = "force-dynamic";
import { scopedReport } from "@/lib/reports";
import { formatRs } from "@/lib/format";
import { currentMonthForSchool } from "@/lib/dates";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";

export default async function ReportsPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const month = (await searchParams).month ?? (await currentMonthForSchool(getDb(), user.schoolId));
  // P0: role-scoped (see lib/reports.ts scopedReport) — a teacher sees
  // only assigned classes, a parent only linked children, and neither
  // sees payroll / expenses / staff counts.
  const report = await scopedReport(getDb(), user, month);
  const fees = report.fees as { billed: number; collected: number; outstanding: number; collectedAllTime: number };
  const attendance = report.attendance as { percent: number; counted: number; flagged: boolean };
  const payrollR = report.payroll as { monthTotal: number; rows: number } | null;
  const expenses = report.expenses as { total: number; rows: number } | null;
  const studentsR = report.students as { total: number; active: number };
  const staffR = report.staff as number | null;

  const lang = await getLang();
  const t = getT(lang);

  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("reports.title", { month })}</h1>
      <form method="get" className="card flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">{t("common.month")}</span>
          <input type="month" name="month" defaultValue={month} className="field" />
        </label>
        <button type="submit" className="btn btn-secondary">{t("reports.show")}</button>
      </form>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="card"><h2 className="font-bold">{t("reports.students")}</h2><p>{t("reports.studentsLine", { total: studentsR.total, active: studentsR.active })}</p>{staffR !== null && <p>{t("reports.staffLine", { count: staffR })}</p>}</div>
        <div className="card"><h2 className="font-bold">{t("reports.fees")}</h2><p>{t("reports.feesLine", { billed: formatRs(fees.billed), collected: formatRs(fees.collected), outstanding: formatRs(fees.outstanding) })}</p><p>{t("reports.collectedAllTime", { amount: formatRs(fees.collectedAllTime) })}</p></div>
        <div className="card"><h2 className="font-bold">{t("reports.attendance")}</h2><p>{t("reports.attendanceLine", { percent: attendance.percent, counted: attendance.counted, flag: t(attendance.flagged ? "reports.belowThreshold" : "reports.atOrAbove") })}</p></div>
        {(payrollR || expenses) && (
          <div className="card"><h2 className="font-bold">{t("reports.payrollExpenses")}</h2>{payrollR && <p>{t("reports.payrollLine", { total: formatRs(payrollR.monthTotal), rows: payrollR.rows })}</p>}{expenses && <p>{t("reports.expensesLine", { total: formatRs(expenses.total), rows: expenses.rows })}</p>}</div>
        )}
      </div>
      <p className="text-sm text-slate-500">{t("reports.attendanceNote")}</p>
    </div>
  );
}

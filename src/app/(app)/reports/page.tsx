import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";

export const dynamic = "force-dynamic";
import { scopedReport } from "@/lib/reports";
import { formatRs } from "@/lib/format";
import { currentMonthForSchool } from "@/lib/dates";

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

  return (
    <div className="space-y-4">
      <h1 className="page-title">رپورٹس — {month}</h1>
      <form method="get" className="card flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">مہینہ</span>
          <input type="month" name="month" defaultValue={month} className="field" />
        </label>
        <button type="submit" className="btn btn-secondary">دکھائیں</button>
      </form>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="card"><h2 className="font-bold">طلبہ</h2><p>کل {studentsR.total} — فعال {studentsR.active}</p>{staffR !== null && <p>عملہ: {staffR}</p>}</div>
        <div className="card"><h2 className="font-bold">فیس</h2><p>بل {formatRs(fees.billed)} — وصول {formatRs(fees.collected)} — بقایا {formatRs(fees.outstanding)}</p><p>کل وصول (اب تک): {formatRs(fees.collectedAllTime)}</p></div>
        <div className="card"><h2 className="font-bold">حاضری</h2><p>{attendance.percent}% — {attendance.counted} دن گنے گئے — {attendance.flagged ? "75% سے نیچے" : "75% یا اوپر"}</p></div>
        {(payrollR || expenses) && (
          <div className="card"><h2 className="font-bold">تنخواہ اور اخراجات</h2>{payrollR && <p>تنخواہ {formatRs(payrollR.monthTotal)} ({payrollR.rows} عملہ)</p>}{expenses && <p>اخراجات {formatRs(expenses.total)} ({expenses.rows} اندراج)</p>}</div>
        )}
      </div>
      <p className="text-sm text-slate-500">حاضری 75% کی حد: بالکل 75% والا طالب علم نشان زد نہیں ہوتا، اس سے نیچے والا ہوتا ہے۔</p>
    </div>
  );
}

import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { schools } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { roleUr, formatRs } from "@/lib/format";
import { formatHijri } from "@/lib/dates";
import { scopedReport } from "@/lib/reports";
import { listNotices } from "@/lib/notices";
import { currentMonthForSchool, todayForSchool } from "@/lib/dates";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";
import AppShell from "./(app)/AppShell";
import { appNav } from "./(app)/nav";

// Dashboard depends on the session + the database — never prerender it
// at build time (there is no DATABASE_URL then, and each deploy has its own).
export const dynamic = "force-dynamic";

/**
 * Dashboard — counts for this school only (spec §2). No global setup
 * gate: a fresh deployment with zero schools is fine. No school session
 * → /login.
 */
export default async function HomePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const db = getDb();
  const [school] = await db.select().from(schools).where(eq(schools.id, user.schoolId)).limit(1);
  const month = await currentMonthForSchool(db, user.schoolId);
  // P0: the dashboard used to call managementReport for EVERY role — a
  // parent saw whole-school fees, payroll totals and expenses.
  const report = await scopedReport(db, user, month);
  const notices = await listNotices(db, user);
  const today = await todayForSchool(db, user.schoolId);

  // School v10: the settings label is translated here, mirroring
  // (app)/layout.tsx.
  const lang = await getLang();
  const t = getT(lang);
  const settingsLabel =
    user.role === "principal" || user.role === "admin" ? t("nav.settings") : t("nav.settingsPin");

  return (
    <AppShell
      nav={appNav(user.role, settingsLabel, lang)}
      userName={user.name}
      roleUr={roleUr(user.role, lang)}
      schoolName={school?.name ?? t("auth.appName")}
    >
      <h1 className="page-title mb-1">{school?.name ?? t("auth.appName")}</h1>
      <p className="mb-4 text-sm text-slate-500">
        {today} · {formatHijri(today, lang)}
      </p>

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="card">
          <p className="text-sm text-slate-500">{t("dashboard.studentsActive")}</p>
          <p className="text-2xl font-bold">{report.students.active}</p>
        </div>
        <div className="card">
          <p className="text-sm text-slate-500">{t("dashboard.feesCollected", { month })}</p>
          <p className="text-2xl font-bold">{formatRs(report.fees.collected)}</p>
        </div>
        <div className="card">
          <p className="text-sm text-slate-500">{t("dashboard.feesOutstanding", { month })}</p>
          <p className="text-2xl font-bold">{formatRs(report.fees.outstanding)}</p>
        </div>
        <div className="card">
          <p className="text-sm text-slate-500">{t("dashboard.attendancePct")}</p>
          <p className="text-2xl font-bold">{report.attendance.percent}%</p>
        </div>
      </div>

      {(report.payroll || report.expenses) && (
        <div className="mb-4 grid gap-3 sm:grid-cols-2">
          {report.payroll && (
            <div className="card">
              <h2 className="mb-2 text-lg font-bold">{t("dashboard.payroll", { month })}</h2>
              <p>{t("dashboard.payrollTotal", { amount: formatRs(report.payroll.monthTotal) })}</p>
              <p>{t("dashboard.staffCount", { count: report.staff ?? "" })}</p>
            </div>
          )}
          {report.expenses && (
            <div className="card">
              <h2 className="mb-2 text-lg font-bold">{t("dashboard.expenses")}</h2>
              <p>{t("dashboard.expensesTotal", { amount: formatRs(report.expenses.total) })}</p>
              <p>{t("dashboard.expensesRows", { count: report.expenses.rows })}</p>
            </div>
          )}
        </div>
      )}

      <div className="card">
        <h2 className="mb-2 text-lg font-bold">{t("dashboard.notices")}</h2>
        {notices.length === 0 ? (
          <p className="text-slate-500">{t("dashboard.noNotices")}</p>
        ) : (
          <ul className="space-y-2">
            {notices.slice(0, 5).map((n) => (
              <li key={n.id} className="border-b border-slate-100 pb-2 last:border-0">
                <p className="font-semibold">{n.title}</p>
                <p className="text-sm text-slate-600">{n.text}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </AppShell>
  );
}

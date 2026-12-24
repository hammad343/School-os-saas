import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../forbidden";

export const dynamic = "force-dynamic";
import { desc, eq } from "drizzle-orm";
import { advances, leaveRequests, payroll, staff } from "@/db/schema";
import { formatRs } from "@/lib/format";
import { currentMonthForSchool } from "@/lib/dates";
import { ApiForm } from "../forms";

export default async function PayrollPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // P0: payroll is principal / admin ONLY.
  if (!["principal", "admin"].includes(user.role)) return <Forbidden />;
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
      <h1 className="page-title">تنخواہ</h1>
      <form method="get" className="card flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">مہینہ</span>
          <input type="month" name="month" defaultValue={month} className="field" />
        </label>
        <button type="submit" className="btn btn-secondary">دکھائیں</button>
      </form>
      <div className="card overflow-x-auto">
        {monthRows.length === 0 ? (
          <p className="text-slate-500">{month} کی تنخواہ ابھی نہیں چلائی گئی — نیچے سے چلائیں۔</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-right">
                <th className="py-2">عملہ</th>
                <th className="py-2">بنیادی</th>
                <th className="py-2">کٹوتی (غیر حاضری)</th>
                <th className="py-2">ایڈوانس کٹوتی</th>
                <th className="py-2">خالص</th>
                <th className="py-2">حالت</th>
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
                  <td className="py-2">{r.paidAt ? "ادا" : "باقی"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {(user.role === "principal" || user.role === "admin") && (
        <>
          <ApiForm
            title={`${month} کی تنخواہ چلائیں`}
            action="/api/payroll"
            submitLabel="تنخواہ چلائیں"
            fields={[
              { name: "staffId", label: "عملہ", type: "select", required: true, options: staffOptions },
              { name: "month", label: "مہینہ", type: "month", required: true, defaultValue: month },
              { name: "absentDeduction", label: "غیر حاضری کٹوتی (روپے)", type: "number" },
              { name: "advanceDeduction", label: "ایڈوانس کٹوتی (روپے)", type: "number" },
            ]}
          />
          <ApiForm
            title="ایڈوانس دیں"
            action="/api/payroll/advances"
            submitLabel="ایڈوانس دیں"
            fields={[
              { name: "staffId", label: "عملہ", type: "select", required: true, options: staffOptions },
              { name: "amount", label: "رقم (روپے)", type: "number", required: true },
              { name: "date", label: "تاریخ", type: "date", required: true },
            ]}
          />
          <ApiForm
            title="چھٹی کی درخواست"
            action="/api/payroll/leave"
            submitLabel="درخواست جمع کریں"
            fields={[
              { name: "staffId", label: "عملہ", type: "select", required: true, options: staffOptions },
              { name: "type", label: "قسم", type: "select", required: true, options: [
                { value: "casual", label: "کیشول" },
                { value: "sick", label: "بیماری" },
                { value: "annual", label: "سالانہ" },
              ] },
              { name: "fromDate", label: "سے", type: "date", required: true },
              { name: "toDate", label: "تک", type: "date", required: true },
              { name: "reason", label: "وجہ" },
            ]}
          />
        </>
      )}
      <div className="card">
        <h2 className="mb-2 text-lg font-bold">ایڈوانس</h2>
        {advs.length === 0 ? <p className="text-slate-500">کوئی ایڈوانس نہیں ہے۔</p> : (
          <ul className="space-y-1 text-sm">
            {advs.map((a) => (
              <li key={a.id}>{staffById.get(a.staffId)?.name ?? a.staffId} — {formatRs(a.amount)} — {a.date} — {a.recovered ? "واپس" : "باقی"}</li>
            ))}
          </ul>
        )}
      </div>
      <div className="card">
        <h2 className="mb-2 text-lg font-bold">چھٹی کی درخواستیں</h2>
        {leaves.length === 0 ? <p className="text-slate-500">کوئی درخواست نہیں ہے۔</p> : (
          <ul className="space-y-1 text-sm">
            {leaves.map((l) => (
              <li key={l.id}>{staffById.get(l.staffId)?.name ?? l.staffId} — {l.type} — {l.fromDate} سے {l.toDate} — {l.status}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

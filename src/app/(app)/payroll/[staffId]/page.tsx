import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../../forbidden";

export const dynamic = "force-dynamic";
import { and, desc, eq } from "drizzle-orm";
import { advances, leaveRequests, payroll, staff, staffAttendance } from "@/db/schema";
import { formatRs } from "@/lib/format";
import { notFound } from "next/navigation";

export default async function PayrollStaffPage({ params }: { params: Promise<{ staffId: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // P0: payroll detail is principal / admin ONLY.
  if (!["principal", "admin"].includes(user.role)) return <Forbidden />;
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
      <p className="text-slate-600">{member.jobTitle} — {formatRs(member.salary)} ماہانہ</p>
      <div className="card">
        <h2 className="mb-2 text-lg font-bold">تنخواہ کی تاریخ</h2>
        {rows.length === 0 ? <p className="text-slate-500">ابھی کوئی تنخواہ نہیں چلی۔</p> : (
          <ul className="space-y-1 text-sm">
            {rows.map((r) => (
              <li key={r.id}>{r.month} — بنیادی {formatRs(r.baseSalary)}، کٹوتی {formatRs(r.absentDeduction + r.advanceDeduction)}، خالص {formatRs(r.netPay)} — {r.paidAt ? "ادا" : "باقی"}</li>
            ))}
          </ul>
        )}
      </div>
      <div className="card">
        <h2 className="mb-2 text-lg font-bold">ایڈوانس</h2>
        {advs.length === 0 ? <p className="text-slate-500">کوئی ایڈوانس نہیں۔</p> : (
          <ul className="space-y-1 text-sm">
            {advs.map((a) => (<li key={a.id}>{formatRs(a.amount)} — {a.date} — {a.recovered ? "واپس" : "باقی"}</li>))}
          </ul>
        )}
      </div>
      <div className="card">
        <h2 className="mb-2 text-lg font-bold">حاضری</h2>
        {att.length === 0 ? <p className="text-slate-500">کوئی حاضری درج نہیں۔</p> : (
          <ul className="space-y-1 text-sm">
            {att.slice(0, 30).map((a) => (<li key={a.id}>{a.date} — {a.status}</li>))}
          </ul>
        )}
      </div>
      <div className="card">
        <h2 className="mb-2 text-lg font-bold">چھٹیاں</h2>
        {leaves.length === 0 ? <p className="text-slate-500">کوئی چھٹی نہیں۔</p> : (
          <ul className="space-y-1 text-sm">
            {leaves.map((l) => (<li key={l.id}>{l.type} — {l.fromDate} سے {l.toDate} — {l.status}</li>))}
          </ul>
        )}
      </div>
    </div>
  );
}

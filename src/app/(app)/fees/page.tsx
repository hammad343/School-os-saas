import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { visibleStudentIds } from "@/lib/scope";

export const dynamic = "force-dynamic";
import { eq } from "drizzle-orm";
import { classes, feeBills, students } from "@/db/schema";
import { formatRs } from "@/lib/format";
import { currentMonthForSchool } from "@/lib/dates";
import { ApiForm } from "../forms";
import { PayForm } from "./PayForm";

export default async function FeesPage({ searchParams }: { searchParams: Promise<{ month?: string; pay?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const db = getDb();
  const params = await searchParams;
  const month = params.month ?? (await currentMonthForSchool(db, user.schoolId));
  // P0: the old page loaded ALL bills + ALL students for every role —
  // a parent saw every family's bills. Teacher: assigned classes only;
  // parent: linked children only.
  const allBills = await db.select().from(feeBills).where(eq(feeBills.schoolId, user.schoolId));
  const ids = await visibleStudentIds(db, user);
  const bills = ids === null ? allBills : allBills.filter((b) => ids.includes(b.studentId));
  const monthBills = bills.filter((b) => b.month === month);
  const allStudents = await db.select().from(students).where(eq(students.schoolId, user.schoolId));
  const visibleStudents = ids === null ? allStudents : allStudents.filter((s) => ids.includes(s.id));
  const studentById = new Map(visibleStudents.map((s) => [s.id, s]));
  const allClasses = await db.select().from(classes).where(eq(classes.schoolId, user.schoolId));
  const classById = new Map(allClasses.map((c) => [c.id, c]));
  // C2 (v9): the bill to pay is picked from the row below (its "Pay"
  // button passes b.id) — never typed by hand. The old free ID field
  // invited typing the challan digits, which land on another student's
  // bill (challan numbers restart per school, bill IDs do not).
  const canPay = user.role === "principal" || user.role === "admin" || user.role === "accountant";
  const payId = params.pay ? Number(params.pay) : NaN;
  const payBillRow = Number.isInteger(payId) ? monthBills.find((b) => b.id === payId) ?? null : null;
  const payStudent = payBillRow ? studentById.get(payBillRow.studentId) : undefined;
  const payTarget =
    canPay && payBillRow && !payBillRow.voidedAt && payBillRow.status !== "carried" && payBillRow.totalAmount - payBillRow.amountPaid > 0
      ? {
          id: payBillRow.id,
          studentName: payStudent?.name ?? String(payBillRow.studentId),
          challanNo: payBillRow.challanNo,
          remaining: payBillRow.totalAmount - payBillRow.amountPaid,
        }
      : null;

  return (
    <div className="space-y-4">
      <h1 className="page-title">فیس</h1>
      <p className="text-sm text-slate-600">App khud paisay nahi leti — yahan payment record hoti hai, gateway nahi hai.</p>
      <form method="get" className="card flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">مہینہ</span>
          <input type="month" name="month" defaultValue={month} className="field" />
        </label>
        <button type="submit" className="btn btn-secondary">دکھائیں</button>
        <a href="/fees/heads" className="btn btn-secondary">فیس ہیڈز</a>
        <a href={`/fees/defaulters?month=${month}`} className="btn btn-secondary">بقایا دار (Defaulters)</a>
      </form>

      <div className="card overflow-x-auto">
        {monthBills.length === 0 ? (
          <p className="text-slate-500">{month} کے کوئی بل نہیں ہیں — نیچے سے بل بنائیں۔</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-right">
                <th className="py-2">چالان</th>
                <th className="py-2">طالب علم</th>
                <th className="py-2">کل</th>
                <th className="py-2">ادا</th>
                <th className="py-2">بقایا</th>
                <th className="py-2">حالت</th>
                {canPay ? <th className="py-2">ادائیگی</th> : null}
              </tr>
            </thead>
            <tbody>
              {monthBills.map((b) => {
                const st = studentById.get(b.studentId);
                const remaining = b.totalAmount - b.amountPaid;
                return (
                  <tr key={b.id} className="border-b last:border-0">
                    <td className="py-2" dir="ltr">{b.challanNo}</td>
                    <td className="py-2">{st?.name ?? b.studentId}</td>
                    <td className="py-2">{formatRs(b.totalAmount)}</td>
                    <td className="py-2">{formatRs(b.amountPaid)}</td>
                    <td className="py-2">{formatRs(remaining)}</td>
                    <td className="py-2">
                      {b.voidedAt
                        ? "منسوخ"
                        : b.status === "paid"
                          ? "ادا"
                          : b.status === "partial"
                            ? "جزوی"
                            : b.status === "carried"
                              ? "اگلے بل میں شامل"
                              : "بقایا"}
                    </td>
                    {canPay ? (
                      <td className="py-2">
                        {!b.voidedAt && b.status !== "carried" && remaining > 0 ? (
                          <a href={`/fees?month=${month}&pay=${b.id}`} className="btn btn-secondary">ادائیگی</a>
                        ) : null}
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {(user.role === "principal" || user.role === "admin" || user.role === "accountant") && (
        <>
          <ApiForm
            title={`${month} کے بل بنائیں`}
            action="/api/fees/bills"
            submitLabel="بل بنائیں"
            fields={[
              { name: "month", label: "مہینہ", type: "month", required: true, defaultValue: month },
              { name: "fineAmount", label: "جرمانہ (فی بل)", type: "number" },
            ]}
          />
          <PayForm key={payTarget?.id ?? "none"} bill={payTarget} />
          <p className="text-sm text-slate-500">ادائیگی کے لیے اوپر کی فہرست میں بل کی قطار پر &ldquo;ادائیگی&rdquo; دبائیں — طالب علم کا نام اور بقایا رقم تصدیق کے لیے دکھائی جائے گی۔ بقایا سے زیادہ رقم مسترد ہوتی ہے۔</p>
        </>
      )}
    </div>
  );
}

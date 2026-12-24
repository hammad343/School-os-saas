import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../forbidden";

export const dynamic = "force-dynamic";
import { desc, eq } from "drizzle-orm";
import { expenses } from "@/db/schema";
import { formatRs } from "@/lib/format";
import { ApiForm } from "../forms";

export default async function ExpensesPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // P0: the kharcha register is principal / admin / accountant ONLY.
  if (!["principal", "admin", "accountant"].includes(user.role)) return <Forbidden />;
  const db = getDb();
  const rows = await db.select().from(expenses).where(eq(expenses.schoolId, user.schoolId)).orderBy(desc(expenses.date));

  return (
    <div className="space-y-4">
      <h1 className="page-title">اخراجات</h1>
      <div className="card overflow-x-auto">
        {rows.length === 0 ? (
          <p className="text-slate-500">ابھی کوئی خرچ نہیں ہے۔</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-right">
                <th className="py-2">تاریخ</th>
                <th className="py-2">زمرہ</th>
                <th className="py-2">رقم</th>
                <th className="py-2">نوٹ</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id} className="border-b last:border-0">
                  <td className="py-2">{e.date}</td>
                  <td className="py-2">{e.category}</td>
                  <td className="py-2">{formatRs(e.amount)}</td>
                  <td className="py-2">{e.note || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {(user.role === "principal" || user.role === "admin" || user.role === "accountant") && (
        <ApiForm
          title="نیا خرچ"
          action="/api/expenses"
          submitLabel="خرچ درج کریں"
          fields={[
            { name: "category", label: "زمرہ", type: "select", required: true, options: [
              { value: "bijli", label: "بجلی" },
              { value: "rent", label: "کرایہ" },
              { value: "maintenance", label: "مرمت" },
              { value: "stationery", label: "اسٹیشنری" },
              { value: "other", label: "دیگر" },
            ] },
            { name: "amount", label: "رقم (روپے)", type: "number", required: true },
            { name: "date", label: "تاریخ", type: "date", required: true },
            { name: "note", label: "نوٹ" },
            { name: "receiptRef", label: "رسید حوالہ" },
          ]}
        />
      )}
    </div>
  );
}

import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../../forbidden";

export const dynamic = "force-dynamic";
import { asc, eq } from "drizzle-orm";
import { classes, feeHeads } from "@/db/schema";
import { formatRs } from "@/lib/format";
import { ApiForm } from "../../forms";

export default async function FeeHeadsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // P0: fee heads are principal / admin / accountant only.
  if (!["principal", "admin", "accountant"].includes(user.role)) return <Forbidden />;
  const db = getDb();
  const [heads, allClasses] = await Promise.all([
    db.select().from(feeHeads).where(eq(feeHeads.schoolId, user.schoolId)).orderBy(asc(feeHeads.name)),
    db.select().from(classes).where(eq(classes.schoolId, user.schoolId)),
  ]);
  const classById = new Map(allClasses.map((c) => [c.id, `${c.name} ${c.section}`.trim()]));
  const classOptions = [{ value: "", label: "تمام کلاسیں" }, ...allClasses.map((c) => ({ value: String(c.id), label: `${c.name} ${c.section}`.trim() }))];

  return (
    <div className="space-y-4">
      <h1 className="page-title">فیس ہیڈز</h1>
      <div className="card overflow-x-auto">
        {heads.length === 0 ? (
          <p className="text-slate-500">ابھی کوئی فیس ہیڈ نہیں ہے — مثلاً ماہانہ ٹیوشن، داخلہ فیس۔</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-right">
                <th className="py-2">نام</th>
                <th className="py-2">رقم</th>
                <th className="py-2">کلاس</th>
              </tr>
            </thead>
            <tbody>
              {heads.map((h) => (
                <tr key={h.id} className="border-b last:border-0">
                  <td className="py-2 font-semibold">{h.name}</td>
                  <td className="py-2">{formatRs(h.amount)}</td>
                  <td className="py-2">{h.classId ? classById.get(h.classId) ?? "—" : "تمام کلاسیں"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {(user.role === "principal" || user.role === "admin" || user.role === "accountant") && (
        <ApiForm
          title="نیا فیس ہیڈ"
          action="/api/fees/heads"
          submitLabel="فیس ہیڈ بنائیں"
          fields={[
            { name: "name", label: "نام", required: true },
            { name: "amount", label: "رقم (روپے)", type: "number", required: true },
            { name: "classId", label: "کلاس", type: "select", options: classOptions },
          ]}
        />
      )}
    </div>
  );
}

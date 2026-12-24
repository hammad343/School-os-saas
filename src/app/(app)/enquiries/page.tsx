import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../forbidden";

export const dynamic = "force-dynamic";
import { asc, eq } from "drizzle-orm";
import { admissionEnquiries } from "@/db/schema";
import { ApiForm } from "../forms";

export default async function EnquiriesPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // P0: admission enquiries are principal / admin ONLY.
  if (!["principal", "admin"].includes(user.role)) return <Forbidden />;
  const db = getDb();
  const rows = await db.select().from(admissionEnquiries).where(eq(admissionEnquiries.schoolId, user.schoolId)).orderBy(asc(admissionEnquiries.createdAt));

  return (
    <div className="space-y-4">
      <h1 className="page-title">داخلہ درخواستیں</h1>
      <p className="text-sm text-slate-600">Public link nahi hai — form app ke andar hai.</p>
      <div className="card overflow-x-auto">
        {rows.length === 0 ? (
          <p className="text-slate-500">ابھی کوئی درخواست نہیں ہے۔</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-right">
                <th className="py-2">طالب علم</th>
                <th className="py-2">سرپرست</th>
                <th className="py-2">فون</th>
                <th className="py-2">کلاس</th>
                <th className="py-2">حالت</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id} className="border-b last:border-0">
                  <td className="py-2 font-semibold">{e.studentName}</td>
                  <td className="py-2">{e.guardianName}</td>
                  <td className="py-2" dir="ltr">{e.guardianPhone}</td>
                  <td className="py-2">{e.classApplied}</td>
                  <td className="py-2">{e.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {(user.role === "principal" || user.role === "admin") && (
        <ApiForm
          title="نئی درخواست درج کریں"
          action="/api/enquiries"
          submitLabel="درخواست درج کریں"
          fields={[
            { name: "studentName", label: "طالب علم کا نام", required: true },
            { name: "guardianName", label: "سرپرست کا نام", required: true },
            { name: "guardianPhone", label: "سرپرست کا فون", required: true },
            { name: "classApplied", label: "کس کلاس کے لیے", required: true },
          ]}
        />
      )}
    </div>
  );
}

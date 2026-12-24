import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../forbidden";
import { visibleStudentIds } from "@/lib/scope";

export const dynamic = "force-dynamic";
import { asc, eq } from "drizzle-orm";
import { biseEntries, classes, students } from "@/db/schema";
import { ApiForm } from "../forms";
import { biseMissing } from "@/lib/academics";

export default async function BisePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // P0: BISE is principal / admin / teacher (own classes) only.
  if (user.role === "accountant" || user.role === "parent") return <Forbidden />;
  const db = getDb();
  const [allEntries, allStudents, allClasses] = await Promise.all([
    db.select().from(biseEntries).where(eq(biseEntries.schoolId, user.schoolId)).orderBy(asc(biseEntries.examYear)),
    db.select().from(students).where(eq(students.schoolId, user.schoolId)),
    db.select().from(classes).where(eq(classes.schoolId, user.schoolId)),
  ]);
  const ids = await visibleStudentIds(db, user);
  const entries = ids === null ? allEntries : allEntries.filter((e) => ids.includes(e.studentId));
  const studentOptions = allStudents.map((s) => ({ value: String(s.id), label: `${s.name} (${s.rollNo || "—"})` }));
  const studentById = new Map(allStudents.map((s) => [s.id, s]));

  return (
    <div className="space-y-4">
      <h1 className="page-title">BISE داخلے</h1>
      <p className="text-sm text-slate-600">بورڈ داخلہ فارم کی تیاری — مکمل ڈیٹا والے طلبہ &quot;تیار&quot; ہوتے ہیں، کمی والے &quot;نامکمل&quot;۔</p>
      <a href="/api/bise/export" className="btn btn-secondary">CSV ڈاؤن لوڈ کریں</a>
      <div className="card overflow-x-auto">
        {entries.length === 0 ? (
          <p className="text-slate-500">ابھی کوئی BISE اندراج نہیں ہے۔</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-right">
                <th className="py-2">نام</th>
                <th className="py-2">سال</th>
                <th className="py-2">چالان</th>
                <th className="py-2">حالت</th>
                <th className="py-2">کمی</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => {
                const st = studentById.get(e.studentId);
                const missing = st ? biseMissing(st) : [];
                return (
                  <tr key={e.id} className="border-b last:border-0">
                    <td className="py-2 font-semibold">{st?.name ?? e.studentId}</td>
                    <td className="py-2">{e.examYear}</td>
                    <td className="py-2">{e.challanNo || "—"} {e.challanPaid ? "(ادا)" : ""}</td>
                    <td className="py-2">{e.status}</td>
                    <td className="py-2">{missing.join("، ") || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      {(user.role === "principal" || user.role === "admin") && (
        <ApiForm
          title="نیا BISE اندراج"
          action="/api/bise"
          submitLabel="اندراج بنائیں"
          fields={[
            { name: "studentId", label: "طالب علم", type: "select", required: true, options: studentOptions },
            { name: "examYear", label: "امتحان کا سال", type: "number", required: true, defaultValue: String(new Date().getFullYear() + 1) },
            { name: "challanNo", label: "چالان نمبر" },
            { name: "challanPaid", label: "چالان ادا ہو گیا", type: "checkbox" },
          ]}
        />
      )}
    </div>
  );
}

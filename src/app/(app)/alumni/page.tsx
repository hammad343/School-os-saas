import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../forbidden";

export const dynamic = "force-dynamic";
import { asc, eq } from "drizzle-orm";
import { students } from "@/db/schema";
import { formatDateUr } from "@/lib/format";

export default async function AlumniPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // P0: alumni rows carry full student data — principal / admin ONLY.
  if (!["principal", "admin"].includes(user.role)) return <Forbidden />;
  const db = getDb();
  const rows = await db
    .select()
    .from(students)
    .where(eq(students.schoolId, user.schoolId))
    .orderBy(asc(students.alumniYear), asc(students.name));
  const alumni = rows.filter((s) => s.status === "alumni");

  return (
    <div className="space-y-4">
      <h1 className="page-title">سابق طلبہ</h1>
      <div className="card overflow-x-auto">
        {alumni.length === 0 ? (
          <p className="text-slate-500">ابھی کوئی سابق طالب علم نہیں ہے۔ طالب علم کی حالت "alumni" ہونے پر وہ یہاں آتا ہے۔</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-right">
                <th className="py-2">نام</th>
                <th className="py-2">رول نمبر</th>
                <th className="py-2">سابق سال</th>
                <th className="py-2">داخلہ</th>
              </tr>
            </thead>
            <tbody>
              {alumni.map((s) => (
                <tr key={s.id} className="border-b last:border-0">
                  <td className="py-2"><a href={`/students/${s.id}`} className="link font-semibold">{s.name}</a></td>
                  <td className="py-2">{s.rollNo || "—"}</td>
                  <td className="py-2">{s.alumniYear || "—"}</td>
                  <td className="py-2">{formatDateUr(s.admissionDate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

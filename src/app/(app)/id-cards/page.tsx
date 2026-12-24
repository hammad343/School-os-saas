import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";

export const dynamic = "force-dynamic";
import { asc, eq } from "drizzle-orm";
import { classes, students } from "@/db/schema";

export default async function IdCardsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const db = getDb();
  const [allStudents, allClasses] = await Promise.all([
    db.select().from(students).where(eq(students.schoolId, user.schoolId)).orderBy(asc(students.name)),
    db.select().from(classes).where(eq(classes.schoolId, user.schoolId)),
  ]);
  const classById = new Map(allClasses.map((c) => [c.id, `${c.name} ${c.section}`.trim()]));

  return (
    <div className="space-y-4">
      <h1 className="page-title">آئی ڈی کارڈز</h1>
      <div className="card overflow-x-auto">
        {allStudents.length === 0 ? (
          <p className="text-slate-500">ابھی کوئی طالب علم نہیں ہے۔</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-right">
                <th className="py-2">نام</th>
                <th className="py-2">کلاس</th>
                <th className="py-2">کارڈ</th>
              </tr>
            </thead>
            <tbody>
              {allStudents.map((s) => (
                <tr key={s.id} className="border-b last:border-0">
                  <td className="py-2 font-semibold">{s.name}</td>
                  <td className="py-2">{classById.get(s.classId) ?? "—"}</td>
                  <td className="py-2"><a href={`/id-cards/${s.id}`} className="link">دیکھیں</a></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

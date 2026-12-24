import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { visibleClassIdsForLists } from "@/lib/scope";

export const dynamic = "force-dynamic";
import { desc, eq } from "drizzle-orm";
import { classes, exams } from "@/db/schema";
import { ApiForm } from "../forms";

export default async function ExamsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const db = getDb();
  // P0: teacher sees only their own classes' exams, parent only their
  // children's classes' exams.
  const classIds = await visibleClassIdsForLists(db, user);
  const [allExams, allClasses] = await Promise.all([
    db.select().from(exams).where(eq(exams.schoolId, user.schoolId)).orderBy(desc(exams.id)),
    db.select().from(classes).where(eq(classes.schoolId, user.schoolId)),
  ]);
  const visibleExams = classIds === null ? allExams : allExams.filter((e) => classIds.includes(e.classId));
  const classById = new Map(allClasses.map((c) => [c.id, `${c.name} ${c.section}`.trim()]));
  const classOptions = allClasses.map((c) => ({ value: String(c.id), label: `${c.name} ${c.section}`.trim() }));

  return (
    <div className="space-y-4">
      <h1 className="page-title">امتحانات</h1>
      <div className="card overflow-x-auto">
        {visibleExams.length === 0 ? (
          <p className="text-slate-500">ابھی کوئی امتحان نہیں ہے۔</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-right">
                <th className="py-2">نام</th>
                <th className="py-2">کلاس</th>
                <th className="py-2">تاریخ</th>
              </tr>
            </thead>
            <tbody>
              {visibleExams.map((e) => (
                <tr key={e.id} className="border-b last:border-0">
                  <td className="py-2"><a href={`/exams/${e.id}`} className="link font-semibold">{e.name}</a></td>
                  <td className="py-2">{classById.get(e.classId) ?? "—"}</td>
                  <td className="py-2">{e.date ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {(user.role === "principal" || user.role === "admin" || user.role === "teacher") && (
        <ApiForm
          title="نیا امتحان بنائیں"
          action="/api/exams"
          submitLabel="امتحان بنائیں"
          fields={[
            { name: "name", label: "نام (مثلاً Midterm 2026)", required: true },
            { name: "classId", label: "کلاس", type: "select", required: true, options: classOptions },
            { name: "date", label: "تاریخ", type: "date" },
          ]}
        />
      )}
    </div>
  );
}

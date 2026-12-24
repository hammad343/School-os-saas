import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { visibleClassIdsForLists } from "@/lib/scope";

export const dynamic = "force-dynamic";
import { desc, eq } from "drizzle-orm";
import { classes, homework } from "@/db/schema";
import { ApiForm } from "../forms";

export default async function HomeworkPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const db = getDb();
  // P0: teacher sees only their own classes' homework, parent only
  // their children's classes'.
  const classIds = await visibleClassIdsForLists(db, user);
  const [allRows, allClasses] = await Promise.all([
    db.select().from(homework).where(eq(homework.schoolId, user.schoolId)).orderBy(desc(homework.dueDate)),
    db.select().from(classes).where(eq(classes.schoolId, user.schoolId)),
  ]);
  const rows = classIds === null ? allRows : allRows.filter((h) => classIds.includes(h.classId));
  const classById = new Map(allClasses.map((c) => [c.id, `${c.name} ${c.section}`.trim()]));
  const classOptions = allClasses.map((c) => ({ value: String(c.id), label: `${c.name} ${c.section}`.trim() }));

  return (
    <div className="space-y-4">
      <h1 className="page-title">ہوم ورک</h1>
      <div className="card overflow-x-auto">
        {rows.length === 0 ? (
          <p className="text-slate-500">ابھی کوئی ہوم ورک نہیں ہے۔</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-right">
                <th className="py-2">عنوان</th>
                <th className="py-2">مضمون</th>
                <th className="py-2">کلاس</th>
                <th className="py-2">آخری تاریخ</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((h) => (
                <tr key={h.id} className="border-b last:border-0">
                  <td className="py-2 font-semibold">{h.title}</td>
                  <td className="py-2">{h.subject}</td>
                  <td className="py-2">{classById.get(h.classId) ?? "—"}</td>
                  <td className="py-2">{h.dueDate}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {(user.role === "principal" || user.role === "admin" || user.role === "teacher") && (
        <ApiForm
          title="نیا ہوم ورک"
          action="/api/homework"
          submitLabel="ہوم ورک دیں"
          fields={[
            { name: "classId", label: "کلاس", type: "select", required: true, options: classOptions },
            { name: "subject", label: "مضمون", required: true },
            { name: "title", label: "عنوان", required: true },
            { name: "dueDate", label: "آخری تاریخ", type: "date", required: true },
          ]}
        />
      )}
    </div>
  );
}

import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../forbidden";
import { visibleClassIdsForLists } from "@/lib/scope";

export const dynamic = "force-dynamic";
import { desc, eq } from "drizzle-orm";
import { classes, lessonPlans } from "@/db/schema";
import { ApiForm } from "../forms";

export default async function LessonPlansPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // P0: accountant gets 403; teacher / parent see only their classes' plans.
  if (user.role === "accountant") return <Forbidden />;
  const db = getDb();
  const classIds = await visibleClassIdsForLists(db, user);
  const [allRows, allClasses] = await Promise.all([
    db.select().from(lessonPlans).where(eq(lessonPlans.schoolId, user.schoolId)).orderBy(desc(lessonPlans.weekStart)),
    db.select().from(classes).where(eq(classes.schoolId, user.schoolId)),
  ]);
  const rows = classIds === null ? allRows : allRows.filter((p) => classIds.includes(p.classId));
  const classById = new Map(allClasses.map((c) => [c.id, `${c.name} ${c.section}`.trim()]));
  const classOptions = allClasses.map((c) => ({ value: String(c.id), label: `${c.name} ${c.section}`.trim() }));

  return (
    <div className="space-y-4">
      <h1 className="page-title">سبق منصوبہ</h1>
      <div className="card overflow-x-auto">
        {rows.length === 0 ? (
          <p className="text-slate-500">ابھی کوئی سبق منصوبہ نہیں ہے۔</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-right">
                <th className="py-2">ہفتہ</th>
                <th className="py-2">کلاس</th>
                <th className="py-2">مضمون</th>
                <th className="py-2">موضوع</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b last:border-0">
                  <td className="py-2">{r.weekStart}</td>
                  <td className="py-2">{classById.get(r.classId) ?? "—"}</td>
                  <td className="py-2">{r.subject}</td>
                  <td className="py-2 font-semibold">{r.topic}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {(user.role === "principal" || user.role === "admin" || user.role === "teacher") && (
        <ApiForm
          title="نیا سبق منصوبہ"
          action="/api/lesson-plans"
          submitLabel="منصوبہ بنائیں"
          fields={[
            { name: "classId", label: "کلاس", type: "select", required: true, options: classOptions },
            { name: "subject", label: "مضمون", required: true },
            { name: "weekStart", label: "ہفتے کا آغاز", type: "date", required: true },
            { name: "topic", label: "موضوع", required: true },
            { name: "objectives", label: "مقاصد", type: "textarea" },
          ]}
        />
      )}
    </div>
  );
}

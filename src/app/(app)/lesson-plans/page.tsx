import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../forbidden";
import { visibleClassIdsForLists } from "@/lib/scope";

export const dynamic = "force-dynamic";
import { desc, eq } from "drizzle-orm";
import { classes, lessonPlans } from "@/db/schema";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";
import { ApiForm } from "../forms";

export default async function LessonPlansPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const lang = await getLang();
  const t = getT(lang);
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
      <h1 className="page-title">{t("lessonPlans.title")}</h1>
      <div className="card overflow-x-auto">
        {rows.length === 0 ? (
          <p className="text-slate-500">{t("lessonPlans.empty")}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-end">
                <th className="py-2">{t("lessonPlans.week")}</th>
                <th className="py-2">{t("students.class")}</th>
                <th className="py-2">{t("exams.subject")}</th>
                <th className="py-2">{t("lessonPlans.topic")}</th>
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
          title={t("lessonPlans.newTitle")}
          action="/api/lesson-plans"
          submitLabel={t("lessonPlans.create")}
          fields={[
            { name: "classId", label: t("students.class"), type: "select", required: true, options: classOptions },
            { name: "subject", label: t("exams.subject"), required: true },
            { name: "weekStart", label: t("lessonPlans.weekStart"), type: "date", required: true },
            { name: "topic", label: t("lessonPlans.topic"), required: true },
            { name: "objectives", label: t("lessonPlans.objectives"), type: "textarea" },
          ]}
        />
      )}
    </div>
  );
}

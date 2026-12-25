import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { visibleClassIdsForLists } from "@/lib/scope";

export const dynamic = "force-dynamic";
import { desc, eq } from "drizzle-orm";
import { classes, homework } from "@/db/schema";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";
import { ApiForm } from "../forms";

export default async function HomeworkPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const lang = await getLang();
  const t = getT(lang);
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
      <h1 className="page-title">{t("homework.title")}</h1>
      <div className="card overflow-x-auto">
        {rows.length === 0 ? (
          <p className="text-slate-500">{t("homework.empty")}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-end">
                <th className="py-2">{t("homework.colTitle")}</th>
                <th className="py-2">{t("exams.subject")}</th>
                <th className="py-2">{t("students.class")}</th>
                <th className="py-2">{t("homework.dueDate")}</th>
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
          title={t("homework.newTitle")}
          action="/api/homework"
          submitLabel={t("homework.create")}
          fields={[
            { name: "classId", label: t("students.class"), type: "select", required: true, options: classOptions },
            { name: "subject", label: t("exams.subject"), required: true },
            { name: "title", label: t("homework.colTitle"), required: true },
            { name: "dueDate", label: t("homework.dueDate"), type: "date", required: true },
          ]}
        />
      )}
    </div>
  );
}

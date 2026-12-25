import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";

export const dynamic = "force-dynamic";
import { asc, eq } from "drizzle-orm";
import { classes, students, users } from "@/db/schema";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";
import { ApiForm } from "../../forms";

export default async function ClassesPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const lang = await getLang();
  const t = getT(lang);
  const db = getDb();
  const [allClasses, teachers] = await Promise.all([
    db.select().from(classes).where(eq(classes.schoolId, user.schoolId)).orderBy(asc(classes.name)),
    db.select().from(users).where(eq(users.schoolId, user.schoolId)),
  ]);
  const teacherOptions = teachers
    .filter((t) => t.role === "teacher")
    .map((t) => ({ value: String(t.id), label: t.name }));
  const counts = new Map<number, number>();
  const allStudents = await db.select({ classId: students.classId }).from(students).where(eq(students.schoolId, user.schoolId));
  for (const s of allStudents) counts.set(s.classId, (counts.get(s.classId) ?? 0) + 1);

  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("students.classesTitle")}</h1>
      <div className="card overflow-x-auto">
        {allClasses.length === 0 ? (
          <p className="text-slate-500">{t("students.noClasses")}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-end">
                <th className="py-2">{t("students.class")}</th>
                <th className="py-2">{t("students.section")}</th>
                <th className="py-2">{t("students.title")}</th>
                <th className="py-2">{t("students.deleteCol")}</th>
              </tr>
            </thead>
            <tbody>
              {allClasses.map((c) => (
                <tr key={c.id} className="border-b last:border-0">
                  <td className="py-2 font-semibold">{c.name}</td>
                  <td className="py-2">{c.section || "—"}</td>
                  <td className="py-2">{counts.get(c.id) ?? 0}</td>
                  <td className="py-2">
                    {(user.role === "principal" || user.role === "admin") && (counts.get(c.id) ?? 0) === 0 ? (
                      <ApiForm
                        action={`/api/students/classes?id=${c.id}`}
                        method="DELETE"
                        fields={[]}
                        submitLabel={t("common.delete")}
                        confirmLabel={t("students.deleteClassConfirm")}
                      />
                    ) : (
                      <span className="text-xs text-slate-400">{t("students.hasStudents")}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {(user.role === "principal" || user.role === "admin") && (
        <ApiForm
          title={t("students.newClassTitle")}
          action="/api/students/classes"
          submitLabel={t("students.createClass")}
          fields={[
            { name: "name", label: t("students.classNameField"), required: true },
            { name: "section", label: t("students.sectionField") },
            { name: "teacherId", label: t("students.teacher"), type: "select", options: teacherOptions },
          ]}
        />
      )}
    </div>
  );
}

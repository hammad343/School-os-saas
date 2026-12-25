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
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";

export default async function BisePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const lang = await getLang();
  const t = getT(lang);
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
      <h1 className="page-title">{t("bise.title")}</h1>
      <p className="text-sm text-slate-600">{t("bise.intro")}</p>
      <a href="/api/bise/export" className="btn btn-secondary">{t("bise.downloadCsv")}</a>
      <div className="card overflow-x-auto">
        {entries.length === 0 ? (
          <p className="text-slate-500">{t("bise.empty")}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-end">
                <th className="py-2">{t("students.name")}</th>
                <th className="py-2">{t("bise.year")}</th>
                <th className="py-2">{t("bise.challan")}</th>
                <th className="py-2">{t("students.status")}</th>
                <th className="py-2">{t("bise.missing")}</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => {
                const st = studentById.get(e.studentId);
                const missing = st ? biseMissing(st, lang) : [];
                return (
                  <tr key={e.id} className="border-b last:border-0">
                    <td className="py-2 font-semibold">{st?.name ?? e.studentId}</td>
                    <td className="py-2">{e.examYear}</td>
                    <td className="py-2">{e.challanNo || "—"} {e.challanPaid ? t("bise.paid") : ""}</td>
                    <td className="py-2">{e.status}</td>
                    <td className="py-2">{missing.join(lang === "en" ? ", " : "\u060C ") || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      {(user.role === "principal" || user.role === "admin") && (
        <ApiForm
          title={t("bise.newTitle")}
          action="/api/bise"
          submitLabel={t("bise.create")}
          fields={[
            { name: "studentId", label: t("students.student"), type: "select", required: true, options: studentOptions },
            { name: "examYear", label: t("bise.examYear"), type: "number", required: true, defaultValue: String(new Date().getFullYear() + 1) },
            { name: "challanNo", label: t("bise.challanNo") },
            { name: "challanPaid", label: t("bise.challanPaid"), type: "checkbox" },
          ]}
        />
      )}
    </div>
  );
}

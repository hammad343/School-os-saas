import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { listStudents } from "@/lib/students";

export const dynamic = "force-dynamic";
import { eq } from "drizzle-orm";
import { classes } from "@/db/schema";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";

export default async function IdCardsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const lang = await getLang();
  const t = getT(lang);
  const db = getDb();
  // H1: listStudents scopes by role — a parent sees ONLY their linked
  // children, a teacher only assigned classes, a branch-scoped user only
  // their branch. The old code listed every student in the school.
  const [allStudents, allClasses] = await Promise.all([
    listStudents(db, user),
    db.select().from(classes).where(eq(classes.schoolId, user.schoolId)),
  ]);
  const classById = new Map(allClasses.map((c) => [c.id, `${c.name} ${c.section}`.trim()]));

  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("idCards.title")}</h1>
      <div className="card overflow-x-auto">
        {allStudents.length === 0 ? (
          <p className="text-slate-500">{t("idCards.empty")}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-end">
                <th className="py-2">{t("students.name")}</th>
                <th className="py-2">{t("students.class")}</th>
                <th className="py-2">{t("idCards.card")}</th>
              </tr>
            </thead>
            <tbody>
              {allStudents.map((s) => (
                <tr key={s.id} className="border-b last:border-0">
                  <td className="py-2 font-semibold">{s.name}</td>
                  <td className="py-2">{classById.get(s.classId) ?? "—"}</td>
                  <td className="py-2"><a href={`/id-cards/${s.id}`} className="link">{t("idCards.view")}</a></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

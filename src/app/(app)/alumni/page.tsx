import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../forbidden";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";

export const dynamic = "force-dynamic";
import { and, asc, eq } from "drizzle-orm";
import { students } from "@/db/schema";
import { branchCondition } from "@/lib/scope";
import { formatDateUr } from "@/lib/format";

export default async function AlumniPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // P0: alumni rows carry full student data — principal / admin ONLY.
  if (!["principal", "admin"].includes(user.role)) return <Forbidden />;
  const lang = await getLang();
  const t = getT(lang);
  const db = getDb();
  // M1 (v11): a branch-scoped reader sees ONLY their own branch's
  // alumni — the old query filtered by school only, so a branch admin
  // saw another branch's children here (the APIs already filtered).
  const conditions = [eq(students.schoolId, user.schoolId)];
  const bc = branchCondition(user, students.branchId);
  if (bc) conditions.push(bc);
  const rows = await db
    .select()
    .from(students)
    .where(and(...conditions))
    .orderBy(asc(students.alumniYear), asc(students.name));
  const alumni = rows.filter((s) => s.status === "alumni");

  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("alumni.title")}</h1>
      <div className="card overflow-x-auto">
        {alumni.length === 0 ? (
          <p className="text-slate-500">{t("alumni.noAlumni")}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-start">
                <th className="py-2">{t("alumni.colName")}</th>
                <th className="py-2">{t("alumni.colRollNo")}</th>
                <th className="py-2">{t("alumni.colAlumniYear")}</th>
                <th className="py-2">{t("alumni.colAdmission")}</th>
              </tr>
            </thead>
            <tbody>
              {alumni.map((s) => (
                <tr key={s.id} className="border-b last:border-0">
                  <td className="py-2"><a href={`/students/${s.id}`} className="link font-semibold">{s.name}</a></td>
                  <td className="py-2">{s.rollNo || "—"}</td>
                  <td className="py-2">{s.alumniYear || "—"}</td>
                  <td className="py-2">{formatDateUr(s.admissionDate, lang)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

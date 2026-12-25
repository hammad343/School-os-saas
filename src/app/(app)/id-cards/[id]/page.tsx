import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";

export const dynamic = "force-dynamic";
import { and, eq } from "drizzle-orm";
import { classes, schools, students } from "@/db/schema";
import { assertStudentVisible, maskStudentForRole } from "@/lib/scope";
import { formatDateUr } from "@/lib/format";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";
import { notFound } from "next/navigation";

export default async function IdCardPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const lang = await getLang();
  const t = getT(lang);
  const id = Number((await params).id);
  const db = getDb();
  const [row] = await db.select().from(students).where(and(eq(students.id, id), eq(students.schoolId, user.schoolId))).limit(1);
  if (!row) notFound();
  // P0: parent sees only linked children, teacher only assigned classes.
  if (!(await assertStudentVisible(db, user, row))) notFound();
  const masked = maskStudentForRole(row, user);
  const [cls] = await db.select().from(classes).where(eq(classes.id, row.classId)).limit(1);
  const [school] = await db.select().from(schools).where(eq(schools.id, user.schoolId)).limit(1);

  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("idCards.detailTitle")}</h1>
      <div className="card mx-auto max-w-sm border-2 border-teal-800 p-4 text-center">
        <p className="font-naskh text-xl font-bold text-teal-800">{school?.name ?? t("idCards.school")}</p>
        <p className="mt-2 text-2xl font-bold">{masked.name}</p>
        <p className="mt-1">{t("students.class")}: {cls ? `${cls.name} ${cls.section}`.trim() : "—"}</p>
        <p>{t("students.rollNo")}: {masked.rollNo || "—"}</p>
        <p>{t("students.guardian")}: {masked.guardianName || "—"}</p>
        <p>{t("students.admission")}: {formatDateUr(masked.admissionDate, lang)}</p>
        <p className="mt-3 text-xs text-slate-500">{t("idCards.issuedNote")}</p>
      </div>
    </div>
  );
}

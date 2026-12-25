import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";

export const dynamic = "force-dynamic";
import { and, eq } from "drizzle-orm";
import { classes, feeBills, students } from "@/db/schema";
import { assertStudentVisible, maskStudentForRole } from "@/lib/scope";
import { formatDateUr, formatRs } from "@/lib/format";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";
import { notFound } from "next/navigation";

export default async function StudentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const lang = await getLang();
  const t = getT(lang);
  const id = Number((await params).id);
  const db = getDb();
  const [row] = await db
    .select()
    .from(students)
    .where(and(eq(students.id, id), eq(students.schoolId, user.schoolId)))
    .limit(1);
  if (!row) notFound();
  // P0: teacher sees only assigned-class students, parent only linked
  // children (the old page checked neither — it only masked fields).
  if (!(await assertStudentVisible(db, user, row))) notFound();
  const masked = maskStudentForRole(row, user);
  const [cls] = await db.select().from(classes).where(eq(classes.id, row.classId)).limit(1);
  const bills = await db.select().from(feeBills).where(and(eq(feeBills.schoolId, user.schoolId), eq(feeBills.studentId, id)));

  return (
    <div className="space-y-4">
      <h1 className="page-title">{masked.name}</h1>
      <div className="card space-y-1">
        <p>{t("students.class")}: {cls ? `${cls.name} ${cls.section}`.trim() : "—"}</p>
        <p>{t("students.rollNo")}: {masked.rollNo || "—"}</p>
        <p>{t("students.guardian")}: {masked.guardianName || "—"} ({masked.guardianPhone || "—"})</p>
        <p>{t("students.bForm")}: {masked.bForm ?? "—"}</p>
        <p>{t("students.dob")}: {masked.dob ? formatDateUr(masked.dob, lang) : "—"}</p>
        <p>{t("students.address")}: {masked.address ?? "—"}</p>
        <p>{t("students.admission")}: {formatDateUr(masked.admissionDate, lang)}</p>
        <p>{t("students.status")}: {masked.status}</p>
        <p>{t("students.concession", { percent: masked.concessionPercent, fixed: masked.concessionFixed })}</p>
        {masked.scholarshipNote ? <p>{t("students.scholarship", { note: masked.scholarshipNote })}</p> : null}
      </div>
      <div className="card">
        <h2 className="mb-2 text-lg font-bold">{t("students.feeBills")}</h2>
        {bills.length === 0 ? (
          <p className="text-slate-500">{t("students.noBills")}</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {bills.map((b) => (
              <li key={b.id}>
                {/* N4 (v11): a voided bill must not look payable — its
                    stored status is stale, so voidedAt decides the label. */}
                {t("students.billLine", { month: b.month, challanNo: b.challanNo, total: formatRs(b.totalAmount), paid: formatRs(b.amountPaid), status: b.voidedAt ? t("students.billVoided") : b.status })}
              </li>
            ))}
          </ul>
        )}
      </div>
      <a href={`/id-cards/${id}`} className="btn btn-secondary">{t("idCards.viewCard")}</a>
    </div>
  );
}

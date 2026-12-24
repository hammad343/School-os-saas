import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";

export const dynamic = "force-dynamic";
import { and, eq } from "drizzle-orm";
import { classes, feeBills, students } from "@/db/schema";
import { assertStudentVisible, maskStudentForRole } from "@/lib/scope";
import { formatDateUr, formatRs } from "@/lib/format";
import { notFound } from "next/navigation";

export default async function StudentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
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
        <p>کلاس: {cls ? `${cls.name} ${cls.section}`.trim() : "—"}</p>
        <p>رول نمبر: {masked.rollNo || "—"}</p>
        <p>سرپرست: {masked.guardianName || "—"} ({masked.guardianPhone || "—"})</p>
        <p>B-Form: {masked.bForm ?? "—"}</p>
        <p>تاریخ پیدائش: {masked.dob ? formatDateUr(masked.dob) : "—"}</p>
        <p>پتہ: {masked.address ?? "—"}</p>
        <p>داخلہ: {formatDateUr(masked.admissionDate)}</p>
        <p>حالت: {masked.status}</p>
        <p>رعایت: {masked.concessionPercent}% + Rs {masked.concessionFixed}</p>
        {masked.scholarshipNote ? <p>اسکالرشپ: {masked.scholarshipNote}</p> : null}
      </div>
      <div className="card">
        <h2 className="mb-2 text-lg font-bold">فیس بل</h2>
        {bills.length === 0 ? (
          <p className="text-slate-500">کوئی بل نہیں ہے۔</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {bills.map((b) => (
              <li key={b.id}>
                {b.month} — {b.challanNo} — کل {formatRs(b.totalAmount)}، ادا {formatRs(b.amountPaid)} — {b.status}
              </li>
            ))}
          </ul>
        )}
      </div>
      <a href={`/id-cards/${id}`} className="btn btn-secondary">آئی ڈی کارڈ دیکھیں</a>
    </div>
  );
}

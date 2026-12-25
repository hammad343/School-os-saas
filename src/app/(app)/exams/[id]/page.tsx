import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../../forbidden";
import { assertExamVisibleForClass, visibleStudentIds } from "@/lib/scope";

export const dynamic = "force-dynamic";
import { and, eq } from "drizzle-orm";
import { classes, examSubjects, exams, marks, students } from "@/db/schema";
import { rankMerit } from "@/lib/academics";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";
import { ApiForm } from "../../forms";
import { notFound } from "next/navigation";

export default async function ExamDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const lang = await getLang();
  const t = getT(lang);
  const id = Number((await params).id);
  const db = getDb();
  const [exam] = await db.select().from(exams).where(and(eq(exams.id, id), eq(exams.schoolId, user.schoolId))).limit(1);
  if (!exam) notFound();
  // P0: accountant gets 403; teacher only their class's exam, parent
  // only their child's class's exam. Marks + merit + the marks form are
  // then filtered to the visible students (the old page showed every
  // student's marks to every role).
  if (user.role === "accountant") return <Forbidden />;
  if (!(await assertExamVisibleForClass(db, user, exam))) notFound();
  const [cls] = await db.select().from(classes).where(eq(classes.id, exam.classId)).limit(1);
  const [subjects, allMarks, allClassStudents] = await Promise.all([
    db.select().from(examSubjects).where(and(eq(examSubjects.schoolId, user.schoolId), eq(examSubjects.examId, id))),
    db.select().from(marks).where(and(eq(marks.schoolId, user.schoolId), eq(marks.examId, id))),
    db.select().from(students).where(and(eq(students.schoolId, user.schoolId), eq(students.classId, exam.classId))),
  ]);
  const ids = await visibleStudentIds(db, user);
  const examMarks = ids === null ? allMarks : allMarks.filter((m) => ids.includes(m.studentId));
  const classStudents = ids === null ? allClassStudents : allClassStudents.filter((s) => ids.includes(s.id));
  const studentById = new Map(classStudents.map((s) => [s.id, s]));
  const subjectById = new Map(subjects.map((s) => [s.id, s]));
  const meritRows = classStudents.map((st) => {
    const mine = examMarks.filter((m) => m.studentId === st.id);
    const obtained = mine.reduce((a, m) => a + m.obtained, 0);
    const total = mine.reduce((a, m) => a + (subjectById.get(m.subjectId)?.totalMarks ?? 0), 0);
    return { studentId: st.id, name: st.name, rollNo: st.rollNo ?? "", obtained, total };
  }).filter((r) => r.total > 0);
  const merit = rankMerit(meritRows);

  return (
    <div className="space-y-4">
      <h1 className="page-title">{exam.name}</h1>
      <p className="text-slate-600">{cls ? `${cls.name} ${cls.section}`.trim() : ""} — {exam.date ?? ""}</p>

      <div className="card">
        <h2 className="mb-2 text-lg font-bold">{t("exams.subjects")}</h2>
        {subjects.length === 0 ? (
          <p className="text-slate-500">{t("exams.noSubjects")}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-end">
                <th className="py-2">{t("exams.subject")}</th>
                <th className="py-2">{t("exams.totalMarks")}</th>
              </tr>
            </thead>
            <tbody>
              {subjects.map((s) => (
                <tr key={s.id} className="border-b last:border-0">
                  <td className="py-2 font-semibold">{s.name}</td>
                  <td className="py-2">{s.totalMarks}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {(user.role === "principal" || user.role === "admin" || user.role === "teacher") && (
          <ApiForm
            title={t("exams.addSubject")}
            action={`/api/exams/${id}/subjects`}
            submitLabel={t("exams.addSubject")}
            fields={[
              { name: "name", label: t("exams.subject"), required: true },
              { name: "totalMarks", label: t("exams.totalMarks"), type: "number", required: true },
            ]}
          />
        )}
      </div>

      <div className="card">
        <h2 className="mb-2 text-lg font-bold">{t("exams.marks")}</h2>
        {examMarks.length === 0 ? (
          <p className="text-slate-500">{t("exams.noMarks")}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-end">
                <th className="py-2">{t("students.student")}</th>
                <th className="py-2">{t("exams.subject")}</th>
                <th className="py-2">{t("exams.obtained")}</th>
                <th className="py-2">{t("exams.total")}</th>
              </tr>
            </thead>
            <tbody>
              {examMarks.map((m) => (
                <tr key={m.id} className="border-b last:border-0">
                  <td className="py-2">{studentById.get(m.studentId)?.name ?? m.studentId}</td>
                  <td className="py-2">{subjectById.get(m.subjectId)?.name ?? "—"}</td>
                  <td className="py-2">{m.obtained}</td>
                  <td className="py-2">{subjectById.get(m.subjectId)?.totalMarks ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {(user.role === "principal" || user.role === "admin" || user.role === "teacher") && subjects.length > 0 && (
          <ApiForm
            title={t("exams.enterMarksTitle")}
            action={`/api/exams/${id}/marks`}
            submitLabel={t("exams.saveMarks")}
            fields={[
              { name: "studentId", label: t("students.student"), type: "select", required: true, options: classStudents.map((s) => ({ value: String(s.id), label: s.name })) },
              { name: "subjectId", label: t("exams.subject"), type: "select", required: true, options: subjects.map((s) => ({ value: String(s.id), label: `${s.name} (${s.totalMarks})` })) },
              { name: "obtained", label: t("exams.obtainedMarks"), type: "number", required: true },
            ]}
          />
        )}
      </div>

      <div className="card">
        <h2 className="mb-2 text-lg font-bold">{t("exams.meritList")}</h2>
        {merit.length === 0 ? (
          <p className="text-slate-500">{t("exams.noMerit")}</p>
        ) : (
          <ol className="space-y-1 text-sm">
            {merit.map((m, i) => (
              <li key={m.studentId}>{t("exams.meritLine", { rank: i + 1, name: studentById.get(m.studentId)?.name ?? String(m.studentId), total: m.total })}</li>
            ))}
          </ol>
        )}
        <div className="mt-3 flex gap-2">
          <a href={`/api/exams/${id}/merit`} className="btn btn-secondary">{t("exams.meritJson")}</a>
        </div>
      </div>
    </div>
  );
}

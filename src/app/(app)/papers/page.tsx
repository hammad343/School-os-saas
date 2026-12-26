import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../forbidden";

export const dynamic = "force-dynamic";
import { desc, eq } from "drizzle-orm";
import { classes, papers, questionBank } from "@/db/schema";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";
import { ApiForm } from "../forms";

export default async function PapersPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const lang = await getLang();
  const t = getT(lang);
  // P0: papers + question bank carry exam content and answer keys —
  // principal / admin / teacher ONLY.
  if (!["principal", "admin", "teacher"].includes(user.role)) return <Forbidden />;
  const db = getDb();
  const [allPapers, bank, allClasses] = await Promise.all([
    db.select().from(papers).where(eq(papers.schoolId, user.schoolId)).orderBy(desc(papers.createdAt)),
    db.select().from(questionBank).where(eq(questionBank.schoolId, user.schoolId)),
    db.select().from(classes).where(eq(classes.schoolId, user.schoolId)),
  ]);
  const classOptions = allClasses.map((c) => ({ value: String(c.id), label: `${c.name} ${c.section}`.trim() }));
  const classLabelById = new Map(allClasses.map((c) => [c.id, `${c.name} ${c.section}`.trim()]));
  // v13: chapter filter options — distinct non-empty chapters stored in
  // this school's bank (all subjects; the subject field is free text,
  // so the list cannot be narrowed to one subject server-side). The
  // route filters by subject AND chapter together, so picking a chapter
  // that belongs to another subject simply yields no questions for
  // this subject — never a wrong-subject question.
  const chapterOptions = [...new Set(bank.map((q) => q.chapter).filter((c) => c !== ""))]
    .sort()
    .map((c) => ({ value: c, label: c }));

  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("papers.title")}</h1>
      <p className="text-sm text-slate-600">{t("papers.bankNote")}</p>
      <div className="card overflow-x-auto">
        {allPapers.length === 0 ? (
          <p className="text-slate-500">{t("papers.empty")}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-end">
                <th className="py-2">{t("homework.colTitle")}</th>
                <th className="py-2">{t("exams.subject")}</th>
                <th className="py-2">{t("exams.totalMarks")}</th>
              </tr>
            </thead>
            <tbody>
              {allPapers.map((p) => (
                <tr key={p.id} className="border-b last:border-0">
                  <td className="py-2"><a href={`/papers/${p.id}`} className="link font-semibold">{p.title}</a></td>
                  <td className="py-2">{p.subject}</td>
                  <td className="py-2">{p.totalMarks}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {(user.role === "principal" || user.role === "admin" || user.role === "teacher") && (
        <>
          <ApiForm
            title={t("papers.createTitle")}
            action="/api/papers/generate"
            submitLabel={t("papers.create")}
            fields={[
              { name: "title", label: t("homework.colTitle"), required: true },
              { name: "subject", label: t("exams.subject"), required: true },
              { name: "classId", label: t("students.class"), type: "select", required: true, options: classOptions },
              // v13: chapter filter — empty means all chapters. The
              // class filter needs no extra field: the paper's own
              // classId filters the bank (untagged questions serve
              // every class; a tagged question only its own class).
              { name: "chapter", label: t("papers.chapterFilter"), type: "select", options: chapterOptions, emptyLabel: t("papers.allChapters") },
              { name: "mcqCount", label: t("papers.mcqCount"), type: "number" },
              { name: "shortCount", label: t("papers.shortCount"), type: "number" },
              { name: "longCount", label: t("papers.longCount"), type: "number" },
            ]}
          />
          <ApiForm
            title={t("papers.addQuestionTitle")}
            action="/api/question-bank"
            submitLabel={t("papers.addQuestion")}
            fields={[
              { name: "subject", label: t("exams.subject"), required: true },
              { name: "questionText", label: t("papers.question"), type: "textarea", required: true },
              { name: "type", label: t("papers.type"), type: "select", required: true, options: [
                { value: "mcq", label: "MCQ" },
                { value: "short", label: t("papers.short") },
                { value: "long", label: t("papers.long") },
              ] },
              { name: "marks", label: t("papers.marks"), type: "number", required: true },
              { name: "difficulty", label: t("papers.difficulty"), type: "select", options: [
                { value: "easy", label: t("papers.easy") },
                { value: "medium", label: t("papers.medium") },
                { value: "hard", label: t("papers.hard") },
              ] },
              { name: "chapter", label: t("papers.chapter") },
              // v13: class tag — empty means the question applies to
              // every class (NULL in the DB).
              { name: "classId", label: t("papers.questionClass"), type: "select", options: classOptions, emptyLabel: t("papers.allClasses") },
              { name: "answerKey", label: t("papers.answerKey") },
            ]}
          />
        </>
      )}
      <div className="card">
        <h2 className="mb-2 text-lg font-bold">{t("papers.bankTitle", { count: bank.length })}</h2>
        {bank.length === 0 ? (
          <p className="text-slate-500">{t("papers.bankEmpty")}</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {bank.slice(0, 50).map((q) => {
              // v13: show the stored chapter and the class tag (an
              // untagged question shows neither — it serves every class).
              const classLabel = q.classId === null ? "" : (classLabelById.get(q.classId) ?? "");
              return (
                <li key={q.id}>
                  {t("papers.bankItem", {
                    subject: q.subject,
                    type: q.type,
                    marks: q.marks,
                    chapterPart: q.chapter ? ` — ${t("papers.chapter")}: ${q.chapter}` : "",
                    classPart: classLabel ? ` — ${classLabel}` : "",
                    text: q.questionText.slice(0, 80),
                  })}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

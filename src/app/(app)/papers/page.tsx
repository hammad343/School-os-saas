import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../forbidden";

export const dynamic = "force-dynamic";
import { desc, eq } from "drizzle-orm";
import { classes, papers, questionBank } from "@/db/schema";
import { ApiForm } from "../forms";

export default async function PapersPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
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

  return (
    <div className="space-y-4">
      <h1 className="page-title">پیپرز</h1>
      <p className="text-sm text-slate-600">Sawal question bank se aate hain — AI sawal nahi banati.</p>
      <div className="card overflow-x-auto">
        {allPapers.length === 0 ? (
          <p className="text-slate-500">ابھی کوئی پیپر نہیں ہے۔</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-right">
                <th className="py-2">عنوان</th>
                <th className="py-2">مضمون</th>
                <th className="py-2">کل نمبر</th>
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
            title="پیپر بنائیں (سوال بینک سے)"
            action="/api/papers/generate"
            submitLabel="پیپر بنائیں"
            fields={[
              { name: "title", label: "عنوان", required: true },
              { name: "subject", label: "مضمون", required: true },
              { name: "classId", label: "کلاس", type: "select", required: true, options: classOptions },
              { name: "mcqCount", label: "MCQ تعداد", type: "number" },
              { name: "shortCount", label: "مختصر سوالات", type: "number" },
              { name: "longCount", label: "تفصیلی سوالات", type: "number" },
            ]}
          />
          <ApiForm
            title="سوال بینک میں سوال شامل کریں"
            action="/api/question-bank"
            submitLabel="سوال شامل کریں"
            fields={[
              { name: "subject", label: "مضمون", required: true },
              { name: "questionText", label: "سوال", type: "textarea", required: true },
              { name: "type", label: "قسم", type: "select", required: true, options: [
                { value: "mcq", label: "MCQ" },
                { value: "short", label: "مختصر" },
                { value: "long", label: "تفصیلی" },
              ] },
              { name: "marks", label: "نمبر", type: "number", required: true },
              { name: "difficulty", label: "مشکل", type: "select", options: [
                { value: "easy", label: "آسان" },
                { value: "medium", label: "درمیانی" },
                { value: "hard", label: "مشکل" },
              ] },
              { name: "chapter", label: "باب" },
              { name: "answerKey", label: "جواب / کلید" },
            ]}
          />
        </>
      )}
      <div className="card">
        <h2 className="mb-2 text-lg font-bold">سوال بینک ({bank.length})</h2>
        {bank.length === 0 ? (
          <p className="text-slate-500">بینک خالی ہے — پہلے سوالات شامل کریں، پھر پیپر بنے گا۔</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {bank.slice(0, 50).map((q) => (
              <li key={q.id}>{q.subject} — {q.type} — {q.marks} نمبر — {q.questionText.slice(0, 80)}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

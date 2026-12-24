import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../../forbidden";

export const dynamic = "force-dynamic";
import { and, asc, eq } from "drizzle-orm";
import { paperQuestions, papers, questionBank } from "@/db/schema";
import { notFound } from "next/navigation";

export default async function PaperDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // P0: papers carry exam content — principal / admin / teacher ONLY.
  if (!["principal", "admin", "teacher"].includes(user.role)) return <Forbidden />;
  const id = Number((await params).id);
  const db = getDb();
  const [paper] = await db.select().from(papers).where(and(eq(papers.id, id), eq(papers.schoolId, user.schoolId))).limit(1);
  if (!paper) notFound();
  const questions = await db
    .select()
    .from(paperQuestions)
    .where(and(eq(paperQuestions.schoolId, user.schoolId), eq(paperQuestions.paperId, id)))
    .orderBy(asc(paperQuestions.sortOrder));
  const bankIds = questions.map((q) => q.questionId);
  const bankRows = bankIds.length > 0
    ? await db.select().from(questionBank).where(eq(questionBank.schoolId, user.schoolId))
    : [];
  const bankById = new Map(bankRows.filter((b) => bankIds.includes(b.id)).map((b) => [b.id, b]));

  return (
    <div className="space-y-4">
      <h1 className="page-title">{paper.title}</h1>
      <p className="text-slate-600">{paper.subject} — کل {paper.totalMarks} نمبر</p>
      <div className="card">
        {questions.length === 0 ? (
          <p className="text-slate-500">اس پیپر میں کوئی سوال نہیں ہے۔</p>
        ) : (
          <ol className="space-y-3">
            {questions.map((q, i) => {
              const bank = bankById.get(q.questionId);
              return (
                <li key={q.id} className="border-b pb-2 last:border-0">
                  <p className="font-semibold">سوال {i + 1} ({bank?.marks ?? "—"} نمبر)</p>
                  <p className="text-sm">{bank?.questionText ?? "—"}</p>
                  <p className="text-xs text-slate-500">{bank?.type ?? ""} {bank?.chapter ? `— ${bank.chapter}` : ""}</p>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </div>
  );
}

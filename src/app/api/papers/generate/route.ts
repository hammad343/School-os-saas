import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { classes, paperQuestions, papers, questionBank } from "@/db/schema";
import { authRole, err, ok } from "@/lib/route-helpers";
import { missingPaperTypes, paperTotalMarks, type QuestionType } from "@/lib/academics";

const TYPES: QuestionType[] = ["mcq", "short", "long"];

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * POST /api/papers/generate — assemble a paper ONLY from the question
 * bank. If the bank is short for any requested type, return a clear
 * error naming the missing type — never invent a question. Honest limit:
 * "Sawal question bank se aate hain — AI sawal nahi banati."
 */
export async function POST(req: Request) {
  const r = await authRole("principal", "admin", "teacher");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid paper data.", 400);
  const subject = String(body.subject ?? "").trim();
  const classId = Number(body.classId);
  const title = String(body.title ?? "").trim();
  const requested: Record<QuestionType, number> = {
    mcq: Math.max(0, Math.floor(Number(body.mcqCount ?? 0)) || 0),
    short: Math.max(0, Math.floor(Number(body.shortCount ?? 0)) || 0),
    long: Math.max(0, Math.floor(Number(body.longCount ?? 0)) || 0),
  };
  if (!subject || !title || !Number.isInteger(classId) || classId <= 0) {
    return err("مضمون، کلاس اور پیپر کا عنوان تینوں چاہیے۔", 400);
  }
  if (TYPES.every((t) => requested[t] === 0)) {
    return err("کم از کم ایک قسم کے سوالات کی تعداد لکھیں۔", 400);
  }
  const db = getDb();
  const [cls] = await db
    .select()
    .from(classes)
    .where(and(eq(classes.id, classId), eq(classes.schoolId, r.user.schoolId)))
    .limit(1);
  if (!cls) return err("کلاس نہیں ملی۔", 404);
  if (r.user.role === "teacher") {
    const { assertTeacherClass } = await import("@/lib/scope");
    if (!(await assertTeacherClass(db, r.user, classId))) return err("یہ کلاس آپ کی نہیں ہے۔", 403);
  }
  const bank = await db
    .select()
    .from(questionBank)
    .where(and(eq(questionBank.schoolId, r.user.schoolId), eq(questionBank.subject, subject)));
  const available: Record<QuestionType, number> = {
    mcq: bank.filter((q) => q.type === "mcq").length,
    short: bank.filter((q) => q.type === "short").length,
    long: bank.filter((q) => q.type === "long").length,
  };
  const missing = missingPaperTypes(available, requested);
  if (missing.length > 0) {
    return err(`بینک میں سوال کم ہیں — ${missing.join("؛ ")}۔ پہلے بینک میں سوال شامل کریں؛ پیپر سوال خود نہیں بناتا۔`, 400);
  }
  const picked: typeof bank = [];
  for (const t of TYPES) {
    picked.push(...shuffle(bank.filter((q) => q.type === t)).slice(0, requested[t]));
  }
  const totalMarks = paperTotalMarks(picked);
  const [paper] = await db
    .insert(papers)
    .values({ schoolId: r.user.schoolId, subject, classId, title, totalMarks })
    .returning({ id: papers.id });
  await db.insert(paperQuestions).values(
    picked.map((q, i) => ({ schoolId: r.user.schoolId, paperId: paper.id, questionId: q.id, sortOrder: i })),
  );
  return ok({ ok: true, paperId: paper.id, totalMarks }, 201);
}

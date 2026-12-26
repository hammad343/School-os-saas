import { NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { classes, questionBank } from "@/db/schema";
import { authRole, authUser, err, loadSchoolRow, ok } from "@/lib/route-helpers";

const TYPES = ["mcq", "short", "long"] as const;
const DIFFICULTIES = ["easy", "medium", "hard"] as const;

/** GET /api/question-bank?subject=X — bank questions. P0: principal /
 * admin / teacher ONLY — the bank carries answer keys, so parents (and
 * the accountant) must not read it. POST — add one. DELETE ?id=N —
 * remove (unless used in a paper). */
export async function GET(req: Request) {
  const r = await authUser();
  if ("response" in r) return r.response;
  if (!["principal", "admin", "teacher"].includes(r.user.role)) {
    return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  }
  const subject = new URL(req.url).searchParams.get("subject") ?? undefined;
  const conditions = [eq(questionBank.schoolId, r.user.schoolId)];
  if (subject) conditions.push(eq(questionBank.subject, subject));
  const rows = await getDb()
    .select()
    .from(questionBank)
    .where(and(...conditions))
    .orderBy(asc(questionBank.subject), asc(questionBank.id));
  return ok({ questions: rows });
}

export async function POST(req: Request) {
  const r = await authRole("principal", "admin", "teacher");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid question data.", 400);
  const subject = String(body.subject ?? "").trim();
  const questionText = String(body.questionText ?? "").trim();
  const type = String(body.type ?? "");
  const marks = Math.floor(Number(body.marks ?? 0));
  const difficulty = String(body.difficulty ?? "medium");
  if (!subject || !questionText) return err("مضمون اور سوال دونوں چاہیے۔", 400);
  if (!TYPES.includes(type as (typeof TYPES)[number])) return err("سوال کی قسم درست نہیں ہے۔", 400);
  if (!Number.isFinite(marks) || marks <= 0) return err("نمبر 1 سے زیادہ ہونا چاہیے۔", 400);
  if (!DIFFICULTIES.includes(difficulty as (typeof DIFFICULTIES)[number])) return err("مشکل کی سطح درست نہیں ہے۔", 400);
  // v13: optional class tag. Empty / missing = NULL (applies to every
  // class). A given class must belong to this school, and a teacher
  // may only tag their own class (same rule the paper generator
  // applies to the paper's class).
  const rawClassId = body.classId;
  const classId =
    rawClassId === undefined || rawClassId === null || rawClassId === ""
      ? null
      : Math.floor(Number(rawClassId));
  if (classId !== null && (!Number.isInteger(classId) || classId <= 0)) {
    return err("کلاس نہیں ملی۔", 404);
  }
  const db = getDb();
  if (classId !== null) {
    const cls = await loadSchoolRow(db, classes, classId, r.user.schoolId);
    if (!cls) return err("کلاس نہیں ملی۔", 404);
    if (r.user.role === "teacher") {
      const { assertTeacherClass } = await import("@/lib/scope");
      if (!(await assertTeacherClass(db, r.user, classId))) return err("یہ کلاس آپ کی نہیں ہے۔", 403);
    }
  }
  const [row] = await db
    .insert(questionBank)
    .values({
      schoolId: r.user.schoolId,
      subject,
      chapter: String(body.chapter ?? ""),
      classId,
      type: type as (typeof TYPES)[number],
      marks,
      difficulty: difficulty as (typeof DIFFICULTIES)[number],
      questionText,
      answerKey: String(body.answerKey ?? ""),
    })
    .returning({ id: questionBank.id });
  return ok({ ok: true, questionId: row.id }, 201);
}

export async function DELETE(req: Request) {
  const r = await authRole("principal", "admin", "teacher");
  if ("response" in r) return r.response;
  const id = Number(new URL(req.url).searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) return err("Question id is required.", 400);
  const db = getDb();
  const q = await loadSchoolRow(db, questionBank, id, r.user.schoolId);
  if (!q) return err("سوال نہیں ملا۔", 404);
  const { paperQuestions } = await import("@/db/schema");
  const used = await db.select().from(paperQuestions).where(eq(paperQuestions.questionId, id)).limit(1);
  if (used.length > 0) return err("یہ سوال کسی پیپر میں استعمال ہو چکا ہے — حذف نہیں ہو سکتا۔", 400);
  await db.delete(questionBank).where(eq(questionBank.id, id));
  return ok({ ok: true });
}

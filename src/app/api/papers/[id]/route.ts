import { NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { paperQuestions, papers, questionBank } from "@/db/schema";
import { authUser, err, loadSchoolRow, ok, parseId } from "@/lib/route-helpers";

/** GET /api/papers/[id] — one paper with its questions in order.
 * P0: principal / admin / teacher ONLY (see papers/route.ts). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authUser();
  if ("response" in r) return r.response;
  if (!["principal", "admin", "teacher"].includes(r.user.role)) {
    return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  }
  const id = parseId((await params).id);
  if (id === null) return err("Paper id is required.", 400);
  const db = getDb();
  const paper = await loadSchoolRow(db, papers, id, r.user.schoolId);
  if (!paper) return err("پیپر نہیں ملا۔", 404);
  const links = await db
    .select()
    .from(paperQuestions)
    .where(and(eq(paperQuestions.schoolId, r.user.schoolId), eq(paperQuestions.paperId, id)))
    .orderBy(asc(paperQuestions.sortOrder));
  const questions: Record<string, unknown>[] = [];
  for (const l of links) {
    const [q] = await db.select().from(questionBank).where(eq(questionBank.id, l.questionId)).limit(1);
    if (q) questions.push({ ...q, sortOrder: l.sortOrder });
  }
  return ok({ paper, questions });
}

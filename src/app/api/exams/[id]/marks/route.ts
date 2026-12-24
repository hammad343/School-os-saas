import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authUser, err, ok, parseId } from "@/lib/route-helpers";
import { MarksError, saveMark } from "@/lib/marks";

/**
 * POST /api/exams/[id]/marks — upsert marks for one student+subject
 * (principal / admin / teacher). Subject, student and exam are all
 * resolved with the school predicate (row-id trap); the write + its
 * audit row commit in one transaction (src/lib/marks.ts).
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authUser();
  if ("response" in r) return r.response;
  if (!["principal", "admin", "teacher"].includes(r.user.role)) {
    return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  }
  const id = parseId((await params).id);
  if (id === null) return err("Exam id is required.", 400);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid marks data.", 400);
  const subjectId = Number(body.subjectId);
  const studentId = Number(body.studentId);
  const obtained = Math.floor(Number(body.obtained));
  if (!Number.isInteger(subjectId) || !Number.isInteger(studentId) || !Number.isFinite(obtained) || obtained < 0) {
    return err("مضمون، طالب علم اور نمبر درست لکھیں۔", 400);
  }
  try {
    const result = await saveMark(getDb(), r.user, id, { subjectId, studentId, obtained });
    return ok({ ok: true, markId: result.markId, updated: result.updated }, result.updated ? 200 : 201);
  } catch (e) {
    if (e instanceof MarksError) return err(e.message, e.status);
    throw e;
  }
}

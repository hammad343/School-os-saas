import { NextResponse } from "next/server";
import { and, desc, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { libraryBooks, libraryIssues, students } from "@/db/schema";
import { authRole, authUser, err, loadSchoolRow, ok } from "@/lib/route-helpers";

/**
 * GET /api/library/issues — open issues. POST — issue a book to a student
 * (decrements available; 0 available → 400). PATCH ?id=N — return it.
 */
export async function GET() {
  const r = await authUser();
  if ("response" in r) return r.response;
  // P0: a parent sees only their own children's issues, a teacher only
  // their own classes' students' issues (the old code returned every
  // issue — incl. other children's names — to every role).
  const db = getDb();
  let rows = await db
    .select()
    .from(libraryIssues)
    .where(eq(libraryIssues.schoolId, r.user.schoolId))
    .orderBy(desc(libraryIssues.issuedAt));
  const { visibleStudentIds } = await import("@/lib/scope");
  const ids = await visibleStudentIds(db, r.user);
  if (ids !== null) rows = rows.filter((x) => ids.includes(x.studentId));
  return ok({ issues: rows });
}

export async function POST(req: Request) {
  const r = await authRole("principal", "admin", "teacher");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid issue data.", 400);
  const bookId = Number(body.bookId);
  const studentId = Number(body.studentId);
  if (!Number.isInteger(bookId) || !Number.isInteger(studentId)) return err("Book and student ids are required.", 400);
  const db = getDb();
  const book = await loadSchoolRow(db, libraryBooks, bookId, r.user.schoolId);
  if (!book) return err("کتاب نہیں ملی۔", 404);
  const [st] = await db
    .select()
    .from(students)
    .where(and(eq(students.id, studentId), eq(students.schoolId, r.user.schoolId)))
    .limit(1);
  if (!st) return err("طالب علم نہیں ملا۔", 404);
  // P0: a teacher may only issue books to their own classes' students.
  if (r.user.role === "teacher") {
    const { assertTeacherClass } = await import("@/lib/scope");
    if (!(await assertTeacherClass(db, r.user, st.classId))) {
      return err("یہ کلاس آپ کی نہیں ہے۔", 403);
    }
  }
  if (book.available <= 0) return err("یہ کتاب دستیاب نہیں ہے۔", 400);
  const [row] = await db
    .insert(libraryIssues)
    .values({ schoolId: r.user.schoolId, bookId, studentId })
    .returning({ id: libraryIssues.id });
  await db.update(libraryBooks).set({ available: book.available - 1 }).where(eq(libraryBooks.id, bookId));
  return ok({ ok: true, issueId: row.id }, 201);
}

export async function PATCH(req: Request) {
  const r = await authRole("principal", "admin", "teacher");
  if ("response" in r) return r.response;
  const id = Number(new URL(req.url).searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) return err("Issue id is required.", 400);
  const db = getDb();
  const issue = await loadSchoolRow(db, libraryIssues, id, r.user.schoolId);
  if (!issue) return err("جاری شدہ کتاب نہیں ملی۔", 404);
  // P0: a teacher may only return books of their own classes' students.
  if (r.user.role === "teacher") {
    const { assertTeacherClass } = await import("@/lib/scope");
    const [st] = await db
      .select()
      .from(students)
      .where(and(eq(students.id, issue.studentId), eq(students.schoolId, r.user.schoolId)))
      .limit(1);
    if (!st || !(await assertTeacherClass(db, r.user, st.classId))) {
      return err("یہ کلاس آپ کی نہیں ہے۔", 403);
    }
  }
  if (issue.returnedAt) return err("یہ کتاب پہلے سے واپس ہو چکی ہے۔", 400);
  await db.update(libraryIssues).set({ returnedAt: new Date() }).where(eq(libraryIssues.id, id));
  const book = await loadSchoolRow(db, libraryBooks, issue.bookId, r.user.schoolId);
  if (book) await db.update(libraryBooks).set({ available: book.available + 1 }).where(eq(libraryBooks.id, book.id));
  return ok({ ok: true });
}

import { NextResponse } from "next/server";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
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
  // M8: issue + decrement in ONE transaction with a CONDITIONAL
  // atomic decrement (`available - 1 ... WHERE available > 0`). The
  // old read-then-write let two concurrent issues both see
  // available=1 and both succeed, driving stock negative. 0 rows
  // updated = stock moved under us — the insert rolls back with it.
  try {
    const issue = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(libraryIssues)
        .values({ schoolId: r.user.schoolId, bookId, studentId })
        .returning({ id: libraryIssues.id });
      const [updated] = await tx
        .update(libraryBooks)
        .set({ available: sql`${libraryBooks.available} - 1` })
        .where(and(eq(libraryBooks.id, bookId), sql`${libraryBooks.available} > 0`))
        .returning({ id: libraryBooks.id });
      if (!updated) throw new Error("LIBRARY_STOCK_CHANGED");
      return row;
    });
    return ok({ ok: true, issueId: issue.id }, 201);
  } catch (e) {
    if (e instanceof Error && e.message === "LIBRARY_STOCK_CHANGED") {
      return err("یہ کتاب دستیاب نہیں ہے — اسٹاک بدل گیا ہے۔", 409);
    }
    throw e;
  }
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
  // M8: return + increment in ONE transaction. The return itself is
  // the guard — a CONDITIONAL update (`WHERE returnedAt IS NULL`) so
  // two concurrent returns cannot both increment stock (the old code
  // checked returnedAt, then updated, then incremented from a stale
  // read). 0 rows = already returned under us.
  const marked = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(libraryIssues)
      .set({ returnedAt: new Date() })
      .where(and(eq(libraryIssues.id, id), isNull(libraryIssues.returnedAt)))
      .returning({ id: libraryIssues.id });
    if (!row) return null;
    await tx
      .update(libraryBooks)
      .set({ available: sql`${libraryBooks.available} + 1` })
      .where(eq(libraryBooks.id, issue.bookId));
    return row;
  });
  if (!marked) return err("یہ کتاب پہلے سے واپس ہو چکی ہے۔", 400);
  return ok({ ok: true });
}

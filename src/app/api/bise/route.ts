import { NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { biseEntries, students } from "@/db/schema";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";
import { biseMissing } from "@/lib/academics";

/**
 * GET /api/bise — BISE entries in this school. POST — create an entry
 * (principal / admin / teacher). Accountant is rejected outright:
 * accountant sees no BISE (spec §2).
 */
export async function GET(req: Request) {
  const r = await authUser();
  if ("response" in r) return r.response;
  // P0: BISE is principal / admin / teacher (own classes only).
  // Accountant and parent get 403 (spec §2). The old code gave the
  // teacher every class's entries and the parent all of them too.
  if (r.user.role === "accountant" || r.user.role === "parent") {
    return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  }
  const year = Number(new URL(req.url).searchParams.get("year") ?? NaN);
  const conditions = [eq(biseEntries.schoolId, r.user.schoolId)];
  if (Number.isInteger(year)) conditions.push(eq(biseEntries.examYear, year));
  const db = getDb();
  let rows = await db
    .select()
    .from(biseEntries)
    .where(and(...conditions))
    .orderBy(asc(biseEntries.examYear));
  // M1: visibleStudentIds is role- AND branch-aware — a teacher sees
  // only assigned classes, a branch-scoped admin/accountant only their
  // branch's students. The old teacher-only filter let a branch-admin
  // list/export every branch's entries (with B-Form + DOB).
  const { visibleStudentIds } = await import("@/lib/scope");
  const ids = await visibleStudentIds(db, r.user);
  if (ids !== null) rows = rows.filter((e) => ids.includes(e.studentId));
  return ok({ entries: rows });
}

export async function POST(req: Request) {
  const r = await authRole("principal", "admin", "teacher");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid BISE data.", 400);
  const studentId = Number(body.studentId);
  const examYear = Math.floor(Number(body.examYear));
  if (!Number.isInteger(studentId) || studentId <= 0 || !Number.isInteger(examYear) || examYear < 2000 || examYear > 2100) {
    return err("طالب علم اور امتحان کا سال درست لکھیں۔", 400);
  }
  const db = getDb();
  const [st] = await db
    .select()
    .from(students)
    .where(and(eq(students.id, studentId), eq(students.schoolId, r.user.schoolId)))
    .limit(1);
  if (!st) return err("طالب علم نہیں ملا۔", 404);
  // P0: a teacher may only file BISE entries for their own classes.
  if (r.user.role === "teacher") {
    const { assertTeacherClass } = await import("@/lib/scope");
    if (!(await assertTeacherClass(db, r.user, st.classId))) return err("یہ کلاس آپ کی نہیں ہے۔", 403);
  }
  // M1: a branch-scoped user may only file entries for their own
  // branch's students (another branch's student id → 404, never data).
  const { loadBranchStudent } = await import("@/lib/scope");
  if (!(await loadBranchStudent(db, r.user, studentId))) return err("طالب علم نہیں ملا۔", 404);
  const missing = biseMissing(st);
  const [row] = await db
    .insert(biseEntries)
    .values({
      schoolId: r.user.schoolId,
      studentId,
      examYear,
      challanNo: body.challanNo ? String(body.challanNo) : null,
      challanPaid: body.challanPaid === true,
      status: missing.length === 0 ? "ready" : "incomplete",
    })
    .returning({ id: biseEntries.id });
  return ok({ ok: true, entryId: row.id, missing }, 201);
}

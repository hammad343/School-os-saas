import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { classes, schools, students } from "@/db/schema";
import { authUser, err, loadSchoolRow, ok, parseId } from "@/lib/route-helpers";
import { maskStudentForRole } from "@/lib/scope";

/** GET /api/id-cards/[id] — per-student card data (photo, name, class, roll no) with the school name.
 * P0: parent sees only linked children, teacher only assigned classes
 * (the old code returned any student's card — including photo — to any role). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authUser();
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Student id is required.", 400);
  const db = getDb();
  const student = await loadSchoolRow(db, students, id, r.user.schoolId);
  if (!student) return err("طالب علم نہیں ملا۔", 404);
  const { assertStudentVisible } = await import("@/lib/scope");
  if (!(await assertStudentVisible(db, r.user, student))) return err("طالب علم نہیں ملا۔", 404);
  const [cls] = await db
    .select()
    .from(classes)
    .where(and(eq(classes.id, student.classId), eq(classes.schoolId, r.user.schoolId)))
    .limit(1);
  const [school] = await db.select().from(schools).where(eq(schools.id, r.user.schoolId)).limit(1);
  return ok({
    card: {
      schoolName: school?.name ?? "",
      schoolCity: school?.city ?? "",
      student: maskStudentForRole(student as never, r.user),
      className: cls ? `${cls.name} ${cls.section}`.trim() : "",
    },
  });
}

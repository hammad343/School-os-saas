import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { homework } from "@/db/schema";
import { authRole, err, loadSchoolRow, ok, parseId } from "@/lib/route-helpers";

/** DELETE /api/homework/[id] — principal / admin. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Homework id is required.", 400);
  const db = getDb();
  const row = await loadSchoolRow(db, homework, id, r.user.schoolId);
  if (!row) return err("ہوم ورک نہیں ملا۔", 404);
  // M2: a branch-admin may only delete homework of their own branch's
  // classes (another branch's id → 403, never a delete).
  const { assertBranchClass } = await import("@/lib/scope");
  if (!(await assertBranchClass(db, r.user, row.classId))) return err("یہ کلاس آپ کی شاخ کی نہیں ہے۔", 403);
  await db.delete(homework).where(eq(homework.id, id));
  return ok({ ok: true });
}

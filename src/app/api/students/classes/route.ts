import { NextResponse } from "next/server";
import { and, asc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { classes } from "@/db/schema";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";
import { createClass, deleteClass, StudentError } from "@/lib/students";
import { branchCondition } from "@/lib/scope";

/** GET /api/students/classes — all classes in this school (branch-scoped users: own branch only). */
export async function GET(req: Request) {
  const r = await authUser();
  if ("response" in r) return r.response;
  const branchRaw = new URL(req.url).searchParams.get("branchId");
  const branchId = branchRaw === null ? undefined : branchRaw === "" ? null : Number(branchRaw);
  if (branchId !== undefined && branchId !== null && !Number.isInteger(branchId)) return err("branchId is not valid.", 400);
  const conditions = [eq(classes.schoolId, r.user.schoolId)];
  const bc = branchCondition(r.user, classes.branchId);
  if (bc) conditions.push(bc);
  else if (branchId !== undefined) {
    if (branchId === null) conditions.push(sql`(${classes.branchId} IS NULL)`);
    else conditions.push(eq(classes.branchId, branchId));
  }
  const rows = await getDb()
    .select()
    .from(classes)
    .where(and(...conditions))
    .orderBy(asc(classes.name), asc(classes.section));
  return ok({ classes: rows });
}

/** POST /api/students/classes — create a class (principal / admin). No default classes are seeded (CONTRACT rule 1). */
export async function POST(req: Request) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid class data.", 400);
  try {
    const row = await createClass(getDb(), r.user.schoolId, {
      name: String(body.name ?? ""),
      section: String(body.section ?? ""),
      teacherId: body.teacherId ? Number(body.teacherId) : null,
      branchId: body.branchId === null || body.branchId === undefined || body.branchId === "" ? undefined : Number(body.branchId),
    }, r.user);
    return ok({ ok: true, classId: row.id }, 201);
  } catch (e) {
    if (e instanceof StudentError) return err(e.message, e.status);
    throw e;
  }
}

/** DELETE /api/students/classes?id=N — delete only when the class has 0 students (CONTRACT rule 10). */
export async function DELETE(req: Request) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const id = Number(new URL(req.url).searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) return err("Class id is required.", 400);
  try {
    await deleteClass(getDb(), r.user.schoolId, id, r.user);
    return ok({ ok: true });
  } catch (e) {
    if (e instanceof StudentError) return err(e.message, e.status);
    throw e;
  }
}

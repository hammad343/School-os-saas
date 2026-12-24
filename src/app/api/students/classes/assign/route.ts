import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authRole, err, ok } from "@/lib/route-helpers";
import { assignTeacherClasses, StudentError } from "@/lib/students";

/** POST /api/students/classes/assign — assign a teacher to classes (principal / admin). */
export async function POST(req: Request) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid data.", 400);
  const teacherId = Number(body.teacherId);
  const classIds = Array.isArray(body.classIds) ? body.classIds.map(Number).filter((n: number) => Number.isInteger(n)) : [];
  if (!Number.isInteger(teacherId) || teacherId <= 0) return err("Teacher id is required.", 400);
  try {
    const result = await assignTeacherClasses(getDb(), r.user.schoolId, teacherId, classIds, r.user);
    return ok({ ok: true, ...result });
  } catch (e) {
    if (e instanceof StudentError) return err(e.message, e.status);
    throw e;
  }
}

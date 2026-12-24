import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authRole, err, ok } from "@/lib/route-helpers";
import { linkParentStudents, StudentError } from "@/lib/students";

/** POST /api/parents/link — link a parent user to children (principal / admin). */
export async function POST(req: Request) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid data.", 400);
  const parentId = Number(body.parentId);
  const studentIds = Array.isArray(body.studentIds) ? body.studentIds.map(Number).filter((n: number) => Number.isInteger(n)) : [];
  if (!Number.isInteger(parentId) || parentId <= 0) return err("Parent id is required.", 400);
  try {
    const result = await linkParentStudents(getDb(), r.user.schoolId, parentId, studentIds, r.user);
    return ok({ ok: true, ...result });
  } catch (e) {
    if (e instanceof StudentError) return err(e.message, e.status);
    throw e;
  }
}

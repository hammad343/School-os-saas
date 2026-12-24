import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authRole, err, ok } from "@/lib/route-helpers";
import { moveClass, moveStaff, moveStudent, BranchError } from "@/lib/branches";

/**
 * POST /api/branches/move — assign a student / staff member / class to
 * a branch (principal / school-wide admin only; the service layer
 * enforces the gate). Body: { kind: "student"|"staff"|"class",
 * id: number, branchId: number|null } — branchId null = main/default
 * campus. Moving a class moves its students with it; moving a student
 * moves their FUTURE bills' branch (historical bills keep theirs).
 */
export async function POST(req: Request) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid move data.", 400);
  const kind = String(body.kind ?? "");
  const id = Number(body.id);
  if (!["student", "staff", "class"].includes(kind) || !Number.isInteger(id) || id <= 0) {
    return err("kind (student/staff/class) and id are required.", 400);
  }
  const branchId = body.branchId === null || body.branchId === undefined || body.branchId === "" ? null : Number(body.branchId);
  if (branchId !== null && (!Number.isInteger(branchId) || branchId <= 0)) {
    return err("branchId is not valid.", 400);
  }
  try {
    const db = getDb();
    if (kind === "student") return ok({ ok: true, ...(await moveStudent(db, r.user, id, branchId)) });
    if (kind === "staff") return ok({ ok: true, ...(await moveStaff(db, r.user, id, branchId)) });
    return ok({ ok: true, ...(await moveClass(db, r.user, id, branchId)) });
  } catch (e) {
    if (e instanceof BranchError) return err(e.message, e.status);
    throw e;
  }
}

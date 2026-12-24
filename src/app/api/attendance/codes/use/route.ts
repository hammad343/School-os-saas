import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authUser, err, ok } from "@/lib/route-helpers";
import { useAttendanceCode } from "@/lib/attendance";

/**
 * POST /api/attendance/codes/use — a linked parent marks their own
 * child present with the class code. Second use the same day →
 * alreadyMarked (409). P0: any logged-in user used to be able to mark
 * any student — now parent-only, linked child only (enforced here and
 * in useAttendanceCode).
 */
export async function POST(req: Request) {
  const r = await authUser();
  if ("response" in r) return r.response;
  if (r.user.role !== "parent") return err("کوڈ صرف والدین استعمال کر سکتے ہیں۔", 403);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid data.", 400);
  const result = await useAttendanceCode(getDb(), r.user, {
    classId: Number(body.classId),
    date: String(body.date ?? ""),
    code: String(body.code ?? ""),
    studentId: Number(body.studentId),
  });
  if (!result.ok) {
    const status = result.status === "alreadyMarked" ? 409 : result.status === "notFound" ? 404 : 400;
    return err(result.reason, status);
  }
  return ok({ ok: true, status: "marked" });
}

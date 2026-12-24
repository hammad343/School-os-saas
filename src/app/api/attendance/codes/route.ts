import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authUser, err, ok } from "@/lib/route-helpers";
import { createAttendanceCode, AttendanceError } from "@/lib/attendance";

/** POST /api/attendance/codes — create (or replace) the 6-digit code for a class+date. */
export async function POST(req: Request) {
  const r = await authUser();
  if ("response" in r) return r.response;
  if (!["principal", "admin", "teacher"].includes(r.user.role)) {
    return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  }
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid data.", 400);
  try {
    const result = await createAttendanceCode(getDb(), r.user, Number(body.classId), String(body.date ?? ""));
    return ok({ ok: true, ...result });
  } catch (e) {
    if (e instanceof AttendanceError) return err(e.message, e.status);
    throw e;
  }
}

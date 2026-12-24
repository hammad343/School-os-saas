import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authRole, err, ok } from "@/lib/route-helpers";
import { markStaffAttendance, PayrollError } from "@/lib/payroll";

/** POST /api/staff/attendance — mark one staff member's attendance (principal / admin). */
export async function POST(req: Request) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid data.", 400);
  const status = String(body.status ?? "");
  if (!["present", "absent", "leave", "half"].includes(status)) return err("حاضری کی حالت درست نہیں ہے۔", 400);
  try {
    const result = await markStaffAttendance(getDb(), r.user.schoolId, {
      staffId: Number(body.staffId),
      date: String(body.date ?? ""),
      status: status as "present" | "absent" | "leave" | "half",
    }, r.user);
    return ok({ ok: true, ...result });
  } catch (e) {
    if (e instanceof PayrollError) return err(e.message, e.status);
    throw e;
  }
}

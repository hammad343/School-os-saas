import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { admissionEnquiries } from "@/db/schema";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";

/**
 * GET /api/enquiries — admission enquiries. POST — add one (principal /
 * admin). Honest limit (CONTRACT): "Public link nahi hai — form app ke
 * andar hai."
 */
export async function GET() {
  const r = await authUser();
  if ("response" in r) return r.response;
  // P0: admission enquiries (names + guardian phones) are principal /
  // admin ONLY — the old code returned them to every role.
  if (!["principal", "admin"].includes(r.user.role)) {
    return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  }
  const rows = await getDb()
    .select()
    .from(admissionEnquiries)
    .where(eq(admissionEnquiries.schoolId, r.user.schoolId))
    .orderBy(asc(admissionEnquiries.createdAt));
  return ok({ enquiries: rows });
}

export async function POST(req: Request) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid enquiry data.", 400);
  const studentName = String(body.studentName ?? "").trim();
  const guardianName = String(body.guardianName ?? "").trim();
  const guardianPhone = String(body.guardianPhone ?? "").trim();
  const classApplied = String(body.classApplied ?? "").trim();
  if (!studentName || !guardianName || !guardianPhone || !classApplied) {
    return err("طالب علم، سرپرست، فون اور کلاس چاروں ضروری ہیں۔", 400);
  }
  const [row] = await getDb()
    .insert(admissionEnquiries)
    .values({ schoolId: r.user.schoolId, studentName, guardianName, guardianPhone, classApplied, status: "pending" })
    .returning({ id: admissionEnquiries.id });
  return ok({ ok: true, enquiryId: row.id }, 201);
}

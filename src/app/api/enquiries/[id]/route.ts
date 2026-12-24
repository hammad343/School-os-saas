import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { admissionEnquiries } from "@/db/schema";
import { authRole, err, loadSchoolRow, ok, parseId } from "@/lib/route-helpers";

/** PATCH /api/enquiries/[id] — approve / reject (principal / admin). */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Enquiry id is required.", 400);
  const body = await req.json().catch(() => null);
  const status = String(body?.status ?? "");
  if (!["pending", "approved", "rejected"].includes(status)) return err("حالت درست نہیں ہے۔", 400);
  const db = getDb();
  const row = await loadSchoolRow(db, admissionEnquiries, id, r.user.schoolId);
  if (!row) return err("درخواست نہیں ملی۔", 404);
  await db.update(admissionEnquiries).set({ status: status as "pending" | "approved" | "rejected" }).where(eq(admissionEnquiries.id, id));
  return ok({ ok: true, status });
}

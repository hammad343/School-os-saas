import { NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { students } from "@/db/schema";
import { authUser, err, ok } from "@/lib/route-helpers";

/** GET /api/alumni — students with status alumni (with year, contact, next institution). */
export async function GET() {
  const r = await authUser();
  if ("response" in r) return r.response;
  // P0: alumni rows carry full student data (incl. B-Form/DOB/address)
  // — principal / admin ONLY.
  if (!["principal", "admin"].includes(r.user.role)) {
    return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  }
  const rows = await getDb()
    .select()
    .from(students)
    .where(and(eq(students.schoolId, r.user.schoolId), eq(students.status, "alumni")))
    .orderBy(asc(students.alumniYear), asc(students.name));
  return ok({ alumni: rows });
}

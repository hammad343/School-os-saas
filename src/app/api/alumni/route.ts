import { NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { students } from "@/db/schema";
import { authUser, err, ok } from "@/lib/route-helpers";
import { branchCondition } from "@/lib/scope";

/** GET /api/alumni — students with status alumni (with year, contact, next institution). */
export async function GET() {
  const r = await authUser();
  if ("response" in r) return r.response;
  // P0: alumni rows carry full student data (incl. B-Form/DOB/address)
  // — principal / admin ONLY.
  if (!["principal", "admin"].includes(r.user.role)) {
    return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  }
  // M1: a branch-scoped admin sees only their own branch's alumni
  // (alumni rows carry B-Form / DOB / address).
  const conditions = [eq(students.schoolId, r.user.schoolId), eq(students.status, "alumni")];
  const bc = branchCondition(r.user, students.branchId);
  if (bc) conditions.push(bc);
  const rows = await getDb()
    .select()
    .from(students)
    .where(and(...conditions))
    .orderBy(asc(students.alumniYear), asc(students.name));
  return ok({ alumni: rows });
}

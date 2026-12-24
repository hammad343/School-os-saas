import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { papers } from "@/db/schema";
import { authUser, err, ok } from "@/lib/route-helpers";

/** GET /api/papers — generated papers in this school. P0: principal /
 * admin / teacher ONLY — a parent could read the exam papers (and the
 * accountant has no need). The old code returned them to every role. */
export async function GET() {
  const r = await authUser();
  if ("response" in r) return r.response;
  if (!["principal", "admin", "teacher"].includes(r.user.role)) {
    return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  }
  const rows = await getDb()
    .select()
    .from(papers)
    .where(eq(papers.schoolId, r.user.schoolId))
    .orderBy(asc(papers.createdAt));
  return ok({ papers: rows });
}

import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { biseEntries, students } from "@/db/schema";
import { authUser, err } from "@/lib/route-helpers";
import { datasetCsv } from "@/lib/backup";

/** GET /api/bise/export?year=YYYY — BISE export as CSV (accountant rejected). */
export async function GET(req: Request) {
  const r = await authUser();
  if ("response" in r) return r.response;
  // P0: the export carries B-Form + DOB for every entry — principal /
  // admin / teacher (own classes) only. Accountant and parent get 403.
  if (r.user.role === "accountant" || r.user.role === "parent") {
    return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  }
  const year = Number(new URL(req.url).searchParams.get("year") ?? NaN);
  const conditions = [eq(biseEntries.schoolId, r.user.schoolId)];
  if (Number.isInteger(year)) conditions.push(eq(biseEntries.examYear, year));
  const db = getDb();
  let rows = await db.select().from(biseEntries).where(and(...conditions));
  // M1: same role- + branch-aware filter as the list route — the export
  // carries B-Form + DOB, so a branch-admin must not export the whole
  // school's entries.
  const { visibleStudentIds } = await import("@/lib/scope");
  const ids = await visibleStudentIds(db, r.user);
  if (ids !== null) rows = rows.filter((e) => ids.includes(e.studentId));
  const out: Record<string, unknown>[] = [];
  for (const e of rows) {
    const [st] = await db.select().from(students).where(eq(students.id, e.studentId)).limit(1);
    out.push({
      studentId: e.studentId,
      studentName: st?.name ?? "",
      bForm: st?.bForm ?? "",
      dob: st?.dob ?? "",
      examYear: e.examYear,
      challanNo: e.challanNo ?? "",
      challanPaid: e.challanPaid ? "yes" : "no",
      status: e.status,
    });
  }
  const csv = datasetCsv("bise", out);
  return new NextResponse(csv, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="bise-export-${year || "all"}.csv"` },
  });
}

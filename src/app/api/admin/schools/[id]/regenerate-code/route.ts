import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { schools } from "@/db/schema";
import { authAdmin, err, ok, parseId } from "@/lib/route-helpers";
import { buildSchoolLoginUrl, regenerateSchoolCode } from "@/lib/schools";

/**
 * POST /api/admin/schools/[id]/regenerate-code — super-admin regenerates
 * a school's login-link code (spec §4). The old code dies IMMEDIATELY.
 * Returns the new login link for the admin to hand over out-of-band.
 */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await authAdmin();
  if (denied) return denied.response;
  const id = parseId((await params).id);
  if (id === null) return err("School id is required.", 400);
  const db = getDb();
  const [school] = await db.select({ id: schools.id }).from(schools).where(eq(schools.id, id)).limit(1);
  if (!school) return err("School nahi mila.", 404);
  const code = await regenerateSchoolCode(db, id);
  return ok({ ok: true, schoolId: id, loginUrl: buildSchoolLoginUrl(code) });
}

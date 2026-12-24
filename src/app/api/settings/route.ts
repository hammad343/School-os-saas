import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { schools } from "@/db/schema";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";

/**
 * GET /api/settings — this school's own info (name, city, phone,
 * principal, status, trial end). POST — rename the school (principal
 * only; the name must stay unique across schools).
 */
export async function GET() {
  const r = await authUser();
  if ("response" in r) return r.response;
  const [school] = await getDb().select().from(schools).where(eq(schools.id, r.user.schoolId)).limit(1);
  if (!school) return err("اسکول نہیں ملا۔", 404);
  return ok({
    school: {
      id: school.id,
      name: school.name,
      city: school.city,
      phone: school.phone,
      email: school.email,
      principalName: school.principalName,
      status: school.status,
      trialEndsAt: school.trialEndsAt?.toISOString() ?? null,
    },
  });
}

export async function POST(req: Request) {
  const r = await authRole("principal");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  const name = String(body?.name ?? "").trim();
  if (!name) return err("اسکول کا نام ضروری ہے۔", 400);
  if (name.length > 200) return err("نام بہت لمبا ہے۔", 400);
  const db = getDb();
  const others = await db.select({ id: schools.id, name: schools.name }).from(schools);
  if (others.some((s) => s.id !== r.user.schoolId && s.name.toLowerCase() === name.toLowerCase())) {
    return err("اس نام کا اسکول پہلے سے موجود ہے۔", 409);
  }
  await db.update(schools).set({ name, updatedAt: new Date() }).where(eq(schools.id, r.user.schoolId));
  return ok({ ok: true, name });
}

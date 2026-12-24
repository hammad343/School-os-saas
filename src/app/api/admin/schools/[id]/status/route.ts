import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { schools } from "@/db/schema";
import { authAdmin, err, ok, parseId } from "@/lib/route-helpers";
import { logAudit } from "@/lib/audit";
import { getCurrentAdmin } from "@/lib/admin-auth";

/**
 * POST /api/admin/schools/[id]/status — super-admin flips a school's
 * subscription status (spec §5/§6): trial / active / suspended /
 * expired, or extends the trial (trialEndsAt). Admin-only. The app
 * never changes status itself except the trial-expiry flip at login.
 */
const statusSchema = z.object({
  status: z.enum(["trial", "active", "suspended", "expired"]),
  trialEndsAt: z.string().regex(/^\d{4}-\d{2}-\d{2}/).optional(),
  // Optional free-text reason, stored on the audit row (P2).
  reason: z.string().trim().max(500).optional(),
});

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await authAdmin();
  if (denied) return denied.response;
  const id = parseId((await params).id);
  if (id === null) return err("School id is required.", 400);
  const body = await req.json().catch(() => null);
  const parsed = statusSchema.safeParse(body);
  if (!parsed.success) {
    return err(parsed.error.issues[0]?.message ?? "Invalid status.", 400);
  }
  const db = getDb();
  const [school] = await db
    .select({ id: schools.id, name: schools.name, status: schools.status })
    .from(schools)
    .where(eq(schools.id, id))
    .limit(1);
  if (!school) return err("School nahi mila.", 404);
  const admin = await getCurrentAdmin();
  await db.transaction(async (tx) => {
    await tx
      .update(schools)
      .set({
        status: parsed.data.status,
        ...(parsed.data.trialEndsAt ? { trialEndsAt: new Date(parsed.data.trialEndsAt) } : {}),
        updatedAt: new Date(),
      })
      .where(eq(schools.id, id));
    // P2: the status change is audited in the SAME transaction.
    if (admin) {
      await logAudit(tx, {
        schoolId: id,
        actor: { kind: "admin", name: admin.name },
        action: "school_status",
        entityType: "schools",
        entityId: id,
        detail: `اسکول کی حیثیت بدلی گئی: ${school.name} — ${school.status} → ${parsed.data.status}${parsed.data.trialEndsAt ? ` (ٹرائل ${parsed.data.trialEndsAt} تک)` : ""}۔`,
        reason: parsed.data.reason || null,
      });
    }
  });
  return ok({ ok: true, schoolId: id, status: parsed.data.status });
}

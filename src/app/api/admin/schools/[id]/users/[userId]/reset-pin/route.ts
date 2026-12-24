import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { authAdmin, err, ok, parseId } from "@/lib/route-helpers";
import { adminResetUserPin, PinError } from "@/lib/pins";
import { getCurrentAdmin } from "@/lib/admin-auth";

/**
 * POST /api/admin/schools/[id]/users/[userId]/reset-pin — super-admin
 * resets ANY school user's PIN (old PIN not required). A user id from
 * another school resolves to nothing (404).
 */
const resetSchema = z.object({ pin: z.string().regex(/^\d{4,6}$/, "PIN must be 4–6 digits.") });

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string; userId: string }> },
) {
  const denied = await authAdmin();
  if (denied) return denied.response;
  const p = await params;
  const schoolId = parseId(p.id);
  const userId = parseId(p.userId);
  if (schoolId === null || userId === null) return err("School and user ids are required.", 400);
  const body = await req.json().catch(() => null);
  const parsed = resetSchema.safeParse(body);
  if (!parsed.success) return err("PIN must be 4–6 digits.", 400);
  try {
    const admin = await getCurrentAdmin();
    const result = await adminResetUserPin(
      getDb(),
      schoolId,
      userId,
      parsed.data.pin,
      admin ? { kind: "admin", name: admin.name } : null,
    );
    return ok({ ok: true, userId: result.userId, name: result.name, role: result.role });
  } catch (e) {
    if (e instanceof PinError) return err(e.message, e.status);
    throw e;
  }
}

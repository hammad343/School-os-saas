import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { authRole, err, ok, parseId } from "@/lib/route-helpers";
import { resetStaffPin, PinError } from "@/lib/pins";

/** POST /api/settings/users/[id]/reset-pin — Principal resets a staff PIN in their OWN school. */
const resetSchema = z.object({ pin: z.string().regex(/^\d{4,6}$/, "PIN must be 4–6 digits.") });

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("User id is required.", 400);
  const body = await req.json().catch(() => null);
  const parsed = resetSchema.safeParse(body);
  if (!parsed.success) return err("PIN must be 4–6 digits.", 400);
  try {
    const result = await resetStaffPin(getDb(), r.user, id, parsed.data.pin);
    return ok({ ok: true, userId: result.userId, name: result.name, role: result.role });
  } catch (e) {
    if (e instanceof PinError) return err(e.message, e.status);
    throw e;
  }
}
